import { linkFeedSource, upsertItem, upsertSource } from '../repo';
import type { Ctx, Feed, IngestResult, TranscriptSegment } from '../types';
import { titleKey } from './recap';
import { backfillOf, fetchFeed, htmlToText, selectEntries, titlePattern } from './rss';

const USER_AGENT = 'Mozilla/5.0 (compatible; feed-reader/1.0)';
/** A line of a transcript is closed at the end of a sentence once it is this long. */
const LINE_CHARS = 240;

/**
 * Transcript formats in order of preference. JSON and the subtitle formats carry times, which
 * place each call in the episode; HTML is not read.
 */
const FORMATS = ['application/json', 'text/vtt', 'application/x-subrip', 'application/srt'];

export interface TranscriptLink {
  url: string;
  type: string;
}

/** The transcript to read from an episode's podcast:transcript tags, or null when none has times. */
export function pickTranscript(tags: { $?: { url?: string; type?: string } }[] | undefined): TranscriptLink | null {
  const links = (tags ?? [])
    .map((t) => ({ url: t.$?.url ?? '', type: (t.$?.type ?? '').toLowerCase() }))
    .filter((t) => t.url && FORMATS.includes(t.type));
  links.sort((a, b) => FORMATS.indexOf(a.type) - FORMATS.indexOf(b.type));
  return links[0] ?? null;
}

/** "SPEAKER_00" reads better to the model as "Speaker 1". */
function speakerLabel(raw: string | undefined): string | null {
  if (!raw) return null;
  const n = raw.match(/^speaker[_\s-]*(\d+)$/i);
  return n ? `Speaker ${Number(n[1]) + 1}` : raw.trim() || null;
}

/**
 * The Podcasting 2.0 JSON transcript: segments of one word or one phrase, each with a speaker and
 * times. They are joined into lines that break when the speaker changes, or at the end of a
 * sentence once a line is long enough, and each change of speaker is written into the text.
 */
export function parsePodcastJson(body: string): TranscriptSegment[] {
  const json = JSON.parse(body) as { segments?: { speaker?: string; startTime?: number; endTime?: number; body?: string }[] };
  const out: TranscriptSegment[] = [];
  let current: TranscriptSegment | null = null;
  let speaker: string | null = null;
  for (const seg of json.segments ?? []) {
    const text = (seg.body ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const who = speakerLabel(seg.speaker);
    const start = Number(seg.startTime ?? 0);
    const end = Number(seg.endTime ?? start);
    const changed = who !== null && who !== speaker;
    if (current && (changed || (current.text.length >= LINE_CHARS && /[.?!]["')\]]?$/.test(current.text)))) {
      out.push(current);
      current = null;
    }
    if (changed) speaker = who;
    if (!current) current = { startSeconds: start, endSeconds: end, text: changed ? `${who}: ${text}` : text };
    else {
      current.text += ` ${text}`;
      current.endSeconds = Math.max(current.endSeconds, end);
    }
  }
  if (current) out.push(current);
  return out;
}

function clock(value: string): number {
  const parts = value.trim().replace(',', '.').split(':').map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

/** WebVTT and SubRip cues; a WebVTT voice tag (<v Name>) is kept as the speaker. */
export function parseCues(body: string): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const block of body.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const timing = lines.findIndex((l) => l.includes('-->'));
    if (timing < 0) continue;
    const [from, to] = lines[timing]!.split('-->');
    const raw = lines.slice(timing + 1).join(' ');
    const voice = raw.match(/<v\s+([^>]+)>/)?.[1]?.trim();
    const text = raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    out.push({ startSeconds: clock(from!), endSeconds: clock(to!.trim().split(/\s/)[0]!), text: voice ? `${voice}: ${text}` : text });
  }
  return out;
}

/** Fetch and parse an episode's transcript. Null when it is not published yet. */
export async function fetchPodcastTranscript(fetchFn: typeof fetch, link: TranscriptLink): Promise<TranscriptSegment[] | null> {
  const res = await fetchFn(link.url, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Transcript responded ${res.status} for ${link.url}`);
  const body = await res.text();
  const lines = link.type === 'application/json' ? parsePodcastJson(body) : parseCues(body);
  return lines.length > 0 ? lines : null;
}

/**
 * The show a podcast belongs to. A podcast that is the audio of a YouTube show names the channel
 * in its config, so both feeds credit the same show and its copies of an episode can be matched.
 */
async function podcastSource(
  ctx: Ctx,
  feed: Feed,
  parsed: { title?: string; link?: string; description?: string; image?: { url?: string } },
): Promise<string> {
  const channel = typeof feed.config.channel === 'string' ? feed.config.channel : null;
  if (channel) {
    const known = await ctx.db.query<{ id: string }>(`select id from sources where kind = 'show' and external_id = $1`, [channel]);
    if (known.rows[0]) return known.rows[0].id;
  }
  return upsertSource(ctx.db, {
    kind: 'show',
    externalId: channel ?? feed.external_ref,
    name: parsed.title?.trim() || feed.name,
    url: channel ? `https://www.youtube.com/channel/${channel}` : (parsed.link ?? null),
    avatarUrl: parsed.image?.url ?? null,
    bio: parsed.description ?? null,
  });
}

/** New episodes of a podcast. Each waits for its transcript, which processTranscripts fetches. */
export async function ingestPodcast(ctx: Ctx, feed: Feed): Promise<IngestResult> {
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const got = await fetchFeed(ctx, feed.external_ref, cursor);
  if (!got.modified) return { status: 'not_modified', fetched: 0, added: 0, requests: 1, cost: 0, cursor };

  const { parsed } = got;
  const sourceId = await podcastSource(ctx, feed, parsed);
  await linkFeedSource(ctx.db, feed.id, sourceId);

  const titleInclude = titlePattern(feed.config.titleInclude);
  const titleExclude = titlePattern(feed.config.titleExclude);
  const recapPattern = titlePattern(feed.config.recapPattern);
  let added = 0;
  for (const { entry, publishedAt } of selectEntries(parsed.items, cursor, backfillOf(feed, 3))) {
    const key = entry.guid ?? entry.id ?? entry.link;
    const title = entry.title?.trim() ?? '';
    if (!key) continue;
    if (titleInclude && !titleInclude.test(title)) continue;
    if (titleExclude && titleExclude.test(title)) continue;
    // Audio is never transcribed here: an episode without a published transcript is not read.
    const transcript = pickTranscript(entry.transcripts);
    if (!transcript) continue;
    // The show notes: who the guest is, often who said what. The extractor reads them to name speakers.
    const notes = entry['content:encoded'] ?? entry.content ?? '';
    const description = (notes ? htmlToText(notes) : '') || entry.contentSnippet?.trim() || '';
    const result = await upsertItem(
      ctx.db,
      {
        platform: 'podcast',
        // guids are only unique within a feed
        externalId: `${feed.external_ref}#${key}`,
        feedId: feed.id,
        sourceId,
        kind: 'episode',
        url: entry.link ?? null,
        title: title || null,
        text: '',
        publishedAt,
        raw: {
          guid: key,
          transcriptUrl: transcript.url,
          transcriptType: transcript.type,
          titleKey: titleKey(title),
          ...(description ? { description: description.slice(0, 8000) } : {}),
          ...(recapPattern?.test(title) ? { recap: true } : {}),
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
