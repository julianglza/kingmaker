-- How an account was let in while the app is invite-only, when not by the admin: 'link' for the
-- invite link (/join/<code>). Counted against the link's limit, and shown to the admin.
alter table profiles add column invited_via text check (invited_via in ('link'));
