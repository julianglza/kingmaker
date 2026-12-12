import "server-only";
import { cacheLife } from "next/cache";
import { CONFLUENCE_DAYS, confluenceCounts } from "./confluence";
import { cg } from "./cg";
import { query } from "./db";
import type { ChangeRow, CoinRow, SourcesRead } from "./screener-types";

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
/** Sizes CoinGecko reports as 0 when it has no figure (market cap, FDV, volume) read as unknown. */
const size = (v: unknown): number | null => {
  const x = n(v);
  return x === null || x <= 0 ? null : x;
};

export interface CgMarket {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  current_price?: number | null;
  market_cap?: number | null;
  market_cap_rank?: number | null;
  fully_diluted_valuation?: number | null;
  total_volume?: number | null;
  circulating_supply?: number | null;
  total_supply?: number | null;
  max_supply?: number | null;
  ath_change_percentage?: number | null;
  price_change_percentage_1h_in_currency?: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  price_change_percentage_30d_in_currency?: number | null;
  price_change_percentage_1y_in_currency?: number | null;
  sparkline_in_7d?: { price?: number[] };
}

const MARKET_PARAMS = { vs_currency: "usd", sparkline: "true", price_change_percentage: "1h,24h,7d,30d,1y", per_page: "250" };

/** The largest coins by market cap, two pages: enough for a top-100 view and every curated basket. */
export async function topMarkets(): Promise<CgMarket[]> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 30, expire: 900 });
  const pages = await Promise.all([1, 2].map((page) => cg<CgMarket[]>("screener_top", "/coins/markets", { ...MARKET_PARAMS, order: "market_cap_desc", page: String(page) })));
  return pages.flatMap((p) => (Array.isArray(p) ? p : []));
}

/** Specific coins, for the long tail the sources talk about that sits outside the top 500. */
async function marketsById(ids: string[]): Promise<CgMarket[]> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 30, expire: 900 });
  if (ids.length === 0) return [];
  const data = await cg<CgMarket[]>("screener_ids", "/coins/markets", { ...MARKET_PARAMS, ids: [...new Set(ids)].sort().slice(0, 250).join(",") });
  return Array.isArray(data) ? data : [];
}

/** Evenly thin a series down to at most `max` points, always keeping the last one. */
function thin(values: number[], max: number): number[] {
  if (values.length <= max) return values;
  const step = (values.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => values[Math.round(i * step)]!);
}

export interface Stat {
  asset_id: string;
  coingecko_id: string | null;
  symbol: string;
  name: string;
  image_url: string | null;
  m7: number;
  m30: number;
  m90: number;
  longs: number;
  shorts: number;
  resolved: number;
  hits: number;
  last_at: string;
}

/** What the sources have said about each coin over the last 90 days. */
export async function sourceStats(): Promise<Stat[]> {
  return query<Stat>(
    `select a.id as asset_id, a.coingecko_id, a.symbol, a.name, a.image_url,
            count(*) filter (where s.called_at > now() - interval '7 days')::int as m7,
            count(*) filter (where s.called_at > now() - interval '30 days')::int as m30,
            count(*)::int as m90,
            count(*) filter (where s.direction = 'long' and s.called_at > now() - interval '30 days')::int as longs,
            count(*) filter (where s.direction = 'short' and s.called_at > now() - interval '30 days')::int as shorts,
            count(*) filter (where s.outcome in ('hit', 'miss'))::int as resolved,
            count(*) filter (where s.outcome = 'hit')::int as hits,
            max(s.called_at) as last_at
       from signals s join assets a on a.id = s.asset_id
      where s.status = 'active' and s.called_at > now() - interval '90 days'
      group by a.id`,
  );
}

/** Open calls with an entry, so their return can be read at the live price. */
async function openCalls(): Promise<{ asset_id: string; direction: "long" | "short"; entry: number }[]> {
  return query(
    `select asset_id, direction, entry_price::float8 as entry from signals
      where status = 'active' and outcome = 'open' and type = 'call' and direction in ('long', 'short')
        and entry_price is not null and asset_id is not null`,
  );
}

/** The source with the most calls and takes on each coin over 90 days. */
async function topCallers(): Promise<Map<string, { id: string; name: string; avatar: string | null; count: number }>> {
  const rows = await query<{ asset_id: string; id: string; name: string; avatar_url: string | null; c: number }>(
    `select distinct on (s.asset_id) s.asset_id, src.id, src.name, src.avatar_url, count(*)::int as c
       from signals s join sources src on src.id = coalesce(s.speaker_source_id, s.source_id)
      where s.status = 'active' and s.asset_id is not null and s.called_at > now() - interval '90 days'
      group by s.asset_id, src.id, src.name, src.avatar_url
      order by s.asset_id, c desc, max(s.called_at) desc`,
  );
  return new Map(rows.map((r) => [r.asset_id, { id: r.id, name: r.name, avatar: r.avatar_url, count: r.c }]));
}

type People = Map<string, { longs: number; shorts: number }>;

function toRow(m: CgMarket | undefined, stat: Stat | undefined, assetId: string | null, open: { direction: "long" | "short"; entry: number }[], caller: CoinRow["topCaller"], people: People): CoinRow {
  const price = n(m?.current_price);
  const returns = price === null ? [] : open.map((o) => (o.direction === "short" ? -1 : 1) * (price / o.entry - 1) * 100);
  const supplyCap = n(m?.max_supply) ?? n(m?.total_supply);
  return {
    assetId,
    cgId: m?.id ?? stat?.coingecko_id ?? null,
    symbol: (m?.symbol ?? stat?.symbol ?? "?").toUpperCase(),
    name: m?.name ?? stat?.name ?? "",
    image: m?.image ?? stat?.image_url ?? null,
    rank: n(m?.market_cap_rank),
    price,
    change1h: n(m?.price_change_percentage_1h_in_currency),
    change24h: n(m?.price_change_percentage_24h_in_currency),
    change7d: n(m?.price_change_percentage_7d_in_currency),
    change30d: n(m?.price_change_percentage_30d_in_currency),
    change1y: n(m?.price_change_percentage_1y_in_currency),
    marketCap: size(m?.market_cap),
    fdv: size(m?.fully_diluted_valuation),
    volume: size(m?.total_volume),
    circulatingShare: supplyCap && n(m?.circulating_supply) !== null ? (n(m?.circulating_supply)! / supplyCap) * 100 : null,
    athChange: n(m?.ath_change_percentage),
    spark: thin(m?.sparkline_in_7d?.price ?? [], 42),
    mentions7d: stat?.m7 ?? 0,
    mentions30d: stat?.m30 ?? 0,
    mentions90d: stat?.m90 ?? 0,
    longs: stat?.longs ?? 0,
    shorts: stat?.shorts ?? 0,
    peopleLong: (assetId ? people.get(assetId)?.longs : undefined) ?? 0,
    peopleShort: (assetId ? people.get(assetId)?.shorts : undefined) ?? 0,
    openCalls: open.length,
    openReturn: returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : null,
    hitRate: stat && stat.resolved > 0 ? (stat.hits / stat.resolved) * 100 : null,
    resolved: stat?.resolved ?? 0,
    topCaller: caller,
    lastAt: stat?.last_at ? new Date(stat.last_at).toISOString() : null,
  };
}

/**
 * The coin screener: CoinGecko's market data for each coin, joined to what the sources have said
 * about it. `sources` is every coin mentioned in 90 days; `top` is the 250 largest by market cap.
 */
export async function coinScreener(universe: "sources" | "top", hidden: string[] = []): Promise<CoinRow[]> {
  const [stats, open, callers, people] = await Promise.all([sourceStats(), openCalls(), topCallers(), confluenceCounts(hidden, CONFLUENCE_DAYS * 24)]);
  const openBy = new Map<string, { direction: "long" | "short"; entry: number }[]>();
  for (const o of open) openBy.set(o.asset_id, [...(openBy.get(o.asset_id) ?? []), o]);
  const statByCg = new Map(stats.filter((s) => s.coingecko_id).map((s) => [s.coingecko_id!, s]));

  if (universe === "top") {
    const top = (await topMarkets()).slice(0, 250);
    // Coins with no asset row yet get one when opened, through /coin/<CoinGecko id>.
    return top.map((m) => {
      const stat = statByCg.get(m.id);
      return toRow(m, stat, stat?.asset_id ?? null, stat ? (openBy.get(stat.asset_id) ?? []) : [], stat ? (callers.get(stat.asset_id) ?? null) : null, people);
    });
  }

  const tracked = stats.sort((a, b) => b.m30 - a.m30 || b.m90 - a.m90).slice(0, 150);
  const top = await topMarkets();
  const inTop = new Map(top.map((m) => [m.id, m]));
  const rest = await marketsById(tracked.map((s) => s.coingecko_id).filter((id): id is string => id !== null && !inTop.has(id)));
  const byCg = new Map([...inTop, ...rest.map((m) => [m.id, m] as const)]);
  return tracked.map((s) => toRow(s.coingecko_id ? byCg.get(s.coingecko_id) : undefined, s, s.asset_id, openBy.get(s.asset_id) ?? [], callers.get(s.asset_id) ?? null, people));
}

// ── What the sources think, and what changed ────────────────────────────────

/** The sources' net read over 30 days and what is new in the last 24 hours, for the Overview. */
export async function sourcesRead(): Promise<SourcesRead> {
  const [totals, recent] = await Promise.all([
    query<{ longs: number; shorts: number; calls: number; sources: number; coins: number }>(
      `select count(*) filter (where direction = 'long')::int as longs, count(*) filter (where direction = 'short')::int as shorts,
              count(*)::int as calls, count(distinct coalesce(speaker_source_id, source_id))::int as sources, count(distinct asset_id)::int as coins
         from signals where status = 'active' and asset_id is not null and called_at > now() - interval '30 days'`,
    ),
    query<{ asset_id: string; symbol: string; image_url: string | null; coingecko_id: string | null; n: number; longs: number; shorts: number; sources: number; headline: string | null; who: string; avatar: string | null; last_at: string }>(
      `select a.id as asset_id, a.symbol, a.image_url, a.coingecko_id, count(*)::int as n,
              -- People, each once per side, like the confluence above it: not how many times they posted.
              count(distinct coalesce(s.speaker_source_id, s.source_id)) filter (where s.direction = 'long')::int as longs,
              count(distinct coalesce(s.speaker_source_id, s.source_id)) filter (where s.direction = 'short')::int as shorts,
              count(distinct coalesce(s.speaker_source_id, s.source_id))::int as sources,
              (array_agg(coalesce(s.headline, s.thesis) order by s.importance desc nulls last, s.called_at desc))[1] as headline,
              (array_agg(coalesce(p.name, src.name) order by s.importance desc nulls last, s.called_at desc))[1] as who,
              (array_agg(case when p.id is null then src.avatar_url end order by s.importance desc nulls last, s.called_at desc))[1] as avatar,
              max(s.called_at) as last_at
         from signals s join assets a on a.id = s.asset_id join sources src on src.id = s.source_id left join sources p on p.id = s.speaker_source_id
        where s.status = 'active' and s.called_at > now() - interval '24 hours'
        group by a.id order by count(distinct coalesce(s.speaker_source_id, s.source_id)) desc, count(*) desc limit 8`,
    ),
  ]);
  const t = totals[0] ?? { longs: 0, shorts: 0, calls: 0, sources: 0, coins: 0 };
  const changes: ChangeRow[] = recent.map((r) => ({
    assetId: r.asset_id,
    symbol: r.symbol,
    image: r.image_url,
    count: r.n,
    longs: r.longs,
    shorts: r.shorts,
    sources: r.sources,
    headline: r.headline,
    who: r.who,
    avatar: r.avatar,
    lastAt: new Date(r.last_at).toISOString(),
  }));
  return { longs: t.longs, shorts: t.shorts, calls: t.calls, sources: t.sources, coins: t.coins, changes };
}

/** Market data for one CoinGecko coin, with BTC's for comparison, for the asset page's returns table. */
export async function coinReturns(cgId: string): Promise<{ coin: CoinRow | null; btc: CoinRow | null }> {
  const top = await topMarkets();
  const find = async (id: string) => top.find((m) => m.id === id) ?? (await marketsById([id]))[0];
  const [coin, btc] = await Promise.all([find(cgId), find("bitcoin")]);
  const none: People = new Map();
  return { coin: coin ? toRow(coin, undefined, null, [], null, none) : null, btc: btc ? toRow(btc, undefined, null, [], null, none) : null };
}

/** A CoinGecko coin's market row, so a coin without an asset yet can be given one. */
export async function cgCoin(cgId: string): Promise<{ id: string; symbol: string; name: string; thumb: string | null } | null> {
  const top = await topMarkets();
  const m = top.find((c) => c.id === cgId) ?? (await marketsById([cgId]))[0];
  return m ? { id: m.id, symbol: m.symbol, name: m.name, thumb: m.image ?? null } : null;
}
