import type { Db } from './db';

/** 'deleted': the post is gone from X or no longer public. 'request': X or its author asked for it. */
export type RemovalReason = 'deleted' | 'request';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Remove a stored X post: everything read from it and written about it goes, in one transaction.
 *
 * - Its signals are deleted, with their marks and the alerts that fired for them.
 * - Its text, title, raw payload, metrics and our read of it are emptied, and so is what the
 *   model wrote when extracting it. The cost of those extractions stays on the record.
 * - The copy other posts keep of it (the post they quote or reply to) is dropped from them.
 *
 * The row itself stays as a tombstone: its external_id keeps the post from being stored again,
 * content_status 'unavailable' and extraction_status 'skipped' keep it out of every queue, and
 * removed_at and removed_reason say when and why.
 *
 * Returns false, changing nothing, when there is no such item, it is not an X post, or it was
 * already removed.
 */
export async function removePost(db: Db, itemId: string, reason: RemovalReason, now: Date = new Date()): Promise<boolean> {
  if (!UUID.test(itemId)) return false;
  return db.tx(async (q) => {
    const { rows } = await q.query<{ external_id: string }>(
      `select external_id from items where id = $1 and platform = 'x' and removed_at is null for update`,
      [itemId],
    );
    const post = rows[0];
    if (!post) return false;

    // Alert events outlive their signal (the link is set to null), and they quote it: they go first.
    await q.query(`delete from alert_events where signal_id in (select id from signals where item_id = $1)`, [itemId]);
    // Marks go with their signal.
    await q.query(`delete from signals where item_id = $1`, [itemId]);
    await q.query(`update extractions set output = null, error = null where item_id = $1`, [itemId]);
    await q.query(`delete from item_segments where item_id = $1`, [itemId]);
    await q.query(
      `update items
          set text = '', title = null, raw = '{}'::jsonb, metrics = '{}'::jsonb, content_hash = '',
              analysis = null, analysis_model = null,
              content_status = 'unavailable', extraction_status = 'skipped', extraction_locked_until = null,
              removed_at = $2, removed_reason = $3
        where id = $1`,
      [itemId, now.toISOString(), reason],
    );
    for (const copy of ['quoted', 'replied']) {
      await q.query(`update items set raw = raw - $2::text where platform = 'x' and raw->$2::text->>'id' = $1`, [post.external_id, copy]);
    }
    return true;
  });
}
