-- The holdings part of the brief: written per person from their own wallets, kept apart from the
-- shared daily brief. `holdings_key` names the coins it was written for, so a changed wallet gets a
-- fresh one the same day. Never shown to anyone but its owner (user_id null is the local owner).
create table brief_holdings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  brief_date date not null,
  holdings_key text not null,
  data jsonb not null,
  model text,
  cost_usd numeric(14, 6) not null default 0,
  created_at timestamptz not null default now()
);
create index brief_holdings_owner_idx on brief_holdings (user_id, brief_date desc, created_at desc);
alter table brief_holdings enable row level security;
revoke all on brief_holdings from anon, authenticated;

-- Research conversations are listed newest first per person.
create index if not exists research_threads_owner_idx on research_threads (user_id, updated_at desc);
