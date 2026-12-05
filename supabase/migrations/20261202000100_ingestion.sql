-- Ingestion and storage: feeds, sources, raw items, run log, budgets, usage ledger.
-- Shared corpus tables (feeds, sources, items) are global; only the worker writes them.

create table feeds (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('x_list', 'rss', 'youtube')),
  name text not null,
  -- X list id, feed URL, or YouTube channel id
  external_ref text not null,
  config jsonb not null default '{}',
  enabled boolean not null default true,
  poll_interval_seconds integer not null default 900 check (poll_interval_seconds >= 60),
  next_poll_at timestamptz not null default now(),
  locked_until timestamptz,
  -- per-kind polling state: last seen id, etag, post rate, member sync time
  cursor jsonb not null default '{}',
  last_polled_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  consecutive_failures integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, external_ref)
);
create index feeds_due_idx on feeds (next_poll_at) where enabled;

-- The person or publication that earns a hit rate.
create table sources (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('x_account', 'publication', 'show')),
  -- X user id, feed URL, or YouTube channel id
  external_id text not null,
  handle text,
  name text not null,
  url text,
  avatar_url text,
  bio text,
  meta jsonb not null default '{}',
  muted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, external_id)
);

create table feed_sources (
  feed_id uuid not null references feeds (id) on delete cascade,
  source_id uuid not null references sources (id) on delete cascade,
  primary key (feed_id, source_id)
);

create table items (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('x', 'rss', 'youtube')),
  external_id text not null,
  feed_id uuid references feeds (id) on delete set null,
  source_id uuid not null references sources (id) on delete cascade,
  kind text not null check (kind in ('post', 'reply', 'quote', 'repost', 'article', 'episode')),
  url text,
  title text,
  text text not null default '',
  lang text,
  published_at timestamptz not null,
  ingested_at timestamptz not null default now(),
  -- last time the provider returned this item; drives X billing dedupe
  last_read_at timestamptz not null default now(),
  parent_external_id text,
  conversation_id text,
  metrics jsonb not null default '{}',
  raw jsonb not null default '{}',
  content_hash text not null,
  -- 'pending_transcript' items wait for a transcript before extraction
  content_status text not null default 'ready'
    check (content_status in ('ready', 'pending_transcript', 'unavailable')),
  content_attempts integer not null default 0,
  content_next_attempt_at timestamptz,
  extraction_status text not null default 'pending'
    check (extraction_status in ('pending', 'processing', 'done', 'skipped', 'failed')),
  extraction_attempts integer not null default 0,
  extraction_locked_until timestamptz,
  unique (platform, external_id)
);
create index items_published_idx on items (published_at desc);
create index items_source_idx on items (source_id, published_at desc);
create index items_extraction_queue_idx on items (ingested_at)
  where extraction_status = 'pending' and content_status = 'ready';
create index items_transcript_queue_idx on items (content_next_attempt_at)
  where content_status = 'pending_transcript';

-- Chunks of long content (transcripts, newsletter issues).
create table item_segments (
  item_id uuid not null references items (id) on delete cascade,
  idx integer not null,
  start_seconds numeric(10, 2),
  end_seconds numeric(10, 2),
  text text not null,
  primary key (item_id, idx)
);

create table ingest_runs (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid not null references feeds (id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running'
    check (status in ('running', 'ok', 'not_modified', 'budget_blocked', 'error')),
  fetched_count integer not null default 0,
  new_count integer not null default 0,
  request_count integer not null default 0,
  cost numeric(14, 6) not null default 0,
  error text,
  meta jsonb not null default '{}'
);
create index ingest_runs_feed_idx on ingest_runs (feed_id, started_at desc);

-- Spend limits per provider. A missing or disabled row blocks all spend (fail closed).
create table budgets (
  provider text primary key check (provider in ('x', 'anthropic', 'coingecko')),
  -- 'usd' for X and Anthropic, 'credits' for CoinGecko call credits
  unit text not null default 'usd' check (unit in ('usd', 'credits')),
  daily_limit numeric(14, 4) not null check (daily_limit >= 0),
  monthly_limit numeric(14, 4) not null check (monthly_limit >= 0),
  -- day of month the billing cycle resets (UTC)
  cycle_start_day integer not null default 1 check (cycle_start_day between 1 and 28),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into budgets (provider, unit, daily_limit, monthly_limit) values
  ('x', 'usd', 2, 30),
  ('anthropic', 'usd', 2, 40),
  ('coingecko', 'credits', 15000, 450000);

-- Every billed operation. 'reserved' rows hold worst-case cost until settled.
create table usage_ledger (
  id bigint generated always as identity primary key,
  provider text not null references budgets (provider),
  operation text not null,
  status text not null default 'settled' check (status in ('reserved', 'settled', 'released')),
  estimated_cost numeric(14, 6) not null default 0,
  cost numeric(14, 6) not null default 0,
  feed_id uuid references feeds (id) on delete set null,
  run_id uuid references ingest_runs (id) on delete set null,
  item_id uuid references items (id) on delete set null,
  -- units, model, token counts and anything else needed to audit the cost
  meta jsonb not null default '{}',
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index usage_ledger_period_idx on usage_ledger (provider, created_at);

alter table feeds enable row level security;
alter table sources enable row level security;
alter table feed_sources enable row level security;
alter table items enable row level security;
alter table item_segments enable row level security;
alter table ingest_runs enable row level security;
alter table budgets enable row level security;
alter table usage_ledger enable row level security;

-- Signed-in users read the shared corpus; only the worker (which bypasses RLS) writes it.
create policy "read feeds" on feeds for select to authenticated using (true);
create policy "read sources" on sources for select to authenticated using (true);
create policy "read feed_sources" on feed_sources for select to authenticated using (true);
create policy "read items" on items for select to authenticated using (true);
create policy "read item_segments" on item_segments for select to authenticated using (true);
create policy "read ingest_runs" on ingest_runs for select to authenticated using (true);
create policy "read budgets" on budgets for select to authenticated using (true);
create policy "read usage_ledger" on usage_ledger for select to authenticated using (true);
