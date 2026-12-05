import "server-only";
import { cacheLife } from "next/cache";
import { cg } from "./cg";
import { sourceStats } from "./screener";
import type { SectorBoard, SectorRow } from "./sector-types";

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

/**
 * The sectors, as CoinGecko classifies them. Membership is CoinGecko's, not ours; the list only
 * picks which of its categories to show. The first eight are plotted and keep their colour slot
 * in this order; the rest appear in the table.
 */
const SECTORS: { id: string; name: string }[] = [
  { id: "layer-1", name: "Layer 1" },
  { id: "decentralized-finance-defi", name: "DeFi" },
  { id: "meme-token", name: "Memes" },
  { id: "artificial-intelligence", name: "AI" },
  { id: "real-world-assets-rwa", name: "Real-world assets" },
  { id: "decentralized-perpetuals", name: "Perps" },
  { id: "privacy-coins", name: "Privacy" },
  { id: "exchange-based-tokens", name: "Exchange tokens" },
  { id: "layer-2", name: "Layer 2" },
  { id: "decentralized-exchange", name: "DEX" },
  { id: "lending-borrowing", name: "Lending" },
  { id: "depin", name: "DePIN" },
];

interface Member {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  current_price?: number | null;
  market_cap?: number | null;
  total_volume?: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  price_change_percentage_30d_in_currency?: number | null;
  sparkline_in_7d?: { price?: number[] };
}

/** The 25 largest coins of one category, with a week of hourly prices. */
async function members(category: string): Promise<Member[]> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 });
  const data = await cg<Member[]>("sector_members", "/coins/markets", {
    vs_currency: "usd",
    category,
    order: "market_cap_desc",
    per_page: "25",
    sparkline: "true",
    price_change_percentage: "24h,7d,30d",
  });
  return Array.isArray(data) ? data.filter((m) => (m.market_cap ?? 0) > 0) : [];
}

/** CoinGecko's own totals per category: market cap, its 24h change, volume. */
async function categoryTotals(): Promise<Map<string, { marketCap: number | null; change24h: number | null; volume: number | null }>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 3600 });
  const data = await cg<{ id: string; market_cap: number | null; market_cap_change_24h: number | null; volume_24h: number | null }[]>("categories", "/coins/categories", { order: "market_cap_desc" });
  return new Map((Array.isArray(data) ? data : []).map((c) => [c.id, { marketCap: n(c.market_cap), change24h: n(c.market_cap_change_24h), volume: n(c.volume_24h) }]));
}

/** Market-cap-weighted average of a field over the members that have it. */
function weighted(list: Member[], pick: (m: Member) => number | null | undefined): number | null {
  let sum = 0;
  let weight = 0;
  for (const m of list) {
    const v = pick(m);
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    sum += v * m.market_cap!;
    weight += m.market_cap!;
  }
  return weight > 0 ? (sum / weight) * 1 : null;
}

/**
 * A week of the sector as one market-cap-weighted index, in percent from the start of the week.
 * Each member is weighted by its market cap today and followed back through its hourly prices.
 */
function weekIndex(list: Member[], points = 84): number[] {
  const usable = list.filter((m) => (m.sparkline_in_7d?.price?.length ?? 0) > 24);
  if (usable.length === 0) return [];
  const len = Math.min(...usable.map((m) => m.sparkline_in_7d!.price!.length));
  const total = usable.reduce((s, m) => s + m.market_cap!, 0);
  const index = Array.from({ length: len }, (_, k) => {
    let v = 0;
    for (const m of usable) {
      const p = m.sparkline_in_7d!.price!;
      const now = p[p.length - 1]!;
      const then = p[p.length - len + k]!;
      if (now > 0) v += (m.market_cap! / total) * (then / now);
    }
    return v;
  });
  const start = index[0]!;
  const step = (len - 1) / (points - 1);
  return Array.from({ length: points }, (_, i) => (index[Math.round(i * step)]! / start - 1) * 100);
}

/** Every shown sector: totals, weighted returns, the week's index, members and the sources' lean. */
export async function sectorBoard(): Promise<SectorBoard> {
  const [totals, lists, stats] = await Promise.all([categoryTotals(), Promise.all(SECTORS.map((s) => members(s.id))), sourceStats()]);
  const statByCg = new Map(stats.filter((s) => s.coingecko_id).map((s) => [s.coingecko_id!, s]));
  const rows: SectorRow[] = SECTORS.map((s, i) => {
    const list = lists[i]!;
    const t = totals.get(s.id);
    let longs = 0;
    let shorts = 0;
    const coins = list.map((m) => {
      const stat = statByCg.get(m.id);
      longs += stat?.longs ?? 0;
      shorts += stat?.shorts ?? 0;
      return {
        assetId: stat?.asset_id ?? null,
        cgId: m.id,
        symbol: m.symbol.toUpperCase(),
        name: m.name,
        image: m.image ?? null,
        price: n(m.current_price),
        marketCap: n(m.market_cap),
        change24h: n(m.price_change_percentage_24h_in_currency),
        change7d: n(m.price_change_percentage_7d_in_currency),
        change30d: n(m.price_change_percentage_30d_in_currency),
        longs: stat?.longs ?? 0,
        shorts: stat?.shorts ?? 0,
      };
    });
    return {
      id: s.id,
      name: s.name,
      slot: i < 8 ? i : null,
      marketCap: t?.marketCap ?? list.reduce((a, m) => a + (m.market_cap ?? 0), 0),
      volume: t?.volume ?? null,
      change24h: weighted(list, (m) => m.price_change_percentage_24h_in_currency),
      change7d: weighted(list, (m) => m.price_change_percentage_7d_in_currency),
      change30d: weighted(list, (m) => m.price_change_percentage_30d_in_currency),
      week: weekIndex(list),
      icons: coins.slice(0, 3).map((c) => c.image ?? ""),
      longs,
      shorts,
      coins,
    };
  });
  const now = Date.now();
  // The index covers the last seven days, one point every two hours.
  const times = rows[0]?.week.length ? rows[0].week.map((_, i, all) => now - (all.length - 1 - i) * ((7 * 86_400_000) / (all.length - 1))) : [];
  return { times, sectors: rows };
}
