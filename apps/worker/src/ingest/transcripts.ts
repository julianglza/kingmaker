import { contentHash } from '@app/core';
import { replaceSegments, type SegmentInput } from '../repo';
import type { Ctx, TranscriptProvider, TranscriptSegment } from '../types';

const MAX_ATTEMPTS = 6;
const BASE_RETRY_MINUTES = 30;
const SEGMENT_CHARS = 1500;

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

/** Fetches YouTube's own captions. No audio is downloaded or transcribed. */
export function createYoutubeTranscriber(fetchFn: typeof fetch): TranscriptProvider {
  let client: Promise<import('youtubei.js').Innertube> | undefined;
  return async (videoId) => {
    const { Innertube, Log } = await import('youtubei.js');
    Log.setLevel(Log.Level.NONE);
    client ??= Innertube.create({ retrieve_player: false });
    const yt = await client;
    let lastError: unknown;
    // Caption URLs issued to the web client come back empty; the mobile clients' URLs work.
    for (const clientName of ['IOS', 'ANDROID'] as const) {
      try {
        const info = await yt.getBasicInfo(videoId, { client: clientName });
        const track = pickTrack((info.captions?.caption_tracks ?? []) as CaptionTrack[]);
        if (!track) continue;
        const res = await fetchFn(`${track.base_url}&fmt=json3`);
        if (!res.ok) continue;
        const segments = parseCaptions(await res.text());
        if (segments.length > 0) return segments;
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) throw lastError;
    return null;
  };
}

interface PendingItem {
  id: string;
  external_id: string;
  title: string | null;
  content_attempts: number;
  min_duration_seconds: number | null;
}

/**
 * Fetch transcripts for videos that are waiting for one. Captions often appear hours after
 * upload, so failures retry with a doubling delay before the item is marked unavailable.
 */
export async function processTranscripts(
  ctx: Ctx,
  limit = 3,
): Promise<{ ready: number; skipped: number; retrying: number; unavailable: number }> {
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
      returning id, external_id, title, content_attempts,
        (select (f.config->>'minDurationSeconds')::float8 from feeds f where f.id = items.feed_id) as min_duration_seconds`,
    [now.toISOString(), limit],
  );
  const stats = { ready: 0, skipped: 0, retrying: 0, unavailable: 0 };
  for (const item of rows) {
    let lines: TranscriptSegment[] | null = null;
    let error: string | null = null;
    try {
      lines = await ctx.transcribe(item.external_id);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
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
      const delayMinutes = BASE_RETRY_MINUTES * 2 ** (attempts - 1);
      await ctx.db.query(
        `update items set content_attempts = $2, content_next_attempt_at = $3 where id = $1`,
        [item.id, attempts, new Date(now.getTime() + delayMinutes * 60_000).toISOString()],
      );
      stats.retrying++;
    }
    ctx.log('transcript not available', { video: item.external_id, attempts, error });
  }
  return stats;
}
