-- Scoring fixes: conditional entries wait for their level, guests on a show are their own
-- source, and a call records whether it is a market or conditional entry.

alter table sources drop constraint sources_kind_check;
alter table sources add constraint sources_kind_check
  check (kind in ('x_account', 'publication', 'show', 'trader', 'person'));

alter table signals drop constraint signals_outcome_check;
alter table signals add constraint signals_outcome_check
  check (outcome in ('unscored', 'waiting', 'open', 'hit', 'miss'));

alter table signals drop constraint signals_entry_granularity_check;
alter table signals add constraint signals_entry_granularity_check
  check (entry_granularity in ('live', '1m', '5m', '1h', '1d', 'stated'));

alter table signals
  -- 'conditional': the author would enter only at a stated level, so scoring starts when price gets there
  add column entry_type text not null default 'market' check (entry_type in ('market', 'conditional')),
  add column speaker text,
  -- the person who made the call when it is not the show's host
  add column speaker_source_id uuid references sources (id) on delete set null;
create index signals_speaker_idx on signals (speaker_source_id, called_at desc) where speaker_source_id is not null;
create index signals_waiting_idx on signals (called_at) where outcome = 'waiting';
