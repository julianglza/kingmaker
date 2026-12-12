-- Emails left on the waitlist page while the app is invite-only. Inviting one lets that address in:
-- signing in with it opens the app at once. Read and written only by the app's server.
create table waitlist (
  id bigint generated always as identity primary key,
  email text not null,
  created_at timestamptz not null default now(),
  invited_at timestamptz
);
create unique index waitlist_email_idx on waitlist (lower(email));
create index waitlist_created_idx on waitlist (created_at desc);
alter table waitlist enable row level security;
revoke all on waitlist from anon, authenticated;
