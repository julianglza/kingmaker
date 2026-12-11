import { contentHash } from '@app/core';
import { replaceSegments, type SegmentInput } from '../repo';
import { fetchPodcastTranscript } from './podcast';
import { settleEpisode } from './recap';
import type { Ctx, TranscriptProvider, TranscriptSegment, VideoTranscript } from '../types';

/**
 * Captions usually appear within an hour or two of upload, and calls lose value by the hour, so
 * the first tries come close together: every 15 minutes for the first hour, then doubling to at
 * most 4 hours. Ten tries cover about 12 hours before the video is given up as unavailable.
 */
const MAX_ATTEMPTS = 10;
const FAST_RETRIES = 4;
const RETRY_MINUTES = 15;
const MAX_RETRY_MINUTES = 240;
/** A stream that is on air is looked at again this often, without using up a try. */
const LIVE_RECHECK_MINUTES = 10;
/** A stream that has not started yet. After two days of waiting the tries start to count. */
const UPCOMING_RECHECK_MINUTES = 30;
const UPCOMING_GRACE_DAYS = 2;
const SEGMENT_CHARS = 1500;

/** Minutes to wait after the given number of failed tries. */
export function retryDelayMinutes(attempts: number): number {
  if (attempts <= FAST_RETRIES) return RETRY_MINUTES;
  return Math.min(RETRY_MINUTES * 2 ** (attempts - FAST_RETRIES), MAX_RETRY_MINUTES);
}

interface CaptionTrack {
  base_url: string;
  language_code: string;
  kind?: string;
}

/** Prefer human-written English captions, then auto-generated English, then whatever exists. */
function pickTrack(tracks: CaptionTrack[]): CaptionTrack | undefined {
  const english = tracks.filter((t) => t.language_code.toLowerCase().startsWith('en'));
  return english.find((t) => t.kind !== 'asr') ?? english[0] ?? tracks[0];
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

/** Caption bodies come back as json3 or as XML depending on the client that issued the URL. */
export function parseCaptions(body: string): TranscriptSegment[] {
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) {
    const json = JSON.parse(trimmed) as {
      events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[];
    };
    return (json.events ?? [])
      .map((e) => ({
        startSeconds: (e.tStartMs ?? 0) / 1000,
        endSeconds: ((e.tStartMs ?? 0) + (e.dDurationMs ?? 0)) / 1000,
        text: (e.segs ?? []).map((s) => s.utf8 ?? '').join('').replace(/\s+/g, ' ').trim(),
      }))
      .filter((s) => s.text);
  }
  const out: TranscriptSegment[] = [];
  // <text start="1.2" dur="2.1"> (seconds) or <p t="1200" d="2100"> (milliseconds)
  const pattern = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  for (const match of trimmed.matchAll(pattern)) {
    const attrs = match[2] ?? '';
    const attr = (name: string) => Number(attrs.match(new RegExp(`\\b${name}="([\\d.]+)"`))?.[1] ?? 0);
    const scale = match[1] === 'p' ? 1000 : 1;
    const start = (match[1] === 'p' ? attr('t') : attr('start')) / scale;
    const duration = (match[1] === 'p' ? attr('d') : attr('dur')) / scale;
    const text = decodeEntities((match[3] ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) out.push({ startSeconds: start, endSeconds: start + duration, text });
  }
  return out;
}

/** Merge short caption lines into passages with start and end times. */
export function groupSegments(lines: TranscriptSegment[], maxChars = SEGMENT_CHARS): SegmentInput[] {
  const out: SegmentInput[] = [];
  let current: { text: string; start: number; end: number } | null = null;
  for (const line of lines) {
    if (current && current.text.length + line.text.length + 1 > maxChars) {
      out.push({ text: current.text, startSeconds: current.start, endSeconds: current.end });
      current = null;
    }
    if (!current) current = { text: line.text, start: line.startSeconds, end: line.endSeconds };
    else {
      current.text += ` ${line.text}`;
      current.end = Math.max(current.end, line.endSeconds);
    }
  }
  if (current) out.push({ text: current.text, startSeconds: current.start, endSeconds: current.end });
  return out;
}

/**
 * Fetches YouTube's own captions. No audio is downloaded or transcribed. A stream's state and real
 * start come from the web client; its caption URLs come back empty, so captions come from the
 * mobile clients, whose details lack the start time.
 */
export function createYoutubeTranscriber(fetchFn: typeof fetch): TranscriptProvider {
  let client: Promise<import('youtubei.js').Innertube> | undefined;
  return async (videoId) => {
    const { Innertube, Log } = await import('youtubei.js');
    Log.setLevel(Log.Level.NONE);
    client ??= Innertube.create({ retrieve_player: false });
    const yt = await client;
    const out: VideoTranscript = { lines: null };
    try {
      const info = (await yt.getBasicInfo(videoId)).basic_info;
      if (info.is_upcoming) out.stream = 'upcoming';
      else if (info.is_live) out.stream = 'live';
      else if (info.is_live_content) out.stream = 'ended';
      out.startedAt = info.start_timestamp ?? null;
      out.endedAt = info.end_timestamp ?? null;
    } catch {
      // Not needed for the captions: carry on without the stream details.
    }
    if (out.stream === 'upcoming' || out.stream === 'live') return out;
    let lastError: unknown;
    for (const clientName of ['IOS', 'ANDROID'] as const) {
      try {
        const info = await yt.getBasicInfo(videoId, { client: clientName });
        const track = pickTrack((info.captions?.caption_tracks ?? []) as CaptionTrack[]);
        if (!track) continue;
        const res = await fetchFn(`${track.base_url}&fmt=json3`);
        if (!res.ok) continue;
        const segments = parseCaptions(await res.text());
        if (segments.length > 0) return { ...out, lines: segments };
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) throw lastError;
    return out;
  };
}

interface PendingItem {
  id: string;
  platform: string;
  external_id: string;
  title: string | null;
  content_attempts: number;
  published_at: Date | string;
  transcript_url: string | null;
  transcript_type: string | null;
  min_duration_seconds: number | null;
}

export type TranscriptStats = {
  ready: number;
  skipped: number;
  retrying: number;
  unavailable: number;
  /** Streams still on air or not started yet: looked at again soon, without using up a try. */
  airing: number;
};

/** A YouTube video's captions, or a podcast episode's published transcript. */
async function fetchTranscript(ctx: Ctx, item: PendingItem): Promise<VideoTranscript> {
  if (item.platform === 'podcast') {
    if (!item.transcript_url) return { lines: null };
    return { lines: await fetchPodcastTranscript(ctx.fetch, { url: item.transcript_url, type: item.transcript_type ?? '' }) };
  }
  return ctx.transcribe(item.external_id);
}

/**
 * Fetch transcripts for episodes that are waiting for one: YouTube captions, or the transcript a
 * podcast publishes. Both often appear hours after the episode, so failures retry with a growing
 * delay before the item is marked unavailable. A stream that is still on air has no captions yet
 * and is simply looked at again a few minutes later.
 */
export async function processTranscripts(ctx: Ctx, limit = 3): Promise<TranscriptStats> {
  const now = ctx.now();
  // Claim by pushing the next attempt out, so a second worker does not pick the same items.
  const { rows } = await ctx.db.query<PendingItem>(
    `update items set content_next_attempt_at = $1::timestamptz + interval '15 minutes'
      where id in (
        select id from items
         where content_status = 'pending_transcript' and content_next_attempt_at <= $1
         order by content_next_attempt_at
         limit $2
         for update skip locked)
      returning id, platform, external_id, title, content_attempts, published_at,
        raw->>'transcriptUrl' as transcript_url, raw->>'transcriptType' as transcript_type,
        (select (f.config->>'minDurationSeconds')::float8 from feeds f where f.id = items.feed_id) as min_duration_seconds`,
    [now.toISOString(), limit],
  );
  const stats: TranscriptStats = { ready: 0, skipped: 0, retrying: 0, unavailable: 0, airing: 0 };
  for (const item of rows) {
    let video: VideoTranscript = { lines: null };
    let error: string | null = null;
    try {
      video = await fetchTranscript(ctx, item);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const waitedDays = (now.getTime() - new Date(item.published_at).getTime()) / 86_400_000;
    if (video.stream === 'live' || (video.stream === 'upcoming' && waitedDays < UPCOMING_GRACE_DAYS)) {
      const minutes = video.stream === 'live' ? LIVE_RECHECK_MINUTES : UPCOMING_RECHECK_MINUTES;
      await ctx.db.query(`update items set content_next_attempt_at = $2 where id = $1`, [
        item.id,
        new Date(now.getTime() + minutes * 60_000).toISOString(),
      ]);
      stats.airing++;
      continue;
    }
    // A stream's real start and end are kept whether or not it has captions: its calls are timed
    // from the start, and a recap of it is matched to it by when it ended. The start is also the
    // item's date, since the feed's date for a stream can be hours off.
    if (video.stream && video.startedAt) {
      await ctx.db.query(`update items set published_at = $2, raw = raw || $3::jsonb where id = $1`, [
        item.id,
        video.startedAt.toISOString(),
        JSON.stringify({
          live: true,
          startedAt: video.startedAt.toISOString(),
          ...(video.endedAt ? { endedAt: video.endedAt.toISOString() } : {}),
        }),
      ]);
    }
    const lines = video.lines;
    if (lines && lines.length > 0) {
      // The channel feed does not give a video's length, so clips are filtered here, by how far
      // the captions run. Their transcript is not kept and they never reach extraction.
      const durationSeconds = Math.max(...lines.map((l) => l.endSeconds));
      if (item.min_duration_seconds && durationSeconds < item.min_duration_seconds) {
        await ctx.db.query(
          `update items
              set content_status = 'ready', content_next_attempt_at = null, extraction_status = 'skipped',
                  content_attempts = content_attempts + 1, raw = raw || $2::jsonb
            where id = $1`,
          [item.id, JSON.stringify({ skipped: 'too_short', durationSeconds: Math.round(durationSeconds) })],
        );
        stats.skipped++;
        continue;
      }
      const segments = groupSegments(lines);
      const text = segments.map((s) => s.text).join('\n\n');
      await ctx.db.tx(async (q) => {
        await replaceSegments(q, item.id, segments);
        await q.query(
          `update items
              set text = $2, content_hash = $3, content_status = 'ready', content_next_attempt_at = null,
                  content_attempts = content_attempts + 1
            where id = $1`,
          [item.id, text, contentHash(`${item.title ?? ''}\n${text}`)],
        );
      });
      // Before it is read: the other platform's copy of an episode, and a recap of a live, are settled here.
      const outcome = await settleEpisode(ctx.db, item.id);
      if (outcome !== 'read') ctx.log('episode settled', { item: item.id, title: item.title, outcome });
      stats.ready++;
      continue;
    }
    const attempts = item.content_attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await ctx.db.query(
        `update items
            set content_status = 'unavailable', content_next_attempt_at = null, content_attempts = $2,
                extraction_status = 'skipped'
          where id = $1`,
        [item.id, attempts],
      );
      stats.unavailable++;
    } else {
      const delayMinutes = retryDelayMinutes(attempts);
      await ctx.db.query(
        `update items set content_attempts = $2, content_next_attempt_at = $3 where id = $1`,
        [item.id, attempts, new Date(now.getTime() + delayMinutes * 60_000).toISOString()],
      );
      stats.retrying++;
    }
    ctx.log('transcript not available', { item: item.external_id, attempts, stream: video.stream ?? null, error });
  }
  return stats;
}
