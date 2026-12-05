-- Per-user data. Every table carries user_id and is readable and writable only by its owner.

create table profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- module layout, theme, feed filters, brief schedule
  settings jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  network text not null default 'solana',
  address text not null,
  label text,
  created_at timestamptz not null default now(),
  unique (user_id, network, address)
);

create table watchlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create table watchlist_assets (
  watchlist_id uuid not null references watchlists (id) on delete cascade,
  asset_id uuid not null references assets (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  position integer not null default 0,
  primary key (watchlist_id, asset_id)
);

create table alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('price_cross', 'pct_move', 'new_call', 'source_post', 'call_resolved')),
  asset_id uuid references assets (id) on delete cascade,
  source_id uuid references sources (id) on delete cascade,
  -- thresholds, window, direction
  rule jsonb not null default '{}',
  enabled boolean not null default true,
  last_triggered_at timestamptz,
  created_at timestamptz not null default now()
);
create index alerts_enabled_idx on alerts (kind) where enabled;

create table alert_events (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references alerts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  signal_id uuid references signals (id) on delete set null,
  payload jsonb not null default '{}',
  triggered_at timestamptz not null default now(),
  read_at timestamptz
);
create index alert_events_user_idx on alert_events (user_id, triggered_at desc);

create table briefs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  brief_date date not null,
  title text,
  content text not null,
  -- signal and item ids the brief cites
  citations jsonb not null default '[]',
  model text,
  cost_usd numeric(14, 6) not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, brief_date)
);

create table research_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table research_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references research_threads (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content jsonb not null,
  citations jsonb not null default '[]',
  cost_usd numeric(14, 6) not null default 0,
  created_at timestamptz not null default now()
);
create index research_messages_thread_idx on research_messages (thread_id, created_at);

do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'user_settings', 'wallets', 'watchlists', 'watchlist_assets',
    'alerts', 'alert_events', 'briefs', 'research_threads', 'research_messages'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy "own rows" on %I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t
    );
  end loop;
end $$;
