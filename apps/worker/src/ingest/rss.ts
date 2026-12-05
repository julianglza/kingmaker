import { chunkText } from '@app/core';
import { convert } from 'html-to-text';
import Parser from 'rss-parser';
import { linkFeedSource, replaceSegments, upsertItem, upsertSource } from '../repo';
import type { Ctx, Feed, IngestResult } from '../types';

type Entry = Parser.Item & {
  id?: string;
  'content:encoded'?: string;
  videoId?: string;
  mediaGroup?: { 'media:description'?: string[] };
};

const parser = new Parser<Record<string, unknown>, Entry>({
  customFields: { item: [['yt:videoId', 'videoId'], ['media:group', 'mediaGroup']] },
});

const USER_AGENT = 'Mozilla/5.0 (compatible; feed-reader/1.0)';
const SEGMENT_CHARS = 6000;

export function htmlToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
    ],
  }).trim();
}

type Fetched =
  | { modified: false }
  | { modified: true; parsed: Parser.Output<Entry>; etag: string | null; lastModified: string | null };

/** Conditional GET: an unchanged feed costs one tiny request and no parsing. */
async function fetchFeed(ctx: Ctx, url: string, cursor: Record<string, unknown>): Promise<Fetched> {
  const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };
  if (typeof cursor.etag === 'string') headers['if-none-match'] = cursor.etag;
  if (typeof cursor.lastModified === 'string') headers['if-modified-since'] = cursor.lastModified;
  const res = await ctx.fetch(url, { headers, redirect: 'follow' });
  if (res.status === 304) return { modified: false };
  if (!res.ok) throw new Error(`Feed responded ${res.status} for ${url}`);
  const parsed = await parser.parseString(await res.text());
  return { modified: true, parsed, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
}

function entryDate(entry: Entry): Date | null {
  const raw = entry.isoDate ?? entry.pubDate;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

interface Prepared {
  entry: Entry;
  publishedAt: Date;
}

/**
 * Entries to store on this poll. The first poll takes only the newest `backfill` entries and
 * records the oldest as a cutoff, so older back-catalogue entries are never pulled in later.
 */
function selectEntries(entries: Entry[], cursor: Record<string, unknown>, backfill: number): Prepared[] {
  const dated = entries
    .map((entry) => ({ entry, publishedAt: entryDate(entry) }))
    .filter((e): e is Prepared => e.publishedAt !== null)
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
  if (typeof cursor.since !== 'string') {
    const first = dated.slice(0, backfill);
    const oldest = first.at(-1);
    cursor.since = (oldest?.publishedAt ?? new Date()).toISOString();
    return first;
  }
  const since = Date.parse(cursor.since);
  return dated.filter((e) => e.publishedAt.getTime() >= since);
}

function backfillOf(feed: Feed, fallback: number): number {
  const v = feed.config.initialBackfill;
  return typeof v === 'number' && v >= 0 ? Math.round(v) : fallback;
}

export async function ingestRss(ctx: Ctx, feed: Feed): Promise<IngestResult> {
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const got = await fetchFeed(ctx, feed.external_ref, cursor);
  if (!got.modified) return { status: 'not_modified', fetched: 0, added: 0, requests: 1, cost: 0, cursor };

  const { parsed } = got;
  const sourceId = await upsertSource(ctx.db, {
    kind: 'publication',
    externalId: feed.external_ref,
    name: parsed.title?.trim() || feed.name,
    url: parsed.link ?? null,
    avatarUrl: parsed.image?.url ?? null,
    bio: parsed.description ?? null,
  });
  await linkFeedSource(ctx.db, feed.id, sourceId);

  const entries = selectEntries(parsed.items, cursor, backfillOf(feed, 5));
  let added = 0;
  for (const { entry, publishedAt } of entries) {
    const key = entry.guid ?? entry.id ?? entry.link;
    if (!key) continue;
    const html = entry['content:encoded'] ?? entry.content ?? entry.summary ?? '';
    const text = htmlToText(html) || entry.contentSnippet?.trim() || '';
    const result = await upsertItem(
      ctx.db,
      {
        platform: 'rss',
        // guids are only unique within a feed
        externalId: `${feed.external_ref}#${key}`,
        feedId: feed.id,
        sourceId,
        kind: 'article',
        url: entry.link ?? null,
        title: entry.title?.trim() ?? null,
        text,
        publishedAt,
        raw: { guid: key, author: entry.creator ?? null, categories: entry.categories ?? [] },
      },
      ctx.now(),
    );
    if (result.inserted) {
      added++;
      if (text.length > SEGMENT_CHARS) {
        await replaceSegments(ctx.db, result.id, chunkText(text, SEGMENT_CHARS).map((t) => ({ text: t })));
      }
    }
  }

  if (got.etag) cursor.etag = got.etag;
  if (got.lastModified) cursor.lastModified = got.lastModified;
  return { status: 'ok', fetched: parsed.items.length, added, requests: 1, cost: 0, cursor };
}

/** A case-insensitive pattern from feed config, e.g. titleInclude: "Diet TBPN". */
function titlePattern(value: unknown): RegExp | null {
  return typeof value === 'string' && value ? new RegExp(value, 'i') : null;
}

export function youtubeFeedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

/** New videos from a channel. Each is stored waiting for its transcript before extraction. */
export async function ingestYoutube(ctx: Ctx, feed: Feed): Promise<IngestResult> {
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const got = await fetchFeed(ctx, youtubeFeedUrl(feed.external_ref), cursor);
  if (!got.modified) return { status: 'not_modified', fetched: 0, added: 0, requests: 1, cost: 0, cursor };

  const { parsed } = got;
  const sourceId = await upsertSource(ctx.db, {
    kind: 'show',
    externalId: feed.external_ref,
    name: parsed.title?.trim() || feed.name,
    url: `https://www.youtube.com/channel/${feed.external_ref}`,
  });
  await linkFeedSource(ctx.db, feed.id, sourceId);

  const includeShorts = feed.config.includeShorts === true;
  const titleInclude = titlePattern(feed.config.titleInclude);
  const titleExclude = titlePattern(feed.config.titleExclude);
  const entries = selectEntries(parsed.items, cursor, backfillOf(feed, 2));
  let added = 0;
  for (const { entry, publishedAt } of entries) {
    const videoId = entry.videoId ?? entry.id?.replace(/^yt:video:/, '');
    if (!videoId) continue;
    if (!includeShorts && entry.link?.includes('/shorts/')) continue;
    const title = entry.title ?? '';
    if (titleInclude && !titleInclude.test(title)) continue;
    if (titleExclude && titleExclude.test(title)) continue;
    const description = entry.mediaGroup?.['media:description']?.[0]?.trim() ?? '';
    const result = await upsertItem(
      ctx.db,
      {
        platform: 'youtube',
        externalId: videoId,
        feedId: feed.id,
        sourceId,
        kind: 'episode',
        url: `https://www.youtube.com/watch?v=${videoId}`,
        title: entry.title?.trim() ?? null,
        text: description,
        publishedAt,
        raw: { description },
        contentStatus: 'pending_transcript',
      },
      ctx.now(),
    );
    if (result.inserted) added++;
  }

  if (got.etag) cursor.etag = got.etag;
  if (got.lastModified) cursor.lastModified = got.lastModified;
  return { status: 'ok', fetched: parsed.items.length, added, requests: 1, cost: 0, cursor };
}

/** Accepts a channel id, a channel URL or an @handle URL and returns the channel id. */
export async function resolveYoutubeChannelId(fetchFn: typeof fetch, input: string): Promise<string> {
  const direct = input.match(/(UC[\w-]{22})/);
  if (direct) return direct[1]!;
  const url = input.startsWith('http') ? input : `https://www.youtube.com/${input.startsWith('@') ? input : `@${input}`}`;
  const res = await fetchFn(url, { headers: { 'user-agent': USER_AGENT, 'accept-language': 'en' } });
  if (!res.ok) throw new Error(`Could not open ${url} (${res.status})`);
  const html = await res.text();
  const match =
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ??
    html.match(/"(?:externalId|channelId)":"(UC[\w-]{22})"/);
  if (!match) throw new Error(`Could not find a channel id at ${url}`);
  return match[1]!;
}
