import "server-only";
import { cacheLife } from "next/cache";
import { cg } from "./cg";
import { rwa, stablecoins, treasuries, TREASURY_COINS } from "./market";
import type { History, HistorySeries, PegRow, TreasuryView } from "./sector-types";

const DAY = 86_400_000;
const day = (t: number) => Math.floor(t / DAY);

/**
 * Line up daily series that start on different days: one row per day from the earliest to today,
 * each series carried forward over gaps and zero before it existed.
 */
function align(raw: { points: [number, number][] }[], backfill = false): { times: number[]; columns: number[][] } {
  const first = Math.min(...raw.map((r) => (r.points[0] ? day(r.points[0][0]) : Infinity)));
  const last = Math.max(...raw.map((r) => (r.points.length ? day(r.points[r.points.length - 1]![0]) : -Infinity)));
  if (!Number.isFinite(first) || !Number.isFinite(last)) return { times: [], columns: raw.map(() => []) };
  const times = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * DAY);
  const columns = raw.map((r) => {
    // CoinGecko's histories carry the odd zero or collapsed point (a missed snapshot, not a real
    // move): a value under a third of the one before it is skipped and the previous day carried on.
    const clean: [number, number][] = [];
    for (const [t, v] of r.points) {
      const prev = clean[clean.length - 1]?.[1];
      if (!Number.isFinite(v) || v <= 0 || (prev !== undefined && v < prev / 3)) continue;
      clean.push([t, v]);
    }
    const byDay = new Map(clean.map(([t, v]) => [day(t), v] as const));
    // A balance recorded partway through the window was already held before it; a market cap was not.
    let carry = backfill ? (r.points[0]?.[1] ?? 0) : 0;
    return times.map((t) => {
      const v = byDay.get(day(t));
      if (v !== undefined && Number.isFinite(v)) carry = v;
      return carry;
    });
  });
  return { times, columns };
}

const change = (values: number[], days: number) => {
  const now = values[values.length - 1];
  const then = values[values.length - 1 - days];
  return now !== undefined && then !== undefined && then > 0 ? (now / then - 1) * 100 : null;
};

function history(meta: Omit<HistorySeries, "values" | "latest" | "change30d">[], raw: { points: [number, number][] }[], total: number, backfill = false): History {
  const { times, columns } = align(raw, backfill);
  const series = meta.map((m, i) => {
    const values = columns[i] ?? [];
    return { ...m, values, latest: values[values.length - 1] ?? null, change30d: change(values, 30) };
  });
  const plotted = series.reduce((s, x) => s + (x.latest ?? 0), 0);
  const sums = times.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  return { times, series, other: Math.max(0, total - plotted), total: Math.max(total, plotted), totalChange30d: change(sums, 30) };
}

// ── Stablecoins ──────────────────────────────────────────────────────────────

/** A coin's daily market cap for a year. One credit; the history moves slowly, so it is kept for hours. */
async function coinCaps(id: string): Promise<[number, number][]> {
  "use cache";
  cacheLife("hours");
  const d = await cg<{ market_caps?: [number, number][] }>("coin_caps", `/coins/${encodeURIComponent(id)}/market_chart`, { vs_currency: "usd", days: "365", interval: "daily" });
  return d?.market_caps ?? [];
}

/** Supply of the seven largest stablecoins over a year, with every listed stablecoin's peg. */
export async function stablecoinCapital(): Promise<{ history: History; pegs: PegRow[]; volume: number; change24h: number | null }> {
  const s = await stablecoins();
  const top = [...s.coins].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0)).slice(0, 7);
  const raw = await Promise.all(top.map((c) => coinCaps(c.id)));
  return {
    history: history(
      top.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, image: c.image, href: `/coin/${c.id}` })),
      raw.map((points) => ({ points })),
      s.totalMarketCap,
    ),
    pegs: s.coins.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, image: c.image, price: c.price, pegBps: c.pegBps, marketCap: c.marketCap, volume: c.volume, spark: c.spark })),
    volume: s.totalVolume,
    change24h: s.marketCapChange24h,
  };
}

// ── Tokenized stocks and commodities ─────────────────────────────────────────

/** The tokenized market cap of one underlying (all tokens tracking it) over a year. */
async function rwaCaps(id: string): Promise<[number, number][]> {
  "use cache";
  cacheLife("hours");
  const d = await cg<{ tokenized_market_caps?: [number, number][] }>("rwa_caps", `/rwas/${encodeURIComponent(id)}/market_chart`, { days: "365" });
  return d?.tokenized_market_caps ?? [];
}

/** Tokenized stocks or commodities: the largest underlyings' market cap over a year, and the full list now. */
export async function tokenizedCapital(type: "stock" | "commodity"): Promise<{ history: History; rows: HistorySeries[] }> {
  const r = await rwa(type);
  const top = r.rows.slice(0, type === "stock" ? 7 : 4);
  const raw = await Promise.all(top.map((x) => rwaCaps(x.id)));
  const h = history(
    top.map((x) => ({ id: x.id, symbol: x.symbol, name: x.name, image: x.image, change24h: x.marketCapChange24h })),
    raw.map((points) => ({ points })),
    r.totalMarketCap,
  );
  const plotted = new Map(h.series.map((x) => [x.id, x]));
  const rows = r.rows.map((x) => plotted.get(x.id) ?? { id: x.id, symbol: x.symbol, name: x.name, image: x.image, values: [], latest: x.marketCap, change30d: null, change24h: x.marketCapChange24h });
  return { history: h, rows };
}

// ── Corporate treasuries ─────────────────────────────────────────────────────

/** CoinGecko's ids for treasury holders, to fetch each one's holdings over time. */
async function entities(): Promise<{ id: string; name: string; symbol: string | null }[]> {
  "use cache";
  cacheLife("days");
  const pages = await Promise.all([1, 2].map((page) => cg<{ id: string; name: string; symbol: string | null }[]>("entities", "/entities/list", { per_page: "250", page: String(page) })));
  return pages.flatMap((p) => (Array.isArray(p) ? p : []));
}

/** One holder's coin balance over a year, as recorded with each purchase or sale. */
async function holdings(entity: string, coinId: string): Promise<[number, number][]> {
  "use cache";
  cacheLife("hours");
  const d = await cg<{ holdings?: [number, number][] }>("treasury_chart", `/public_treasury/${encodeURIComponent(entity)}/${coinId}/holding_chart`, { days: "365" });
  return d?.holdings ?? [];
}

/** Public companies holding a coin: the list now, and the largest six holders' balances over a year. */
export async function treasuryCapital(symbol: string): Promise<TreasuryView> {
  const [t, ids] = await Promise.all([treasuries(symbol), entities()]);
  const coinId = TREASURY_COINS[t.coin]!;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const byName = new Map(ids.map((e) => [norm(e.name ?? ""), e.id]));
  const bySymbol = new Map(ids.filter((e) => e.symbol).map((e) => [e.symbol!.toUpperCase(), e.id]));
  const top = t.companies.slice(0, 6).map((c) => ({ c, entity: byName.get(norm(c.name)) ?? (c.symbol ? bySymbol.get(c.symbol.toUpperCase()) : undefined) ?? null }));
  const raw = await Promise.all(top.map(({ entity }) => (entity ? holdings(entity, coinId) : Promise.resolve([] as [number, number][]))));
  // A holder with no recorded history is shown flat at its current balance rather than dropped.
  const filled = raw.map((points, i) => (points.length > 0 ? points : [[Date.now() - 365 * DAY, top[i]!.c.holdings] as [number, number], [Date.now(), top[i]!.c.holdings] as [number, number]]));
  return {
    coin: t.coin,
    totalHoldings: t.totalHoldings,
    totalValue: t.totalValue,
    supplyShare: t.supplyShare,
    companies: t.companies.map((c) => ({ name: c.name, symbol: c.symbol, country: c.country, holdings: c.holdings, value: c.currentValue, entry: c.entryValue, supplyShare: c.supplyShare })),
    history: history(
      top.map(({ c }) => ({ id: c.name, symbol: c.symbol, name: c.name, image: null })),
      filled.map((points) => ({ points })),
      t.totalHoldings ?? 0,
      true,
    ),
  };
}
