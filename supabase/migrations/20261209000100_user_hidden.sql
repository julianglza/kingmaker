-- What each person has chosen not to see. Sources are read once for everyone; this only filters
-- what one person's feed, research and briefs show. A source is hidden when it is hidden itself, or
-- when every feed it comes from is hidden (a whole X list, the trader import, the newsletter inbox).
-- user_id is null for the owner of an install without sign-in, as in the other per-person tables.
create table user_hidden (
  user_id uuid references auth.users (id) on delete cascade,
  kind text not null check (kind in ('source', 'feed')),
  ref_id uuid not null,
  created_at timestamptz not null default now()
);
create unique index user_hidden_key on user_hidden (coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, ref_id);

alter table user_hidden enable row level security;
revoke all on user_hidden from anon, authenticated;
