import "server-only";
import { cache } from "react";
import { getDb, query } from "./db";
import { myHidden } from "./visibility";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER_AGENT = "Mozilla/5.0 (compatible; feed-reader/1.0)";

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** One resolved call, as a mark in a source's record. */
export interface Mark {
  id: string;
  hit: boolean;
  returnPct: number | null;
  symbol: string | null;
}

export interface SourceRow {
  id: string;
  kind: "x_account" | "publication" | "show" | "trader" | "person";
  name: string;
  handle: string | null;
  avatar: string | null;
  muted: boolean;
  /** A person a show's cast lists as one of its hosts. */
  host: boolean;
  signals: number;
  calls: number;
  open: number;
  lastAt: string | null;
  /** Null for X accounts, which are never scored. */
  resolved: number | null;
  hits: number | null;
  avgReturn: number | null;
  best: number | null;
  worst: number | null;
  /** Last resolved calls, oldest first. Always empty for X accounts. */
  record: Mark[];
}

interface RawSource {
  id: string;
  kind: SourceRow["kind"];
  name: string;
  handle: string | null;
  avatar_url: string | null;
  muted: boolean;
  host: boolean;
  signals: number;
  calls: number;
  open: number;
  last_at: string | null;
  resolved: number | null;
  hits: number | null;
  avg_return: number | null;
  best: number | null;
  worst: number | null;
}

/**
 * True for a person some show's cast lists as a host (sources.meta.cast; names compared as the
 * worker keys people: lowercase letters and digits).
 */
const HOSTS = (alias: string) => `(${alias}.kind = 'person' and exists (
  select 1 from sources sh
   cross join lateral jsonb_array_elements(case when jsonb_typeof(sh.meta->'cast') = 'array' then sh.meta->'cast' else '[]'::jsonb end) c
   where sh.kind = 'show' and c->>'role' in ('host', 'show') and lower(regexp_replace(c->>'name', '[^a-zA-Z0-9]', '', 'g')) = ${alias}.external_id))`;

/**
 * Every source with its activity. A call made by a guest counts for the guest, not the show.
 * Performance columns are computed only for sources that are not X accounts: those are never
 * scored, so the numbers are not even read for them.
 */
async function sourceRows(id?: string): Promise<RawSource[]> {
  return query<RawSource>(
    // A call made on a show counts for whoever said it, and for the show: a show's page lists
    // everything said on it, so its figures count the same rows instead of reading zero above them.
    `with attributed as (
       select w.who, w.who = coalesce(s.speaker_source_id, s.source_id) as own, s.type, s.outcome, s.return_pct, s.called_at
         from signals s
         cross join lateral (select coalesce(s.speaker_source_id, s.source_id) as who union select s.source_id) w
        where s.status = 'active'
     )
     select src.id, src.kind, src.name, src.handle, src.avatar_url, src.muted, ${HOSTS("src")} as host,
            count(t.who)::int as signals,
            count(*) filter (where t.type = 'call')::int as calls,
            count(*) filter (where t.outcome in ('open', 'waiting'))::int as open,
            max(t.called_at) as last_at,
            case when src.kind = 'x_account' then null else count(*) filter (where t.outcome in ('hit', 'miss'))::int end as resolved,
            case when src.kind = 'x_account' then null else count(*) filter (where t.outcome = 'hit')::int end as hits,
            case when src.kind = 'x_account' then null else avg(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as avg_return,
            case when src.kind = 'x_account' then null else max(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as best,
            case when src.kind = 'x_account' then null else min(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as worst
       from sources src left join attributed t on t.who = src.id and (t.own or src.kind = 'show')
      ${id ? "where src.id = $1" : ""}
      group by src.id
      ${id ? "" : "having count(t.who) > 0 or src.muted"}
      order by src.name`,
    id ? [id] : [],
  );
}

/** The last `limit` resolved calls of each scored source, oldest first. X accounts are left out. */
async function records(limit: number, id?: string): Promise<Map<string, Mark[]>> {
  const rows = await query<{ who: string; id: string; outcome: string; return_pct: number | null; symbol: string | null }>(
    `select who, id, outcome, return_pct, symbol from (
       select w.who, s.id, s.outcome, s.return_pct::float8 as return_pct, a.symbol,
              coalesce(s.resolved_at, s.called_at) as at,
              row_number() over (partition by w.who order by coalesce(s.resolved_at, s.called_at) desc, s.id) as n
         from signals s
         cross join lateral (select coalesce(s.speaker_source_id, s.source_id) as who union select s.source_id) w
         join sources src on src.id = w.who
         left join assets a on a.id = s.asset_id
        where s.status = 'active' and s.outcome in ('hit', 'miss') and src.kind <> 'x_account'
          and (w.who = coalesce(s.speaker_source_id, s.source_id) or src.kind = 'show')
          ${id ? "and src.id = $2" : ""}
     ) r where n <= $1 order by who, at, id`,
    id ? [limit, id] : [limit],
  );
  const out = new Map<string, Mark[]>();
  for (const r of rows) {
    const list = out.get(r.who) ?? [];
    list.push({ id: r.id, hit: r.outcome === "hit", returnPct: r.return_pct, symbol: r.symbol });
    out.set(r.who, list);
  }
  return out;
}

function shape(r: RawSource, record: Mark[]): SourceRow {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    handle: r.handle,
    avatar: r.avatar_url,
    muted: r.muted,
    host: r.host,
    signals: r.signals,
    calls: r.calls,
    open: r.open,
    lastAt: r.last_at ? new Date(r.last_at).toISOString() : null,
    resolved: r.resolved,
    hits: r.hits,
    avgReturn: r.avg_return,
    best: r.best,
    worst: r.worst,
    record: r.kind === "x_account" ? [] : record,
  };
}

export async function sourceBoard(): Promise<SourceRow[]> {
  const [rows, marks] = await Promise.all([sourceRows(), records(10)]);
  return rows.map((r) => shape(r, marks.get(r.id) ?? []));
}

export async function sourceProfile(id: string): Promise<SourceRow | null> {
  if (!isUuid(id)) return null;
  const [rows, marks] = await Promise.all([sourceRows(id), records(24, id)]);
  return rows[0] ? shape(rows[0], marks.get(id) ?? []) : null;
}

export async function setSourceMuted(id: string, muted: boolean): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(`update sources set muted = $2, updated_at = now() where id = $1 returning id`, [id, muted]);
  return res.rows.length > 0;
}

// ── Feeds ────────────────────────────────────────────────────────────────────

/** An account as the Sources page manages it: who it is, how active it is, and whether it is on. */
export interface ManagedAccount {
  id: string;
  kind: SourceRow["kind"];
  name: string;
  handle: string | null;
  avatar: string | null;
  muted: boolean;
  /** A person a show's cast lists as one of its hosts. */
  host: boolean;
  /** Posts, episodes or trades stored from it. */
  items: number;
  signals: number;
  calls: number;
  /** When it last posted (or traded), whether or not that produced a signal. */
  lastItemAt: string | null;
}

export interface ManagedFeed extends FeedRow {
  /** For a show's feeds: which part of the channel it follows. */
  label: string;
  accounts: ManagedAccount[];
}

/** A show with the feeds it is read from and the guests heard on it. */
export interface ManagedShow {
  /** The show's source id, or the feed's id while the feed has not been read yet. */
  key: string;
  show: ManagedAccount | null;
  name: string;
  feeds: ManagedFeed[];
  guests: ManagedAccount[];
}

/** A newsletter that asked the inbox to confirm a subscription. */
export interface PendingConfirmation {
  id: string;
  newsletter: string;
  subject: string | null;
  link: string;
  /** Shown beside the button, so the admin sees where the link goes before opening it. */
  host: string;
  receivedAt: string;
}

export interface SourceManager {
  lists: ManagedFeed[];
  shows: ManagedShow[];
  traders: ManagedFeed[];
  /** RSS feeds. */
  newsletters: ManagedFeed[];
  /** Newsletter inboxes, with every newsletter that writes to them. */
  inboxes: ManagedFeed[];
  confirmations: PendingConfirmation[];
}

/** What part of a channel a show feed follows, from its reference and config. */
function feedLabel(kind: string, ref: string, config: Record<string, unknown>): string {
  if (kind === "podcast") return "Podcast";
  if (kind !== "youtube") return "";
  const base = /^UULV/.test(ref) ? "Lives" : /^UULF/.test(ref) ? "Videos" : "All uploads";
  return typeof config.titleInclude === "string" && config.titleInclude ? `${base} · ${config.titleInclude}` : base;
}

/**
 * Every feed with the accounts it brings in, for switching either off. An account in two lists
 * appears under both, and switching it off in one switches it off everywhere: a muted account is
 * hidden from the whole app and its posts are no longer read.
 */
/** Worked out once per request: the Manage and Your sources views both read it. */
export const sourceManager = cache(async (): Promise<SourceManager> => {
  const [feeds, configs, accounts, guests, confirmations] = await Promise.all([
    feedList(),
    query<{ id: string; config: Record<string, unknown> }>(`select id, config from feeds`),
    query<RawAccount & { feed_id: string }>(
      `${ACCOUNT_STATS}
       select fs.feed_id, a.* from feed_sources fs join accounts a on a.id = fs.source_id`,
    ),
    query<RawAccount & { show_id: string }>(
      `${ACCOUNT_STATS}
       select distinct on (g.source_id, a.id) g.source_id as show_id, a.*
         from signals g join accounts a on a.id = g.speaker_source_id
        where g.status = 'active' and a.kind = 'person'`,
    ),
    pendingConfirmations(),
  ]);
  const config = new Map(configs.map((c) => [c.id, c.config ?? {}]));
  const byFeed = new Map<string, ManagedAccount[]>();
  for (const a of accounts) byFeed.set(a.feed_id, [...(byFeed.get(a.feed_id) ?? []), account(a)]);
  const order = (list: ManagedAccount[]) =>
    list.sort((x, y) => y.signals - x.signals || (y.lastItemAt ?? "").localeCompare(x.lastItemAt ?? "") || x.name.localeCompare(y.name));
  const managed: ManagedFeed[] = feeds.map((f) => ({ ...f, label: feedLabel(f.kind, f.ref, config.get(f.id) ?? {}), accounts: order(byFeed.get(f.id) ?? []) }));

  const shows = new Map<string, ManagedShow>();
  for (const f of managed.filter((m) => m.kind === "youtube" || m.kind === "podcast")) {
    const show = f.accounts.find((a) => a.kind === "show") ?? null;
    const key = show?.id ?? f.id;
    const entry = shows.get(key) ?? { key, show, name: show?.name ?? f.name, feeds: [], guests: [] };
    entry.feeds.push(f);
    shows.set(key, entry);
  }
  for (const g of guests) shows.get(g.show_id)?.guests.push(account(g));
  for (const s of shows.values()) order(s.guests);

  return {
    lists: managed.filter((f) => f.kind === "x_list"),
    shows: [...shows.values()].sort((a, b) => Number(b.feeds.some((f) => f.enabled)) - Number(a.feeds.some((f) => f.enabled)) || a.name.localeCompare(b.name)),
    traders: managed.filter((f) => f.kind === "hyperdash"),
    newsletters: managed.filter((f) => f.kind === "rss"),
    inboxes: managed.filter((f) => f.kind === "email"),
    confirmations,
  };
});

// ── What one person sees ─────────────────────────────────────────────────────

export interface MyAccount extends ManagedAccount {
  /** Hidden by this person on its own. */
  hidden: boolean;
}

/** A group of sources a person can hide at once: an X list, the tracked traders, the newsletter inbox. */
export interface MyGroup {
  id: string;
  kind: string;
  name: string;
  hidden: boolean;
  accounts: MyAccount[];
}

export interface MyShow {
  show: MyAccount;
  /** Where the show is read from: Lives, Videos, Podcast. */
  parts: string[];
  guests: MyAccount[];
}

export interface MyCatalog {
  lists: MyGroup[];
  shows: MyShow[];
  traders: MyGroup[];
  newsletters: MyGroup[];
}

/**
 * Everything one person can choose to see: every source the platform reads (switched-off feeds and
 * muted sources are left out, since they are not read), with what this person has hidden.
 */
export async function myCatalog(owner: string | null): Promise<MyCatalog> {
  const [data, mine] = await Promise.all([sourceManager(), myHidden(owner)]);
  const account = (a: ManagedAccount): MyAccount => ({ ...a, hidden: mine.sources.has(a.id) });
  const group = (f: ManagedFeed): MyGroup => ({
    id: f.id,
    kind: f.kind,
    name: f.name,
    hidden: mine.feeds.has(f.id),
    accounts: f.accounts.filter((a) => !a.muted).map(account),
  });
  const read = (f: ManagedFeed) => f.enabled;
  return {
    lists: data.lists.filter(read).map(group),
    shows: data.shows
      .filter((s) => s.show && !s.show.muted && s.feeds.some(read))
      .map((s) => ({ show: account(s.show!), parts: s.feeds.filter(read).map((f) => f.label), guests: s.guests.filter((g) => !g.muted).map(account) })),
    traders: data.traders.filter(read).map(group),
    newsletters: [...data.inboxes, ...data.newsletters].filter(read).map(group).filter((g) => g.accounts.length > 0),
  };
}

/** Subscription confirmations from the last two weeks that the admin has not dealt with yet. */
async function pendingConfirmations(): Promise<PendingConfirmation[]> {
  const rows = await query<{ id: string; newsletter: string; title: string | null; link: string; published_at: string }>(
    `select i.id, s.name as newsletter, i.title, i.raw->>'confirmLink' as link, i.published_at
       from items i join sources s on s.id = i.source_id
      where i.platform = 'email' and i.raw ? 'confirmLink' and not (i.raw ? 'confirmDone')
        and i.published_at > now() - interval '14 days'
      order by i.published_at desc`,
  );
  return rows.flatMap((r) => {
    let host: string;
    try {
      host = new URL(r.link).hostname;
    } catch {
      return [];
    }
    return [{ id: r.id, newsletter: r.newsletter, subject: r.title, link: r.link, host, receivedAt: new Date(r.published_at).toISOString() }];
  });
}

/** Marks a subscription confirmation as dealt with, so it leaves the list. */
export async function dismissConfirmation(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(
    `update items set raw = raw || '{"confirmDone": true}'::jsonb where id = $1 and platform = 'email' returning id`,
    [id],
  );
  return res.rows.length > 0;
}

interface RawAccount {
  id: string;
  kind: SourceRow["kind"];
  name: string;
  handle: string | null;
  avatar_url: string | null;
  muted: boolean;
  host: boolean;
  items: number;
  signals: number;
  calls: number;
  last_item_at: string | null;
}

/** Each source with its stored items and the signals credited to it (a guest's calls count for the guest). */
const ACCOUNT_STATS = `
  with item_counts as (
         select source_id, count(*)::int as items, max(published_at) as last_item_at from items group by source_id
       ),
       signal_counts as (
         select coalesce(speaker_source_id, source_id) as who, count(*)::int as signals,
                count(*) filter (where type = 'call')::int as calls
           from signals where status = 'active' group by 1
       ),
       -- A show's own count is everything said on it, whoever said it: with its calls credited to
       -- its hosts and guests it would otherwise read "0 calls" beside a full list of people.
       show_counts as (
         select source_id, count(*)::int as signals, count(*) filter (where type = 'call')::int as calls
           from signals where status = 'active' group by 1
       ),
       accounts as (
         select src.id, src.kind, src.name, src.handle, src.avatar_url, src.muted, ${HOSTS("src")} as host,
                coalesce(i.items, 0) as items,
                coalesce(case when src.kind = 'show' then sc.signals else g.signals end, 0) as signals,
                coalesce(case when src.kind = 'show' then sc.calls else g.calls end, 0) as calls, i.last_item_at
           from sources src
           left join item_counts i on i.source_id = src.id
           left join signal_counts g on g.who = src.id
           left join show_counts sc on sc.source_id = src.id
       )`;

function account(a: RawAccount): ManagedAccount {
  return {
    id: a.id,
    kind: a.kind,
    name: a.name,
    handle: a.handle,
    avatar: a.avatar_url,
    muted: a.muted,
    host: a.host,
    items: a.items,
    signals: a.signals,
    calls: a.calls,
    lastItemAt: a.last_item_at ? new Date(a.last_item_at).toISOString() : null,
  };
}


export interface FeedRow {
  id: string;
  kind: string;
  name: string;
  ref: string;
  enabled: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  items: number;
  /** Never read yet, so removing it loses nothing. */
  removable: boolean;
}

export async function feedList(): Promise<FeedRow[]> {
  const rows = await query<{ id: string; kind: string; name: string; external_ref: string; enabled: boolean; last_success_at: string | null; last_error: string | null; items: number; unread: boolean }>(
    `select f.id, f.kind, f.name, f.external_ref, f.enabled, f.last_success_at, f.last_error, f.last_polled_at is null as unread,
            (select count(*)::int from items i where i.feed_id = f.id) as items
       from feeds f order by f.created_at, f.name`,
  );
  return rows.map((f) => ({
    id: f.id,
    kind: f.kind,
    name: f.name,
    ref: f.external_ref,
    enabled: f.enabled,
    lastSuccessAt: f.last_success_at ? new Date(f.last_success_at).toISOString() : null,
    lastError: f.last_error,
    items: f.items,
    removable: f.unread && f.items === 0,
  }));
}

export async function setFeedEnabled(id: string, enabled: boolean): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(`update feeds set enabled = $2, updated_at = now() where id = $1 returning id`, [id, enabled]);
  return res.rows.length > 0;
}

/** Only public web addresses are fetched: nothing on this machine or a private network. */
function publicUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host.includes(".") && !host.includes(":")) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return null;
  if (host.includes(":")) return null;
  return url;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT, "accept-language": "en" }, signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!res.ok) throw new Error(`Could not open that address (${res.status})`);
  return (await res.text()).slice(0, 3_000_000);
}

function decode(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Accepts a channel id, a channel URL or an @handle and returns the channel id with the channel's
 * name. Same rules as the worker: an id in the input is used as is; otherwise the channel page is
 * opened and its canonical link read.
 */
export async function resolveYoutubeChannel(input: string): Promise<{ id: string; name: string | null }> {
  const value = input.trim();
  const direct = value.match(/(UC[\w-]{22})/);
  let url: string;
  if (direct) url = `https://www.youtube.com/channel/${direct[1]}`;
  else if (/^https?:\/\//i.test(value)) {
    const parsed = publicUrl(value);
    if (!parsed || !/(^|\.)youtube\.com$/.test(parsed.hostname.toLowerCase())) throw new Error("That is not a YouTube address");
    url = parsed.href;
  } else {
    const handle = value.replace(/^@/, "");
    if (!/^[\w.-]{3,30}$/.test(handle)) throw new Error("Enter a channel address, an @handle or a channel id");
    url = `https://www.youtube.com/@${handle}`;
  }
  let html = "";
  try {
    html = await fetchText(url);
  } catch (err) {
    // A known id is still good if the page could not be read; only the name is lost.
    if (direct) return { id: direct[1]!, name: null };
    throw err instanceof Error && err.message.startsWith("Could not open") ? new Error("Could not find that channel") : new Error("Could not reach YouTube");
  }
  const title = html.match(/<meta property="og:title" content="([^"]{1,200})"/)?.[1];
  const name = title ? decode(title) : null;
  if (direct) return { id: direct[1]!, name };
  const match = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ?? html.match(/"(?:externalId|channelId)":"(UC[\w-]{22})"/);
  if (!match) throw new Error("Could not find a channel at that address");
  return { id: match[1]!, name };
}

/** Opens a feed address and returns its title, or throws if it is not an RSS or Atom feed. */
async function readFeedTitle(url: URL): Promise<string | null> {
  let body: string;
  try {
    body = await fetchText(url.href);
  } catch (err) {
    throw err instanceof Error && err.message.startsWith("Could not open") ? err : new Error("Could not reach that address");
  }
  const head = body.slice(0, 20_000);
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(head)) throw new Error("That address is not an RSS or Atom feed");
  const title = head.match(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i)?.[1];
  return title ? decode(title).slice(0, 120) || null : null;
}

export type AddFeedResult = { ok: true; name: string } | { ok: false; error: string };

export type ShowUploads = "lives" | "videos" | "all";

const UPLOAD_LABEL: Record<ShowUploads, string> = { lives: "lives", videos: "videos", all: "" };

/** The X list id in a list address (x.com/i/lists/123…) or on its own. */
export function xListId(input: string): string | null {
  const value = input.trim();
  const id = value.match(/lists\/(\d{5,25})/)?.[1] ?? (/^\d{5,25}$/.test(value) ? value : null);
  return id;
}

/**
 * Adds a feed; the worker reads it on its next run.
 * - A show: a YouTube channel's Live tab, its Videos tab, or every upload. Live tabs are looked at
 *   every five minutes, since a stream's calls are the freshest.
 * - A newsletter: an RSS or Atom feed.
 * - An X list. Its posts are paid for per post read, so adding one adds to the X spend.
 */
export async function addFeed(kind: string, input: string, opts: { uploads?: string; name?: string } = {}): Promise<AddFeedResult> {
  const value = input.trim();
  if (kind !== "youtube" && kind !== "rss" && kind !== "x_list") return { ok: false, error: "Choose a show, a newsletter or an X list" };
  if (!value) return { ok: false, error: kind === "youtube" ? "Enter a channel" : kind === "x_list" ? "Enter a list address" : "Enter a feed address" };
  if (value.length > 400) return { ok: false, error: "That is too long" };
  const db = await getDb();
  try {
    let ref: string;
    let name: string;
    let config: Record<string, unknown> = {};
    let interval = 900;
    if (kind === "youtube") {
      const uploads: ShowUploads = opts.uploads === "lives" || opts.uploads === "videos" ? opts.uploads : "all";
      const channel = await resolveYoutubeChannel(value);
      // Each tab of a channel has its own playlist, and feed: UULV… its streams, UULF… its videos.
      ref = uploads === "all" ? channel.id : `${uploads === "lives" ? "UULV" : "UULF"}${channel.id.slice(2)}`;
      const base = channel.name ?? `YouTube ${channel.id}`;
      name = UPLOAD_LABEL[uploads] ? `${base} (${UPLOAD_LABEL[uploads]})` : base;
      config = uploads === "lives" ? {} : { minDurationSeconds: 600 };
      interval = uploads === "lives" ? 300 : 900;
    } else if (kind === "x_list") {
      const id = xListId(value);
      if (!id) return { ok: false, error: "Enter an X list address, like x.com/i/lists/123" };
      ref = id;
      // X bills per post read, not per check, so checking often costs about the same and calls land sooner.
      interval = 300;
      name = opts.name?.trim().slice(0, 60) || `X list ${id}`;
      config = { expandQuotes: true };
    } else {
      const url = publicUrl(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (!url) return { ok: false, error: "Enter a full feed address" };
      ref = url.href;
      const existing = await db.query<{ name: string }>(`select name from feeds where kind = 'rss' and external_ref = $1`, [ref]);
      if (existing.rows[0]) return { ok: false, error: `${existing.rows[0].name} is already added` };
      name = (await readFeedTitle(url)) ?? url.hostname.replace(/^www\./, "");
    }
    const inserted = await db.query<{ id: string }>(
      `insert into feeds (kind, name, external_ref, config, poll_interval_seconds) values ($1, $2, $3, $4::jsonb, $5)
       on conflict (kind, external_ref) do nothing returning id`,
      [kind, name.slice(0, 120), ref, JSON.stringify(config), interval],
    );
    if (inserted.rows.length === 0) {
      const existing = await db.query<{ name: string }>(`select name from feeds where kind = $1 and external_ref = $2`, [kind, ref]);
      return { ok: false, error: `${existing.rows[0]?.name ?? "That feed"} is already added` };
    }
    return { ok: true, name };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not add that" };
  }
}

/** Renames a feed: what the Sources page and the feed's filters call it. */
export async function renameFeed(id: string, name: string): Promise<boolean> {
  const value = name.trim().slice(0, 60);
  if (!isUuid(id) || !value) return false;
  const res = await (await getDb()).query<{ id: string }>(`update feeds set name = $2, updated_at = now() where id = $1 returning id`, [id, value]);
  return res.rows.length > 0;
}

/** Removes a feed that has not been read yet. Feeds with items are disabled instead, never deleted. */
export async function removeEmptyFeed(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(
    `delete from feeds f where f.id = $1 and f.last_polled_at is null and not exists (select 1 from items i where i.feed_id = f.id) returning f.id`,
    [id],
  );
  return res.rows.length > 0;
}

// ── Limits ───────────────────────────────────────────────────────────────────

/** Sets a provider's daily and monthly limits. Both must be plain non-negative numbers. */
export async function setBudgetLimits(provider: string, daily: number, monthly: number): Promise<boolean> {
  const fine = (n: number) => Number.isFinite(n) && n >= 0 && n < 1e9;
  if (!/^[a-z_]{1,32}$/.test(provider) || !fine(daily) || !fine(monthly)) return false;
  const res = await (await getDb()).query<{ provider: string }>(
    `update budgets set daily_limit = $2, monthly_limit = $3, updated_at = now() where provider = $1 returning provider`,
    [provider, Math.round(daily * 10_000) / 10_000, Math.round(monthly * 10_000) / 10_000],
  );
  return res.rows.length > 0;
}

// ── A show's cast ────────────────────────────────────────────────────────────

/**
 * Who is on a show, as the reader of its episodes uses it to name speakers (the worker's
 * extract/speakers.ts reads the same shape from sources.meta.cast).
 * - show: the person whose show it is; their calls are the show's own.
 * - host: a host or co-host, scored on their own record.
 * - guest: a recurring guest, scored on their own record.
 */
export type CastRole = "show" | "host" | "guest";

export interface CastMember {
  name: string;
  role: CastRole;
  aliases: string[];
  handle: string | null;
}

export interface ShowCast {
  cast: CastMember[];
  /** "draft" until someone saves it; null while it has not been drafted. */
  status: "draft" | "confirmed" | null;
  draftedAt: string | null;
  /** Asked for again: the worker drafts it on its next pass. */
  redraft: boolean;
  /** Where the draft found each name. */
  evidence: Record<string, string>;
}

const CAST_ROLES: CastRole[] = ["show", "host", "guest"];

/** A cast as typed in the editor: trimmed, one entry per name, at most one "show". */
export function cleanCast(input: unknown): CastMember[] | null {
  if (!Array.isArray(input) || input.length > 30) return null;
  const seen = new Set<string>();
  let shown = false;
  const out: CastMember[] = [];
  for (const m of input) {
    if (!m || typeof m !== "object") return null;
    const r = m as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim().slice(0, 60) : "";
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    let role: CastRole = CAST_ROLES.includes(r.role as CastRole) ? (r.role as CastRole) : "host";
    if (role === "show" && shown) role = "host";
    if (role === "show") shown = true;
    const aliases = Array.isArray(r.aliases)
      ? [...new Set(r.aliases.filter((a): a is string => typeof a === "string").map((a) => a.trim().slice(0, 60)).filter((a) => a && a.toLowerCase() !== name.toLowerCase()))].slice(0, 12)
      : [];
    const handle = typeof r.handle === "string" ? r.handle.trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//, "").slice(0, 15) : "";
    out.push({ name, role, aliases, handle: /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : null });
  }
  return out;
}

export async function showCast(id: string): Promise<ShowCast | null> {
  if (!isUuid(id)) return null;
  const { rows } = await (await getDb()).query<{ meta: Record<string, unknown> }>(`select meta from sources where id = $1 and kind = 'show'`, [id]);
  const meta = rows[0]?.meta;
  if (!meta) return null;
  return {
    cast: cleanCast(meta.cast) ?? [],
    status: meta.castStatus === "draft" || meta.castStatus === "confirmed" ? meta.castStatus : null,
    draftedAt: typeof meta.castDraftedAt === "string" ? meta.castDraftedAt : null,
    redraft: meta.castRedraft === true,
    evidence: meta.castEvidence && typeof meta.castEvidence === "object" ? (meta.castEvidence as Record<string, string>) : {},
  };
}

/** Save the cast as checked: from here on the reader of the show's episodes uses it as written. */
export async function saveCast(id: string, cast: CastMember[]): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(
    `update sources set meta = (meta - 'castRedraft') || $2::jsonb, updated_at = now() where id = $1 and kind = 'show' returning id`,
    [id, JSON.stringify({ cast, castStatus: "confirmed" })],
  );
  return res.rows.length > 0;
}

/** Ask the worker for a new draft on its next pass. The cast in place is used until it arrives. */
export async function askForCastDraft(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const res = await (await getDb()).query<{ id: string }>(
    `update sources set meta = meta || '{"castRedraft": true}'::jsonb, updated_at = now() where id = $1 and kind = 'show' returning id`,
    [id],
  );
  return res.rows.length > 0;
}

/** The shows a person was heard on, most heard first. */
export async function heardOn(id: string): Promise<{ id: string; name: string }[]> {
  if (!isUuid(id)) return [];
  return query<{ id: string; name: string }>(
    `select sh.id, sh.name from signals s join sources sh on sh.id = s.source_id
      where s.speaker_source_id = $1 and s.status = 'active'
      group by sh.id, sh.name order by count(*) desc, sh.name`,
    [id],
  );
}

/** What a source's page says about them beyond the numbers: their own words, and where to find them. */
export interface SourceAbout {
  bio: string | null;
  /** Their X handle: their own, or the account a show guest is linked to. */
  handle: string | null;
  /** Their channel, site or wallet. */
  link: { href: string; label: string } | null;
}

export async function sourceAbout(id: string): Promise<SourceAbout | null> {
  if (!isUuid(id)) return null;
  const rows = await query<{ kind: string; bio: string | null; url: string | null; handle: string | null; external_id: string; linked: string | null }>(
    `select s.kind, s.bio, s.url, s.handle, s.external_id,
            (select x.handle from sources x where x.id::text = s.meta->>'sameAsSourceId' and x.kind = 'x_account') as linked
       from sources s where s.id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  const link =
    r.kind === "trader"
      ? { href: `https://app.hyperliquid.xyz/explorer/address/${r.external_id}`, label: "Wallet on Hyperliquid" }
      : r.kind === "show" && r.url
        ? { href: r.url, label: /youtube\.com/.test(r.url) ? "YouTube channel" : "Website" }
        : r.kind === "publication" && r.url && /^https?:\/\//.test(r.url)
          ? { href: r.url, label: "Website" }
          : null;
  // An X account's bio is X's content and has to match X at all times; the stored copy can fall
  // behind, so the page links to the profile instead of repeating it.
  const bio = r.kind === "x_account" ? null : r.bio?.trim() || null;
  return { bio, handle: r.handle ?? r.linked ?? null, link };
}
