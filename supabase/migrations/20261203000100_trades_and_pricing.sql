-- Hyperliquid trader positions as a source, a Hyperdash credit budget, and the
-- fields extraction and pricing need on signals.

alter table feeds drop constraint feeds_kind_check;
alter table feeds add constraint feeds_kind_check check (kind in ('x_list', 'rss', 'youtube', 'hyperdash'));

alter table sources drop constraint sources_kind_check;
alter table sources add constraint sources_kind_check check (kind in ('x_account', 'publication', 'show', 'trader'));

alter table items drop constraint items_platform_check;
alter table items add constraint items_platform_check check (platform in ('x', 'rss', 'youtube', 'hyperliquid'));
alter table items drop constraint items_kind_check;
alter table items add constraint items_kind_check
  check (kind in ('post', 'reply', 'quote', 'repost', 'article', 'episode', 'trade'));

alter table budgets drop constraint budgets_provider_check;
alter table budgets add constraint budgets_provider_check
  check (provider in ('x', 'anthropic', 'coingecko', 'hyperdash'));
insert into budgets (provider, unit, daily_limit, monthly_limit) values ('hyperdash', 'credits', 15000, 450000);

alter table asset_aliases drop constraint asset_aliases_kind_check;
alter table asset_aliases add constraint asset_aliases_kind_check
  check (kind in ('ticker', 'cashtag', 'name', 'address', 'hl_market'));
-- One asset per alias: a ticker resolves the same way every time.
create unique index asset_aliases_alias_idx on asset_aliases (alias);

alter table signals
  -- 'extracted' by the LLM from a post or transcript, or a real 'trade' imported from a wallet
  add column origin text not null default 'extracted' check (origin in ('extracted', 'trade')),
  -- what the extractor saw: ticker, asset class, contract address, speaker, transcript offset
  add column asset_hint jsonb not null default '{}',
  add column pricing_status text not null default 'pending'
    check (pricing_status in ('pending', 'priced', 'unresolved', 'unpriced', 'none')),
  add column pricing_attempts integer not null default 0,
  add column size_usd numeric,
  add column exit_price numeric,
  add column realized_pnl_usd numeric;
create index signals_pricing_idx on signals (created_at) where pricing_status = 'pending';
create index signals_open_trades_idx on signals (source_id) where origin = 'trade' and outcome = 'open';
