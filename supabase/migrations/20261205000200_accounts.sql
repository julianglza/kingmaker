-- Accounts: sign-in with Google, an email code or a wallet. A profile is created on first sign-in.
-- The first account becomes the admin and takes over the rows the app kept before sign-in existed.

alter table profiles
  add column handle text,
  add column avatar_url text,
  -- admin runs the install (sources, spend limits, refresh); member uses it
  add column role text not null default 'member' check (role in ('admin', 'member')),
  -- waitlist: signed in, waiting to be let in
  add column access text not null default 'active' check (access in ('active', 'waitlist')),
  add column plan text not null default 'free',
  add column onboarded_at timestamptz,
  add column updated_at timestamptz not null default now();

create unique index profiles_handle_idx on profiles (lower(handle));

-- A wallet used to sign in is proven by its signature; one added by address is only watched.
alter table wallets
  add column verified boolean not null default false,
  add column is_primary boolean not null default false;

-- The server reads and writes the database directly. Supabase's REST API is not used, so nothing
-- is reachable through it: the browser holds a public key and must not be able to read the feed,
-- the spend ledger or anyone's rows with it.
do $$
declare p record;
begin
  for p in select tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
end $$;
alter table if exists _migrations enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
