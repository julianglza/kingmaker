import "server-only";
import { query } from "./db";
import type { XEntities } from "./types";
import { hiddenSources, shown } from "./visibility";

export interface SignalRow {
  id: string;
  type: "call" | "take";
  origin: "extracted" | "trade";
  direction: "long" | "short" | "neutral" | null;
  thesis: string;
  headline: string | null;
  quote: string | null;
  leverage: number | null;
  timeframe_label: string | null;
  horizon_seconds: number | null;
  called_at: string;
  entry_price: number | null;
  entry_granularity: string | null;
  entry_type: "market" | "conditional";
  stated_entry: number | null;
  stated_target: number | null;
  stated_stop: number | null;
  outcome: "unscored" | "waiting" | "open" | "hit" | "miss";
  return_pct: number | null;
  size_usd: number | null;
  exit_price: number | null;
  realized_pnl_usd: number | null;
  resolved_at: string | null;
  conviction: number | null;
  importance: number | null;
  asset_text: string | null;
  pair_with: string | null;
  timestamp_seconds: number | null;
  preexisting: boolean | null;
  time_estimated: boolean | null;
  unscored_reason: string | null;
  decided_by: string | null;
  asset_id: string | null;
  symbol: string | null;
  asset_name: string | null;
  image_url: string | null;
  coingecko_id: string | null;
  asset_class: string | null;
  source_id: string;
  source_kind: "x_account" | "publication" | "show" | "trader" | "person";
  source_name: string;
  handle: string | null;
  avatar_url: string | null;
  speaker_id: string | null;
  speaker_name: string | null;
  speaker_avatar: string | null;
  /** On a show: "host" when the speaker is in the show's cast as a host, "guest" otherwise. */
  speaker_role: "host" | "guest" | null;
  /** On a show: true when one person is the show (its cast has a "show" voice and no co-hosts). */
  show_solo: boolean | null;
  item_id: string;
  item_url: string | null;
  item_title: string | null;
  /** The post's text for an X post; null for everything else. */
  item_text: string | null;
  item_published_at: string | null;
  item_entities: XEntities | null;
  item_long_text: string | null;
  item_media: { type?: string; url?: string; alt?: string | null }[] | null;
  item_quoted: { id?: string; text?: string; entities?: XEntities; note_tweet?: { text?: string; entities?: XEntities } } | null;
  item_analysis: string | null;
  source_external_id: string | null;
  platform: string;
}

const SIGNAL_SELECT = `
  select s.id, s.type, s.origin, s.direction, s.thesis, s.headline, s.quote, s.leverage::float8 as leverage, s.timeframe_label,
         s.horizon_seconds, s.called_at, s.entry_price::float8 as entry_price, s.entry_granularity, s.entry_type,
         s.stated_entry::float8 as stated_entry, s.stated_target::float8 as stated_target,
         s.stated_stop::float8 as stated_stop, s.outcome, s.return_pct::float8 as return_pct,
         s.size_usd::float8 as size_usd, s.exit_price::float8 as exit_price,
         s.realized_pnl_usd::float8 as realized_pnl_usd, s.resolved_at, s.conviction, s.importance, s.asset_text,
         (s.asset_hint->>'timestampSeconds')::float8 as timestamp_seconds,
         (s.asset_hint->>'preexisting')::boolean as preexisting,
         (s.asset_hint->>'timeEstimated')::boolean as time_estimated,
         s.asset_hint->>'pairWith' as pair_with,
         s.asset_hint->>'unscoredReason' as unscored_reason, s.asset_hint->>'decidedBy' as decided_by,
         a.id as asset_id, a.symbol, a.name as asset_name, a.image_url, a.coingecko_id, a.asset_class,
         src.id as source_id, src.kind as source_kind, src.name as source_name, src.handle, src.avatar_url,
         src.external_id as source_external_id,
         p.id as speaker_id, p.name as speaker_name, p.avatar_url as speaker_avatar,
         case when p.id is null then null
              when exists (select 1 from jsonb_array_elements(case when jsonb_typeof(src.meta->'cast') = 'array' then src.meta->'cast' else '[]'::jsonb end) c
                            where c->>'role' in ('host', 'show') and lower(regexp_replace(c->>'name', '[^a-zA-Z0-9]', '', 'g')) = p.external_id)
              then 'host' else 'guest' end as speaker_role,
         case when src.kind = 'show' then
           exists (select 1 from jsonb_array_elements(case when jsonb_typeof(src.meta->'cast') = 'array' then src.meta->'cast' else '[]'::jsonb end) c where c->>'role' = 'show')
           and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(src.meta->'cast') = 'array' then src.meta->'cast' else '[]'::jsonb end) c where c->>'role' = 'host')
         end as show_solo,
         i.id as item_id, i.url as item_url, i.title as item_title, i.platform, i.published_at as item_published_at,
         -- Only a post's own words are shown. An episode's text is its whole transcript: tens of
         -- kilobytes that no page shows, and it would travel with every one of the episode's rows.
         case when i.platform = 'x' then i.text end as item_text,
         -- An X post's link entities, and its full text when it is a long post, for showing it as X requires.
         case when i.platform = 'x' then coalesce(i.raw->'note_tweet'->'entities', i.raw->'entities') end as item_entities,
         case when i.platform = 'x' then i.raw->'note_tweet'->>'text' end as item_long_text,
         case when i.platform = 'x' then i.raw->'media' end as item_media,
         case when i.platform = 'x' then i.raw->'quoted' end as item_quoted,
         i.analysis as item_analysis
    from signals s
    join sources src on src.id = s.source_id
    join items i on i.id = s.item_id
    left join sources p on p.id = s.speaker_source_id
    left join assets a on a.id = s.asset_id`;

export type FeedFilter = "all" | "calls" | "takes" | "trades" | "x" | "shows";

export async function feed(opts: { filter?: FeedFilter; asset?: string; source?: string; limit?: number; ids?: string[] }): Promise<SignalRow[]> {
  if (opts.ids) {
    // Specific signals, whatever their type: used where something refers to calls by id.
    const ids = opts.ids.filter((id) => /^[0-9a-f-]{36}$/.test(id)).slice(0, 150);
    if (ids.length === 0) return [];
    return query<SignalRow>(`${SIGNAL_SELECT} where s.id = any($1::uuid[])`, [ids]);
  }
  // Muting hides a source, or a guest speaking on a show, from every feed except its own page; so
  // does the viewer hiding it, or the whole group it comes from, for themselves.
  const where = ["s.status = 'active'"];
  const params: unknown[] = [];
  if (!opts.source) {
    params.push(await hiddenSources());
    where.push(shown(params.length));
  }
  const filter = opts.filter ?? "all";
  if (filter === "calls") where.push("s.type = 'call'");
  if (filter === "takes") where.push("s.type = 'take'");
  if (filter === "trades") where.push("s.origin = 'trade'");
  if (filter === "x") where.push("src.kind = 'x_account'");
  if (filter === "shows") where.push("src.kind = 'show'");
  // The default view keeps the feed readable: every call and trade, and only the takes worth a look.
  if (filter === "all") where.push("(s.type = 'call' or s.importance >= 3)");
  if (opts.asset) {
    params.push(opts.asset);
    where.push(`a.id = $${params.length}`);
  }
  if (opts.source) {
    params.push(opts.source);
    where.push(`(src.id = $${params.length} or p.id = $${params.length})`);
  }
  params.push(opts.limit ?? 80);
  return query<SignalRow>(
    `${SIGNAL_SELECT} where ${where.join(" and ")} order by s.called_at desc, s.created_at desc limit $${params.length}`,
    params,
  );
}

export async function signal(id: string): Promise<SignalRow | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return (await query<SignalRow>(`${SIGNAL_SELECT} where s.id = $1`, [id]))[0] ?? null;
}

export interface Mark {
  horizon: string;
  price: number;
  return_pct: number;
  marked_at: string;
}

export async function marks(signalId: string): Promise<Mark[]> {
  return query<Mark>(
    `select horizon, price::float8 as price, return_pct::float8 as return_pct, marked_at
       from signal_marks where signal_id = $1 order by marked_at`,
    [signalId],
  );
}

export interface TrackedAsset {
  id: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  asset_class: string;
  image_url: string | null;
  signals: number;
  longs: number;
  shorts: number;
  last_at: string;
}

/** Assets our sources have talked about, most discussed first. */
export async function trackedAssets(days = 30, limit = 60): Promise<TrackedAsset[]> {
  return query<TrackedAsset>(
    `select a.id, a.symbol, a.name, a.coingecko_id, a.asset_class, a.image_url,
            count(*)::int as signals,
            count(*) filter (where s.direction = 'long')::int as longs,
            count(*) filter (where s.direction = 'short')::int as shorts,
            max(s.called_at) as last_at
       from signals s join assets a on a.id = s.asset_id
      where s.status = 'active' and s.called_at > now() - $1 * interval '1 day'
      group by a.id order by count(*) desc, max(s.called_at) desc limit $2`,
    [days, limit],
  );
}

export interface SourceStat {
  id: string;
  kind: string;
  name: string;
  handle: string | null;
  avatar_url: string | null;
  signals: number;
  calls: number;
  resolved: number;
  hits: number;
  open: number;
  avg_return: number | null;
  best: number | null;
  worst: number | null;
  pnl_usd: number | null;
}

/**
 * Track record per source. A call made by a guest counts for the guest, not the show. X accounts
 * are listed with activity only: they are not scored.
 */
export async function sourceStats(): Promise<SourceStat[]> {
  return query<SourceStat>(
    `with attributed as (
       select coalesce(s.speaker_source_id, s.source_id) as who, s.*
         from signals s where s.status = 'active'
     )
     select src.id, src.kind, src.name, src.handle, src.avatar_url,
            count(*)::int as signals,
            count(*) filter (where t.type = 'call')::int as calls,
            count(*) filter (where t.outcome in ('hit', 'miss'))::int as resolved,
            count(*) filter (where t.outcome = 'hit')::int as hits,
            count(*) filter (where t.outcome in ('open', 'waiting'))::int as open,
            avg(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 as avg_return,
            max(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 as best,
            min(t.return_pct) filter (where t.outcome in ('hit', 'miss'))::float8 as worst,
            sum(t.realized_pnl_usd)::float8 as pnl_usd
       from attributed t join sources src on src.id = t.who
      group by src.id
      order by count(*) filter (where t.type = 'call') desc, count(*) desc`,
  );
}

export interface Budget {
  provider: string;
  unit: string;
  daily_limit: number;
  monthly_limit: number;
  today: number;
  cycle: number;
}

export async function budgets(): Promise<Budget[]> {
  return query<Budget>(
    `select b.provider, b.unit, b.daily_limit::float8 as daily_limit, b.monthly_limit::float8 as monthly_limit,
            coalesce(sum(l.cost) filter (where l.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0)::float8 as today,
            coalesce(sum(l.cost), 0)::float8 as cycle
       from budgets b
       left join usage_ledger l on l.provider = b.provider and l.status <> 'released'
        and l.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
      group by b.provider order by b.provider`,
  );
}

export async function overview(): Promise<{ signals: number; calls: number; open: number; resolved: number; hits: number; sources: number; items: number }> {
  const rows = await query<{ signals: number; calls: number; open: number; resolved: number; hits: number; sources: number; items: number }>(
    `select (select count(*)::int from signals where status = 'active') as signals,
            (select count(*)::int from signals where status = 'active' and type = 'call') as calls,
            (select count(*)::int from signals where outcome in ('open', 'waiting')) as open,
            (select count(*)::int from signals where outcome in ('hit', 'miss')) as resolved,
            (select count(*)::int from signals where outcome = 'hit') as hits,
            (select count(*)::int from sources) as sources,
            (select count(*)::int from items) as items`,
  );
  return rows[0]!;
}

export interface FeedHealth {
  name: string;
  kind: string;
  last_success_at: string | null;
  last_error: string | null;
  items: number;
}

export async function feedHealth(): Promise<FeedHealth[]> {
  return query<FeedHealth>(
    `select f.name, f.kind, f.last_success_at, f.last_error,
            (select count(*)::int from items i where i.feed_id = f.id) as items
       from feeds f where f.enabled order by f.created_at`,
  );
}

export interface AssetRow {
  id: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  asset_class: string;
  image_url: string | null;
  network: string | null;
  contract_address: string | null;
}

export async function asset(id: string): Promise<AssetRow | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return (
    await query<AssetRow>(
      "select id, symbol, name, coingecko_id, asset_class, image_url, network, contract_address from assets where id = $1",
      [id],
    )
  )[0] ?? null;
}

export interface MarketSnapshot {
  at: string;
  marketCap: number | null;
  marketCapChange24h: number | null;
  btcDominance: number | null;
  fearGreed: { value: number; label: string } | null;
  coins: { id: string; symbol: string; price: number | null; change24h: number | null; change7d: number | null }[];
}

export interface BriefStats {
  calls: number;
  takes: number;
  longs: number;
  shorts: number;
  resolved: number;
  hits: number;
  avgReturn: number | null;
  traderLongUsd: number;
  traderShortUsd: number;
  sources: number;
  assets: { symbol: string; longs: number; shorts: number }[];
  /** v3 and later. */
  opened?: number;
  closed?: number;
  market?: MarketSnapshot | null;
  /** v4: what tracked wallets did with real money in the period. */
  moves?: BriefMove[];
}

export interface BriefMove {
  id: string;
  who: string;
  asset: string | null;
  direction: string | null;
  change: string;
  size_usd: number | null;
}

/** v4: the day's stories. Older briefs are turned into these from their disagreements and themes. */
export interface BriefStory {
  title: string;
  kind: "split" | "consensus" | "theme";
  asset: string | null;
  note: string;
  /** v4 and later: one sentence for the story's card. */
  card?: string;
  long_ids: string[];
  short_ids: string[];
  key_ids: string[];
}

export interface BriefNews {
  title: string;
  url: string;
  source: string;
  postedAt: string;
  why: string;
}

/** A watch item: a plain string before v3, a thing and when it is due from v3. */
export type BriefWatch = string | { text: string; when: string | null };

/** The structured brief the worker writes. Older briefs have only `content`; fields marked v3 are newer. */
export interface BriefData {
  version?: string;
  /** The window the brief covers, in hours before generatedAt. */
  hours?: number;
  headline: string;
  summary: string;
  stats: BriefStats;
  /** v3: three lines that replace the summary paragraph. */
  bullets?: string[];
  since_yesterday?: string | null;
  market?: string;
  calls: { id: string; why: string }[];
  /** v4 and later. */
  stories?: BriefStory[];
  /** Before v4. */
  disagreements?: { asset: string; note: string; long_ids: string[]; short_ids: string[] }[];
  positioning: { note: string; ids: string[] };
  /** Before v4. */
  themes?: { title: string; text: string; ids: string[] }[];
  news?: BriefNews[];
  scorecard: string | null;
  watch: BriefWatch[];
  generatedAt: string;
}

export interface Brief {
  brief_date: string;
  title: string | null;
  content: string;
  data: BriefData | null;
  created_at: string;
}

/** The shared daily briefs, newest first. Per-person parts (holdings) live in brief_holdings. */
export async function latestBriefs(limit = 7): Promise<Brief[]> {
  return query<Brief>(
    "select brief_date::text as brief_date, title, content, data, created_at from briefs where user_id is null order by brief_date desc limit $1",
    [limit],
  );
}

export interface AlertRow {
  id: string;
  kind: string;
  rule: Record<string, unknown>;
  enabled: boolean;
  symbol: string | null;
  source_name: string | null;
  last_triggered_at: string | null;
}

export async function alerts(owner: string | null): Promise<AlertRow[]> {
  return query<AlertRow>(
    `select al.id, al.kind, al.rule, al.enabled, a.symbol, s.name as source_name, al.last_triggered_at
       from alerts al left join assets a on a.id = al.asset_id left join sources s on s.id = al.source_id
      where al.user_id is not distinct from $1
      order by al.created_at desc`,
    [owner],
  );
}

export interface AlertEvent {
  id: string;
  kind: string;
  payload: { title?: string; detail?: string; signalId?: string };
  triggered_at: string;
}

export async function alertEvents(owner: string | null, limit = 40): Promise<AlertEvent[]> {
  return query<AlertEvent>(
    `select e.id, al.kind, e.payload, e.triggered_at
       from alert_events e join alerts al on al.id = e.alert_id
      where al.user_id is not distinct from $1
      order by e.triggered_at desc limit $2`,
    [owner, limit],
  );
}
