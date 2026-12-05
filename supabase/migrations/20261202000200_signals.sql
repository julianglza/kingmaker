-- Extraction output and market data: assets, candles, extraction runs, signals, marks.

create table assets (
  id uuid primary key default gen_random_uuid(),
  asset_class text not null default 'crypto'
    check (asset_class in ('crypto', 'stock', 'etf', 'commodity', 'index', 'fx', 'other')),
  -- how the asset is priced: a CoinGecko coin id, an onchain token (network + contract), or not priced
  price_source text not null default 'none' check (price_source in ('cg_coin', 'cg_onchain', 'none')),
  coingecko_id text unique,
  network text,
  contract_address text,
  pool_address text,
  symbol text not null,
  name text not null,
  image_url text,
  meta jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (network, contract_address)
);
create index assets_symbol_idx on assets (lower(symbol));

-- Cashtags, tickers and names that resolve to an asset.
create table asset_aliases (
  alias text not null,
  asset_id uuid not null references assets (id) on delete cascade,
  kind text not null default 'ticker' check (kind in ('ticker', 'cashtag', 'name', 'address')),
  primary key (alias, asset_id)
);

create table price_candles (
  asset_id uuid not null references assets (id) on delete cascade,
  interval text not null check (interval in ('1m', '5m', '1h', '1d')),
  ts timestamptz not null,
  open numeric not null,
  high numeric not null,
  low numeric not null,
  close numeric not null,
  volume numeric,
  primary key (asset_id, interval, ts)
);

-- One row per LLM run over an item.
create table extractions (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items (id) on delete cascade,
  model text not null,
  prompt_version text not null,
  status text not null default 'ok' check (status in ('ok', 'empty', 'error')),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric(14, 6) not null default 0,
  output jsonb,
  error text,
  created_at timestamptz not null default now()
);
create index extractions_item_idx on extractions (item_id, created_at desc);

-- The extracted unit shown in the feed: a scored call or an unscored take.
create table signals (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items (id) on delete cascade,
  extraction_id uuid references extractions (id) on delete set null,
  source_id uuid not null references sources (id) on delete cascade,
  type text not null check (type in ('call', 'take')),
  asset_id uuid references assets (id) on delete set null,
  -- the asset as written in the source, kept for unresolved or re-resolved assets
  asset_text text,
  direction text check (direction in ('long', 'short', 'neutral')),
  thesis text not null,
  quote text,
  leverage numeric(8, 2),
  timeframe_label text,
  horizon_seconds integer,
  stated_entry numeric,
  stated_target numeric,
  stated_stop numeric,
  conviction smallint check (conviction between 1 and 5),
  importance smallint check (importance between 1 and 5),
  confidence real check (confidence between 0 and 1),
  called_at timestamptz not null,
  entry_price numeric,
  entry_price_at timestamptz,
  entry_granularity text check (entry_granularity in ('live', '1m', '5m', '1h', '1d')),
  outcome text not null default 'unscored' check (outcome in ('unscored', 'open', 'hit', 'miss')),
  resolved_at timestamptz,
  return_pct numeric(12, 4),
  max_favorable_pct numeric(12, 4),
  max_adverse_pct numeric(12, 4),
  status text not null default 'active' check (status in ('active', 'hidden', 'duplicate')),
  created_at timestamptz not null default now()
);
create index signals_feed_idx on signals (called_at desc) where status = 'active';
create index signals_source_idx on signals (source_id, called_at desc);
create index signals_asset_idx on signals (asset_id, called_at desc);
create index signals_open_idx on signals (called_at) where outcome = 'open';

-- Mark-to-market snapshots at fixed horizons ('1h', '24h', '7d', '30d', 'horizon', 'latest').
create table signal_marks (
  signal_id uuid not null references signals (id) on delete cascade,
  horizon text not null,
  price numeric not null,
  return_pct numeric(12, 4) not null,
  marked_at timestamptz not null default now(),
  primary key (signal_id, horizon)
);

alter table assets enable row level security;
alter table asset_aliases enable row level security;
alter table price_candles enable row level security;
alter table extractions enable row level security;
alter table signals enable row level security;
alter table signal_marks enable row level security;

create policy "read assets" on assets for select to authenticated using (true);
create policy "read asset_aliases" on asset_aliases for select to authenticated using (true);
create policy "read price_candles" on price_candles for select to authenticated using (true);
create policy "read extractions" on extractions for select to authenticated using (true);
create policy "read signals" on signals for select to authenticated using (true);
create policy "read signal_marks" on signal_marks for select to authenticated using (true);
