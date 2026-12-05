-- A one-line statement of the position or claim, written by the extractor for the collapsed feed
-- row. `thesis` stays as the fuller reasoning shown when the row is opened. Null for signals
-- extracted before prompt v4 and for trades imported from wallets; readers fall back to `thesis`.

alter table signals add column headline text;
