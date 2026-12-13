import { contentHash, type Queryable } from '@app/core';

export interface SourceInput {
  kind: 'x_account' | 'publication' | 'show' | 'trader' | 'person';
  externalId: string;
  name: string;
  handle?: string | null;
  url?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  meta?: Record<string, unknown>;
}

/**
 * Insert or refresh a source. A placeholder (an author seen before their profile is known)
 * never overwrites a real profile.
 */
export async function upsertSource(
  q: Queryable,
  input: SourceInput,
  opts: { placeholder?: boolean } = {},
): Promise<string> {
  const params = [
    input.kind,
    input.externalId,
    // Some X display names are only emoji or invisible marks; the handle reads better than nothing.
    /[\p{L}\p{N}]/u.test(input.name) || !input.handle ? input.name : input.handle,
    input.handle ?? null,
    input.url ?? null,
    input.avatarUrl ?? null,
    input.bio ?? null,
    JSON.stringify({ ...input.meta, ...(opts.placeholder ? { placeholder: true } : {}) }),
  ];
  const insert = `insert into sources (kind, external_id, name, handle, url, avatar_url, bio, meta)
                  values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`;
  if (opts.placeholder) {
    await q.query(`${insert} on conflict (kind, external_id) do nothing`, params);
    const { rows } = await q.query<{ id: string }>(
      'select id from sources where kind = $1 and external_id = $2',
      [input.kind, input.externalId],
    );
    return rows[0]!.id;
  }
  const { rows } = await q.query<{ id: string }>(
    `${insert}
     on conflict (kind, external_id) do update
       -- A feed that does not carry a picture, address or bio (a YouTube or newsletter feed) leaves
       -- the one found for the source earlier in place.
       set name = excluded.name, handle = excluded.handle, url = coalesce(excluded.url, sources.url),
           avatar_url = coalesce(excluded.avatar_url, sources.avatar_url), bio = coalesce(excluded.bio, sources.bio),
           -- Merged, not replaced: a show's cast and other settings kept in meta outlive each poll.
           -- A profile arriving for a placeholder clears the placeholder mark.
           meta = (sources.meta - 'placeholder') || excluded.meta, updated_at = now()
     returning id`,
    params,
  );
  return rows[0]!.id;
}

export async function linkFeedSource(q: Queryable, feedId: string, sourceId: string): Promise<void> {
  await q.query('insert into feed_sources (feed_id, source_id) values ($1, $2) on conflict do nothing', [
    feedId,
    sourceId,
  ]);
}

export interface ItemInput {
  platform: 'x' | 'rss' | 'youtube' | 'hyperliquid' | 'podcast' | 'email';
  externalId: string;
  feedId: string;
  sourceId: string;
  kind: 'post' | 'reply' | 'quote' | 'repost' | 'article' | 'episode' | 'trade';
  url?: string | null;
  title?: string | null;
  text: string;
  lang?: string | null;
  publishedAt: Date;
  parentExternalId?: string | null;
  conversationId?: string | null;
  metrics?: Record<string, unknown>;
  raw?: unknown;
  contentStatus?: 'ready' | 'pending_transcript';
  extractionStatus?: 'pending' | 'skipped';
}

/**
 * Insert an item once. A repeat sighting only refreshes its metrics and last-read time. An item
 * whose content is gone (content_status 'unavailable', which is how a removed X post is kept)
 * does not get its metrics back either: its row stays so that seeing it again stores nothing.
 */
export async function upsertItem(
  q: Queryable,
  item: ItemInput,
  now: Date,
): Promise<{ id: string; inserted: boolean }> {
  const pendingTranscript = item.contentStatus === 'pending_transcript';
  const { rows } = await q.query<{ id: string; inserted: boolean }>(
    `insert into items (platform, external_id, feed_id, source_id, kind, url, title, text, lang, published_at,
                        parent_external_id, conversation_id, metrics, raw, content_hash, content_status,
                        content_next_attempt_at, extraction_status, ingested_at, last_read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16, $17, $18, $19, $19)
     on conflict (platform, external_id) do update
       set metrics = case when items.content_status = 'unavailable' then items.metrics else excluded.metrics end,
           last_read_at = excluded.last_read_at
     returning id, (xmax = 0) as inserted`,
    [
      item.platform,
      item.externalId,
      item.feedId,
      item.sourceId,
      item.kind,
      item.url ?? null,
      item.title ?? null,
      item.text,
      item.lang ?? null,
      item.publishedAt.toISOString(),
      item.parentExternalId ?? null,
      item.conversationId ?? null,
      JSON.stringify(item.metrics ?? {}),
      JSON.stringify(item.raw ?? {}),
      contentHash(`${item.title ?? ''}\n${item.text}`),
      item.contentStatus ?? 'ready',
      pendingTranscript ? now.toISOString() : null,
      item.extractionStatus ?? 'pending',
      now.toISOString(),
    ],
  );
  return rows[0]!;
}

export interface SegmentInput {
  text: string;
  startSeconds?: number | null;
  endSeconds?: number | null;
}

export async function replaceSegments(q: Queryable, itemId: string, segments: SegmentInput[]): Promise<void> {
  await q.query('delete from item_segments where item_id = $1', [itemId]);
  for (const [idx, s] of segments.entries()) {
    await q.query(
      'insert into item_segments (item_id, idx, start_seconds, end_seconds, text) values ($1, $2, $3, $4, $5)',
      [itemId, idx, s.startSeconds ?? null, s.endSeconds ?? null, s.text],
    );
  }
}
