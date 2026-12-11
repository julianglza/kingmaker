-- Podcast feeds: a show's episodes, read from the transcripts its podcast host publishes.
alter table feeds drop constraint feeds_kind_check;
alter table feeds add constraint feeds_kind_check check (kind in ('x_list', 'rss', 'youtube', 'hyperdash', 'podcast'));

alter table items drop constraint items_platform_check;
alter table items add constraint items_platform_check check (platform in ('x', 'rss', 'youtube', 'hyperliquid', 'podcast'));

-- The same episode arriving from a show's YouTube channel and its podcast is matched on its title.
create index items_title_key_idx on items (source_id, (raw->>'titleKey')) where raw ? 'titleKey';
-- A recap is matched to the live stream it was cut from; a live is claimed by one recap.
create index items_recap_of_idx on items ((raw->>'recapOf')) where raw ? 'recapOf';
