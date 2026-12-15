-- What people send from the app: a source they want read, or feedback, a feature idea or a bug.
-- The admin reads it in Settings. Read and written only by the app's server.
create table feedback (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('source', 'feedback', 'feature', 'bug')),
  -- For a source: where it lives. Null otherwise.
  source_type text check (source_type in ('x', 'youtube', 'newsletter', 'wallet', 'other')),
  -- For a source: its handle, address or link.
  target text,
  body text not null default '',
  -- Null for a visitor without an account.
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index feedback_open_idx on feedback (done_at nulls first, created_at desc);
alter table feedback enable row level security;
revoke all on feedback from anon, authenticated;
