import type { Queryable } from '@app/core';

/**
 * A recap reaches the show's channel and its podcast a while after the stream, usually the next
 * morning. A live that ended longer ago than this is not the one a recap was cut from.
 */
const RECAP_WINDOW_HOURS = 36;
/** Word runs compared between a recap and a live, and the share of the recap's runs that must recur in the live. */
const SHINGLE_WORDS = 4;
const SAME_STREAM_OVERLAP = 0.15;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * What two copies of one episode share in their titles: the YouTube upload and the podcast episode
 * carry the same title, give or take entities, typographic quotes and a bracketed tag.
 */
export function titleKey(title: string): string {
  return decodeEntities(title)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean);
}

/**
 * The share of the recap's word runs that also occur in the live. A recap cut from a live repeats
 * long stretches of it, even through two different transcribers; unrelated talk shares only
 * stock phrases.
 */
export function recapOverlap(recap: string, live: string): number {
  const shingles = (list: string[]) => {
    const out = new Set<string>();
    for (let i = 0; i + SHINGLE_WORDS <= list.length; i++) out.add(list.slice(i, i + SHINGLE_WORDS).join(' '));
    return out;
  };
  const fromRecap = shingles(words(recap));
  if (fromRecap.size === 0) return 0;
  const fromLive = shingles(words(live));
  let shared = 0;
  for (const s of fromRecap) if (fromLive.has(s)) shared++;
  return shared / fromRecap.size;
}

export type EpisodeOutcome = 'read' | 'duplicate' | 'live_was_read' | 'dated';

interface EpisodeRow {
  id: string;
  platform: string;
  source_id: string;
  published_at: Date | string;
  text: string;
  raw: { titleKey?: string; recap?: boolean } | null;
  recap_seconds: number | null;
}

interface LiveRow {
  id: string;
  /** Its captions were stored: it was, or will be, read. */
  read: boolean;
  text: string;
  started: string;
  ended: string;
  claimed: boolean;
}

/**
 * Settle a show's episode whose transcript has just arrived, before it is read.
 *
 * - The same episode already in from the show's other platform (its YouTube upload and its
 *   podcast episode carry one title) is not read twice: whichever copy arrived first is read.
 * - A recap of a live that was read adds nothing, so it is skipped.
 * - A recap of a live that could not be read (YouTube made no captions for it) stands in for it.
 *   It keeps the live's start and end, and its calls are timed back into the live from where they
 *   fall in the recap, which follows the stream in order.
 *
 * A recap that matches no live is read as an ordinary episode.
 */
export async function settleEpisode(q: Queryable, itemId: string): Promise<EpisodeOutcome> {
  const { rows } = await q.query<EpisodeRow>(
    `select id, platform, source_id, published_at, text, raw,
            (select max(end_seconds)::float8 from item_segments s where s.item_id = items.id) as recap_seconds
       from items where id = $1`,
    [itemId],
  );
  const item = rows[0];
  if (!item) return 'read';
  const key = item.raw?.titleKey;
  if (key) {
    // Only across platforms: a channel can run two streams under one title on the same day. And
    // only a copy that was read, or passed over because its live was read: a copy dropped unread
    // (as too short for its feed, say) leaves this one to be read.
    const twin = await q.query<{ id: string }>(
      `select id from items
        where source_id = $1 and id <> $2 and platform <> $4 and raw->>'titleKey' = $3
          and content_status = 'ready' and not (raw ? 'duplicateOf')
          and (extraction_status <> 'skipped' or raw->>'skipped' = 'live_was_read')
        order by ingested_at limit 1`,
      [item.source_id, item.id, key, item.platform],
    );
    if (twin.rows[0]) {
      await skip(q, item.id, { duplicateOf: twin.rows[0].id });
      return 'duplicate';
    }
  }
  if (!item.raw?.recap) return 'read';

  const published = new Date(item.published_at).toISOString();
  const lives = await q.query<LiveRow>(
    `select l.id, l.text, l.raw->>'startedAt' as started, l.raw->>'endedAt' as ended,
            (l.content_status = 'ready' and exists (select 1 from item_segments s where s.item_id = l.id)) as read,
            exists (select 1 from items r where r.raw->>'recapOf' = l.id::text and r.id <> $2) as claimed
       from items l
      where l.source_id = $1 and l.id <> $2 and l.raw->>'live' = 'true'
        and l.raw ? 'startedAt' and l.raw ? 'endedAt'
        and (l.raw->>'endedAt')::timestamptz <= $3::timestamptz
        and (l.raw->>'endedAt')::timestamptz > $3::timestamptz - interval '${RECAP_WINDOW_HOURS} hours'`,
    [item.source_id, item.id, published],
  );

  const same = lives.rows.filter((l) => l.read).find((l) => recapOverlap(item.text, l.text) >= SAME_STREAM_OVERLAP);
  if (same) {
    await skip(q, item.id, { recapOf: same.id, skipped: 'live_was_read' });
    return 'live_was_read';
  }

  // Of the lives that could not be read, the longest: a day's main stream, not a short extra one.
  const length = (l: LiveRow) => Date.parse(l.ended) - Date.parse(l.started);
  const unread = lives.rows
    .filter((l) => !l.read && !l.claimed && length(l) > 0)
    .sort((a, b) => length(b) - length(a));
  const live = unread[0];
  if (!live) return 'read';
  await q.query(`update items set raw = raw || $2::jsonb where id = $1`, [
    item.id,
    JSON.stringify({
      recapOf: live.id,
      liveStartedAt: new Date(live.started).toISOString(),
      liveEndedAt: new Date(live.ended).toISOString(),
      ...(item.recap_seconds ? { recapSeconds: Math.round(item.recap_seconds) } : {}),
    }),
  ]);
  return 'dated';
}

async function skip(q: Queryable, itemId: string, patch: Record<string, unknown>): Promise<void> {
  await q.query(`update items set extraction_status = 'skipped', raw = raw || $2::jsonb where id = $1`, [
    itemId,
    JSON.stringify(patch),
  ]);
}
