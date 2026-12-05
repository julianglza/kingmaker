import "server-only";
import { getDb, query } from "./db";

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
 * Every source with its activity. A call made by a guest counts for the guest, not the show.
 * Performance columns are computed only for sources that are not X accounts: those are never
 * scored, so the numbers are not even read for them.
 */
async function sourceRows(id?: string): Promise<RawSource[]> {
  return query<RawSource>(
    `with attributed as (
       select coalesce(s.speaker_source_id, s.source_id) as who, s.type, s.outcome, s.return_pct, s.called_at
         from signals s where s.status = 'active'
     )
     select src.id, src.kind, src.name, src.handle, src.avatar_url, src.muted,
            count(t.who)::int as signals,
            count(*) filter (where t.type = 'call')::int as calls,
            count(*) filter (where t.outcome in ('open', 'waiting'))::int as open,
            max(t.called_at) as last_at,
            case when src.kind = 'x_account' then null else count(*) filter (where t.outcome in ('hit', 'miss'))::int end as resolved,
            case when src.kind = 'x_account' then null else count(*) filter (where t.outcome = 'hit')::int end as hits,
            case when src.kind = 'x_account' then null else avg(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as avg_return,
            case when src.kind = 'x_account' then null else max(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as best,
            case when src.kind = 'x_account' then null else min(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 end as worst
       from sources src left join attributed t on t.who = src.id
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
       select coalesce(s.speaker_source_id, s.source_id) as who, s.id, s.outcome, s.return_pct::float8 as return_pct, a.symbol,
              coalesce(s.resolved_at, s.called_at) as at,
              row_number() over (partition by coalesce(s.speaker_source_id, s.source_id) order by coalesce(s.resolved_at, s.called_at) desc, s.id) as n
         from signals s
         join sources src on src.id = coalesce(s.speaker_source_id, s.source_id)
         left join assets a on a.id = s.asset_id
        where s.status = 'active' and s.outcome in ('hit', 'miss') and src.kind <> 'x_account'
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

/** Adds a show (YouTube channel) or a newsletter (RSS or Atom feed). The worker reads it on its next run. */
export async function addFeed(kind: string, input: string): Promise<AddFeedResult> {
  const value = input.trim();
  if (kind !== "youtube" && kind !== "rss") return { ok: false, error: "Choose a show or a newsletter" };
  if (!value) return { ok: false, error: kind === "youtube" ? "Enter a channel" : "Enter a feed address" };
  if (value.length > 400) return { ok: false, error: "That is too long" };
  const db = await getDb();
  try {
    let ref: string;
    let name: string;
    let config: Record<string, unknown> = {};
    if (kind === "youtube") {
      const channel = await resolveYoutubeChannel(value);
      ref = channel.id;
      name = channel.name ?? `YouTube ${channel.id}`;
      config = { minDurationSeconds: 600 };
    } else {
      const url = publicUrl(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (!url) return { ok: false, error: "Enter a full feed address" };
      ref = url.href;
      const existing = await db.query<{ name: string }>(`select name from feeds where kind = 'rss' and external_ref = $1`, [ref]);
      if (existing.rows[0]) return { ok: false, error: `${existing.rows[0].name} is already added` };
      name = (await readFeedTitle(url)) ?? url.hostname.replace(/^www\./, "");
    }
    const inserted = await db.query<{ id: string }>(
      `insert into feeds (kind, name, external_ref, config) values ($1, $2, $3, $4::jsonb)
       on conflict (kind, external_ref) do nothing returning id`,
      [kind, name.slice(0, 120), ref, JSON.stringify(config)],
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
