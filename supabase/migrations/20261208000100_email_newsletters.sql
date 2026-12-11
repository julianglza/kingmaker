-- Email newsletters: issues read from a newsletter inbox, one source per newsletter that sends to it.
alter table feeds drop constraint feeds_kind_check;
alter table feeds add constraint feeds_kind_check check (kind in ('x_list', 'rss', 'youtube', 'hyperdash', 'podcast', 'email'));

alter table items drop constraint items_platform_check;
alter table items add constraint items_platform_check check (platform in ('x', 'rss', 'youtube', 'hyperliquid', 'podcast', 'email'));
