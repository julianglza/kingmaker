-- The daily brief as structured data (headline, calls, disagreements, themes, numbers), so the
-- app can draw it instead of showing a wall of text. `content` keeps a plain-text version.
alter table briefs add column data jsonb;
