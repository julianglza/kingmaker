-- Our read of an X post: what a reader cannot see from the post alone (what it implies, what an
-- attached chart shows, how it relates to the author's earlier views). Written once per post; an
-- empty string means there was nothing worth adding, and analysis_at keeps it from being asked again.
alter table items add column analysis text;
alter table items add column analysis_at timestamptz;
alter table items add column analysis_model text;
