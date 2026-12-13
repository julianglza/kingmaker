-- Keeping stored X posts in step with X. A post that was deleted on X, or whose account went
-- private or was suspended, is removed here too: its signals are deleted and its content is
-- emptied. The row stays as a tombstone (its external_id, with content_status 'unavailable' and
-- extraction_status 'skipped'), so the same post is never stored or read again.

-- When the post was last confirmed to still be on X by the freshness check. Kept apart from
-- last_read_at, which says when X last billed us for the post and must not move on a free check.
alter table items add column checked_at timestamptz;
-- When the post's content was removed, and why: 'deleted' (gone from X, or no longer public) or
-- 'request' (X or the account's owner asked for it).
alter table items add column removed_at timestamptz;
alter table items add column removed_reason text check (removed_reason in ('deleted', 'request'));
