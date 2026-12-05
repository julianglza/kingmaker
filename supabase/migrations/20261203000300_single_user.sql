-- The app runs for one owner before sign-in exists. Rows with no user_id belong to that owner;
-- when accounts are added they are assigned to the first user. RLS still limits signed-in
-- users to their own rows.
alter table wallets alter column user_id drop not null;
alter table watchlists alter column user_id drop not null;
alter table watchlist_assets alter column user_id drop not null;
alter table alerts alter column user_id drop not null;
alter table alert_events alter column user_id drop not null;
alter table briefs alter column user_id drop not null;
alter table research_threads alter column user_id drop not null;
alter table research_messages alter column user_id drop not null;
create unique index briefs_owner_date_idx on briefs (brief_date) where user_id is null;
create unique index wallets_owner_idx on wallets (network, address) where user_id is null;
