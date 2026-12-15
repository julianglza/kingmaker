import { chunkText } from '@app/core';
import { convert } from 'html-to-text';
import Parser from 'rss-parser';
import { linkFeedSource, replaceSegments, upsertItem, upsertSource } from '../repo';
import { titleKey } from './recap';
import type { Ctx, Feed, IngestResult } from '../types';

type Entry = Parser.Item & {
  id?: string;
  /** Atom entries: the author's name (for YouTube, the channel's). */
  author?: string;
  'content:encoded'?: string;
  videoId?: string;
  mediaGroup?: { 'media:description'?: string[] };
  /** Podcast feeds: the transcripts the host publishes for an episode, one per format. */
  transcripts?: { $?: { url?: string; type?: string } }[];
};

const parser = new Parser<Record<string, unknown>, Entry>({
  customFields: {
    item: [['yt:videoId', 'videoId'], ['media:group', 'mediaGroup'], ['podcast:transcript', 'transcripts', { keepArray: true }]],
  },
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

export type Fetched =
  | { modified: false }
  | { modified: true; parsed: Parser.Output<Entry>; etag: string | null; lastModified: string | null };

/**
 * The feed's own server failed (a 5xx). It is their trouble and passes by itself, so the feed is
 * read again at its usual time instead of waiting longer after each failure (see runFeed).
 */
export class FeedUnavailable extends Error {}

/** Conditional GET: an unchanged feed costs one tiny request and no parsing. */
export async function fetchFeed(ctx: Ctx, url: string, cursor: Record<string, unknown>): Promise<Fetched> {
  const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };
  if (typeof cursor.etag === 'string') headers['if-none-match'] = cursor.etag;
  if (typeof cursor.lastModified === 'string') headers['if-modified-since'] = cursor.lastModified;
  // YouTube's feed server answers 503 now and then and the next request succeeds, so a server
  // error is tried twice more, a moment apart, before the read counts as failed.
  let res = await ctx.fetch(url, { headers, redirect: 'follow' });
  for (let retry = 0; retry < 2 && res.status >= 500; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 1500 * (retry + 1)));
    res = await ctx.fetch(url, { headers, redirect: 'follow' });
  }
  if (res.status === 304) return { modified: false };
  if (res.status >= 500) throw new FeedUnavailable(`Feed responded ${res.status} for ${url}`);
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

export interface Prepared {
  entry: Entry;
  publishedAt: Date;
}

/**
 * Entries to store on this poll. The first poll takes only the newest `backfill` entries and
 * records the oldest as a cutoff, so older back-catalogue entries are never pulled in later.
 */
export function selectEntries(entries: Entry[], cursor: Record<string, unknown>, backfill: number): Prepared[] {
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

export function backfillOf(feed: Feed, fallback: number): number {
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
export function titlePattern(value: unknown): RegExp | null {
  return typeof value === 'string' && value ? new RegExp(value, 'i') : null;
}

/**
 * Which of a channel's uploads a feed follows. YouTube keeps a playlist per tab of the channel
 * page, each with its own feed: "videos" is the Videos tab (no shorts, no streams), "lives" the
 * Live tab, "all" every upload mixed together. A channel can be followed twice, once per tab.
 */
export type YoutubeUploads = 'all' | 'videos' | 'lives';

const UPLOADS_PREFIX: Record<Exclude<YoutubeUploads, 'all'>, string> = { videos: 'UULF', lives: 'UULV' };

/** The feed's external_ref: the channel id for all uploads, otherwise the id of the tab's playlist. */
export function youtubeRef(channelId: string, uploads: YoutubeUploads = 'all'): string {
  if (uploads === 'all') return channelId;
  return `${UPLOADS_PREFIX[uploads]}${channelId.replace(/^UC/, '')}`;
}

/** The channel a feed's external_ref belongs to. */
export function youtubeChannelOf(ref: string): string {
  const playlist = ref.match(/^UU(?:LF|LV|SH)?([\w-]{22})$/);
  return playlist ? `UC${playlist[1]}` : ref;
}

/** True when a feed follows only a channel's live streams. */
export function isLivesRef(ref: string): boolean {
  return /^UULV[\w-]{22}$/.test(ref);
}

export function youtubeFeedUrl(ref: string): string {
  const param = ref.startsWith('UU') ? 'playlist_id' : 'channel_id';
  return `https://www.youtube.com/feeds/videos.xml?${param}=${encodeURIComponent(ref)}`;
}

/** New videos from a channel. Each is stored waiting for its transcript before extraction. */
export async function ingestYoutube(ctx: Ctx, feed: Feed): Promise<IngestResult> {
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const got = await fetchFeed(ctx, youtubeFeedUrl(feed.external_ref), cursor);
  if (!got.modified) return { status: 'not_modified', fetched: 0, added: 0, requests: 1, cost: 0, cursor };

  const { parsed } = got;
  const channelId = youtubeChannelOf(feed.external_ref);
  const lives = isLivesRef(feed.external_ref);
  // A tab's feed is titled after the tab ("Live streams"); its entries carry the channel's name.
  const isPlaylist = channelId !== feed.external_ref;
  const sourceId = await upsertSource(ctx.db, {
    kind: 'show',
    externalId: channelId,
    name: (isPlaylist ? parsed.items[0]?.author : parsed.title)?.trim() || feed.name,
    url: `https://www.youtube.com/channel/${channelId}`,
  });
  await linkFeedSource(ctx.db, feed.id, sourceId);

  const includeShorts = feed.config.includeShorts === true;
  const titleInclude = titlePattern(feed.config.titleInclude);
  const titleExclude = titlePattern(feed.config.titleExclude);
  const recapPattern = titlePattern(feed.config.recapPattern);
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
        raw: {
          description,
          titleKey: titleKey(title),
          ...(lives ? { live: true } : {}),
          // A recap is cut from a live stream; it is matched to that live before it is read.
          ...(!lives && recapPattern?.test(title) ? { recap: true } : {}),
        },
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
