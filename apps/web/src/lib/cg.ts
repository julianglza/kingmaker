import "server-only";
import { cacheLife } from "next/cache";
import { chargeQuick } from "@app/core";
import { getDb } from "./db";

const BASE = "https://pro-api.coingecko.com/api/v3";

let blockedUntil = 0;

/**
 * One CoinGecko request, counted against the same credit budget the worker uses. Null when it fails
 * for any reason: no key, over budget, an error, or no answer within eight seconds.
 */
export async function cg<T>(operation: string, path: string, params: Record<string, string> = {}): Promise<T | null> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return null;
  // Once the budget has said no, stop asking CoinGecko for a minute rather than spend uncounted credits.
  if (Date.now() < blockedUntil) return null;
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  // The credit is counted while the request is in flight rather than before it, so a page waits for
  // one round trip instead of two. Over the limit, the answer is thrown away: one credit at most.
  const [denied, res] = await Promise.all([
    getDb().then((db) => chargeQuick(db, "coingecko", operation, 1, {}, { path, from: "web" })),
    fetch(url, { headers: { "x-cg-pro-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(8000) }).catch(() => null),
  ]);
  if (denied) blockedUntil = Date.now() + 60_000;
  if (denied || !res?.ok) return null;
  // The time limit also covers reading the body, which can stall after the headers arrive.
  return (await res.json().catch(() => null)) as T | null;
}

export interface Market {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number | null;
  market_cap: number | null;
  market_cap_rank: number | null;
  total_volume: number | null;
  price_change_percentage_24h: number | null;
  price_change_percentage_7d_in_currency: number | null;
  sparkline_in_7d?: { price: number[] };
}

/**
 * Live price, 24h and 7d change and a 7-day sparkline for up to 250 coins. CoinGecko's markets list
 * (sparkline, 7d, rank, volume) only moves about once a minute, while its simple price moves every
 * 10 to 30 seconds: the list is read each minute and the price and 24h change laid over it are read
 * every ten seconds at most, so every price on screen is within one of CoinGecko's own updates.
 */
export async function markets(ids: string[]): Promise<Market[]> {
  const unique = [...new Set(ids)].sort().slice(0, 250);
  if (unique.length === 0) return [];
  const [list, spot] = await Promise.all([marketList(unique), spotPrices(unique)]);
  return list.map((m) => {
    const now = spot[m.id];
    return now?.usd ? { ...m, current_price: now.usd, price_change_percentage_24h: now.usd_24h_change ?? m.price_change_percentage_24h } : m;
  });
}

async function marketList(ids: string[]): Promise<Market[]> {
  "use cache";
  const data = await cg<Market[]>("markets", "/coins/markets", {
    vs_currency: "usd",
    ids: ids.join(","),
    sparkline: "true",
    price_change_percentage: "7d",
    per_page: "250",
  });
  cacheLife(Array.isArray(data) ? { stale: 30, revalidate: 60, expire: 600 } : FAILED);
  return Array.isArray(data) ? data : [];
}

async function spotPrices(ids: string[]): Promise<Record<string, { usd?: number; usd_24h_change?: number }>> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 10, expire: 300 });
  const data = await cg<Record<string, { usd?: number; usd_24h_change?: number }>>("prices", "/simple/price", {
    ids: ids.join(","),
    vs_currencies: "usd",
    include_24hr_change: "true",
    precision: "full",
  });
  return data ?? {};
}

export interface Candle {
  time: number;
  value: number;
}

/** Price history for a chart. Hourly for up to 90 days, daily beyond. */
export async function history(id: string, days: number): Promise<Candle[]> {
  "use cache";
  const data = await cg<{ prices?: [number, number][] }>("chart", `/coins/${id}/market_chart`, {
    vs_currency: "usd",
    days: String(days),
  });
  cacheLife(data?.prices ? seriesLife(days) : FAILED);
  return (data?.prices ?? []).map(([t, v]) => ({ time: Math.floor(t / 1000), value: v }));
}

/**
 * How long a price series stays good. It only gains a point at CoinGecko's own step (5 minutes for
 * a day, hourly to 90 days, daily beyond) and every chart ends at the live price anyway, so it is
 * kept that long: fewer credits, and a page rarely waits on a cold series.
 */
function seriesLife(days: number) {
  if (days <= 1) return { stale: 60, revalidate: 300, expire: 6 * 3600 };
  if (days <= 90) return { stale: 300, revalidate: 1800, expire: 86400 };
  return { stale: 300, revalidate: 6 * 3600, expire: 2 * 86400 };
}

/** A request that failed (or was refused by the budget) is tried again soon, not kept. */
export const FAILED = { stale: 30, revalidate: 30, expire: 60 };

/** Total crypto market cap over time, for takes about the market as a whole. Same cadence as `history`. */
export async function marketCapHistory(days: number): Promise<Candle[]> {
  "use cache";
  const data = await cg<{ market_cap_chart?: { market_cap?: [number, number][] } }>("global_chart", "/global/market_cap_chart", { days: String(days) });
  cacheLife(data?.market_cap_chart?.market_cap ? seriesLife(days) : FAILED);
  return (data?.market_cap_chart?.market_cap ?? []).map(([t, v]) => ({ time: Math.floor(t / 1000), value: v }));
}

export interface TrendingCoin {
  id: string;
  symbol: string;
  name: string;
  thumb: string;
  rank: number | null;
  price: number | null;
  change24h: number | null;
}

export async function trendingCoins(): Promise<TrendingCoin[]> {
  "use cache";
  cacheLife("hours");
  const data = await cg<{
    coins?: { item: { id: string; symbol: string; name: string; thumb: string; market_cap_rank: number | null; data?: { price?: number; price_change_percentage_24h?: { usd?: number } } } }[];
  }>("trending", "/search/trending");
  return (data?.coins ?? []).map(({ item }) => ({
    id: item.id,
    symbol: item.symbol.toUpperCase(),
    name: item.name,
    thumb: item.thumb,
    rank: item.market_cap_rank,
    price: item.data?.price ?? null,
    change24h: item.data?.price_change_percentage_24h?.usd ?? null,
  }));
}

export interface TrendingPool {
  name: string;
  address: string;
  priceUsd: number | null;
  change24h: number | null;
  volume24h: number | null;
  liquidity: number | null;
}

/** Pools trending on Solana DEXes right now, from CoinGecko's onchain data. */
export async function solanaTrendingPools(): Promise<TrendingPool[]> {
  "use cache";
  cacheLife("minutes");
  const data = await cg<{
    data?: { attributes: { name: string; address: string; base_token_price_usd?: string; price_change_percentage?: { h24?: string }; volume_usd?: { h24?: string }; reserve_in_usd?: string } }[];
  }>("solana_trending", "/onchain/networks/solana/trending_pools", { duration: "24h" });
  const num = (v: string | undefined) => (v === undefined || v === null ? null : Number(v));
  return (data?.data ?? []).slice(0, 12).map(({ attributes: a }) => ({
    name: a.name,
    address: a.address,
    priceUsd: num(a.base_token_price_usd),
    change24h: num(a.price_change_percentage?.h24),
    volume24h: num(a.volume_usd?.h24),
    liquidity: num(a.reserve_in_usd),
  }));
}

export interface WalletToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  amount: number;
  priceUsd: number | null;
}

export interface SolanaToken {
  symbol: string;
  name: string;
  priceUsd: number | null;
  /** Dollars of this token sitting in all its pools: how much money stands behind the price. */
  liquidityUsd: number | null;
  image: string | null;
  coingeckoId: string | null;
}

/** Prices, names and pool liquidity for Solana token mints, from CoinGecko's onchain data. */
export async function solanaTokens(mints: string[]): Promise<Map<string, SolanaToken>> {
  const out = new Map<string, SolanaToken>();
  const dollars = (v: string | null | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : null);
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    const data = await cg<{
      data?: { attributes: { address: string; symbol: string; name: string; price_usd?: string | null; total_reserve_in_usd?: string | null; image_url?: string | null; coingecko_coin_id?: string | null } }[];
    }>(
      "solana_tokens",
      `/onchain/networks/solana/tokens/multi/${batch.join(",")}`,
    );
    for (const { attributes: a } of data?.data ?? []) {
      const image = a.image_url && !a.image_url.includes("missing") ? a.image_url : null;
      out.set(a.address, { symbol: a.symbol, name: a.name, priceUsd: a.price_usd ? Number(a.price_usd) : null, liquidityUsd: dollars(a.total_reserve_in_usd), image, coingeckoId: a.coingecko_coin_id ?? null });
    }
  }
  return out;
}

export interface Global {
  marketCap: number | null;
  marketCapChange24h: number | null;
  volume: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  chart: number[];
}

/** Total crypto market cap, volume and dominance, with a 30-day market cap line. */
export async function globalMarket(): Promise<Global> {
  "use cache";
  cacheLife("minutes");
  const [g, chart] = await Promise.all([
    cg<{ data?: { total_market_cap?: { usd?: number }; total_volume?: { usd?: number }; market_cap_percentage?: { btc?: number; eth?: number }; market_cap_change_percentage_24h_usd?: number } }>("global", "/global"),
    cg<{ market_cap_chart?: { market_cap?: [number, number][] } }>("global_chart", "/global/market_cap_chart", { days: "30" }),
  ]);
  const series = chart?.market_cap_chart?.market_cap ?? [];
  const step = Math.max(1, Math.floor(series.length / 60));
  return {
    marketCap: g?.data?.total_market_cap?.usd ?? null,
    marketCapChange24h: g?.data?.market_cap_change_percentage_24h_usd ?? null,
    volume: g?.data?.total_volume?.usd ?? null,
    btcDominance: g?.data?.market_cap_percentage?.btc ?? null,
    ethDominance: g?.data?.market_cap_percentage?.eth ?? null,
    chart: series.filter((_, i) => i % step === 0).map(([, v]) => v),
  };
}

export interface Mover {
  id: string;
  symbol: string;
  name: string;
  image: string;
  price: number | null;
  change24h: number | null;
}

/** Biggest gainers and losers over 24 hours among the top 1000 coins. */
export async function movers(): Promise<{ gainers: Mover[]; losers: Mover[] }> {
  "use cache";
  cacheLife("minutes");
  type Row = { id: string; symbol: string; name: string; image: string; usd?: number; usd_24h_change?: number };
  const data = await cg<{ top_gainers?: Row[]; top_losers?: Row[] }>("movers", "/coins/top_gainers_losers", { vs_currency: "usd", duration: "24h", top_coins: "1000" });
  const map = (rows: Row[] = []) => rows.slice(0, 12).map((r) => ({ id: r.id, symbol: r.symbol.toUpperCase(), name: r.name, image: r.image, price: r.usd ?? null, change24h: r.usd_24h_change ?? null }));
  return { gainers: map(data?.top_gainers), losers: map(data?.top_losers) };
}

export interface Sector {
  id: string;
  name: string;
  marketCap: number | null;
  change24h: number | null;
  volume: number | null;
  icons: string[];
}

/** Sectors ranked by 24-hour market cap change, limited to ones large enough to matter. */
export async function sectors(): Promise<Sector[]> {
  "use cache";
  cacheLife("hours");
  const data = await cg<{ id: string; name: string; market_cap: number | null; market_cap_change_24h: number | null; volume_24h: number | null; top_3_coins?: string[] }[]>("categories", "/coins/categories", { order: "market_cap_desc" });
  return (data ?? [])
    .filter((c) => (c.market_cap ?? 0) > 5e8 && c.market_cap_change_24h !== null)
    .slice(0, 60)
    .map((c) => ({ id: c.id, name: c.name, marketCap: c.market_cap, change24h: c.market_cap_change_24h, volume: c.volume_24h, icons: (c.top_3_coins ?? []).slice(0, 3) }));
}

export interface Candlestick {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** OHLC candles: 30-minute for 1 day, hourly up to 90 days, daily up to 180, 4-day beyond. */
export async function ohlc(id: string, days: number): Promise<Candlestick[]> {
  "use cache";
  const allowed = [1, 7, 14, 30, 90, 180, 365].find((d) => d >= days) ?? 365;
  const params: Record<string, string> = { vs_currency: "usd", days: String(allowed) };
  if (allowed >= 7 && allowed <= 30) params.interval = "hourly";
  else if (allowed === 90 || allowed === 180) params.interval = "daily";
  const data = await cg<[number, number, number, number, number][]>("ohlc", `/coins/${id}/ohlc`, params);
  // A day of 30-minute candles gains one every half hour; longer ranges, hourly or daily.
  cacheLife(Array.isArray(data) ? (allowed <= 1 ? { stale: 60, revalidate: 120, expire: 6 * 3600 } : seriesLife(allowed)) : FAILED);
  return (data ?? []).map(([t, open, high, low, close]) => ({ time: Math.floor(t / 1000), open, high, low, close }));
}

export interface NewsItem {
  title: string;
  url: string;
  source: string;
  postedAt: string;
  image: string | null;
  coins: string[];
}

/** Crypto news headlines from CoinGecko, newest first. */
export async function news(): Promise<NewsItem[]> {
  "use cache";
  cacheLife("minutes");
  const data = await cg<{ title: string; url: string; image?: string | null; posted_at: string; source_name?: string; related_coin_ids?: string[] }[]>("news", "/news", { per_page: "20", page: "1", language: "en" });
  return (Array.isArray(data) ? data : []).map((n) => ({ title: n.title, url: n.url, source: n.source_name ?? "", postedAt: n.posted_at, image: n.image ?? null, coins: (n.related_coin_ids ?? []).slice(0, 3) }));
}

export interface Insight {
  title: string;
  description: string;
  postedAt: string;
  coins: string[];
}

/** CoinGecko's AI-written notes on why coins moved. */
export async function insights(): Promise<Insight[]> {
  "use cache";
  cacheLife("minutes");
  const data = await cg<{ title: string; description: string; posted_at: string; related_coin_ids?: string[] }[]>("insights", "/insights", { per_page: "12", page: "1" });
  return (Array.isArray(data) ? data : []).map((n) => ({ title: n.title, description: n.description, postedAt: n.posted_at, coins: (n.related_coin_ids ?? []).slice(0, 3) }));
}

/** CoinGecko's Fear & Greed index: today's value and the last 30 days. */
export async function fearGreedIndex(): Promise<{ value: number; label: string; history: number[] } | null> {
  "use cache";
  cacheLife("hours");
  const data = await cg<{ fear_and_greed?: [number, number, string][] }>("fear_greed", "/global/fear_and_greed_chart", { days: "30" });
  const rows = (data?.fear_and_greed ?? []).sort((a, b) => a[0] - b[0]);
  const last = rows[rows.length - 1];
  if (!last) return null;
  return { value: Math.round(last[1]), label: last[2].replace(/_/g, " "), history: rows.map((r) => r[1]) };
}

export interface CoinHit {
  id: string;
  symbol: string;
  name: string;
  thumb: string | null;
  rank: number | null;
}

/** Find coins by name or ticker, for adding to the watchlist. */
export async function searchCoins(q: string): Promise<CoinHit[]> {
  "use cache";
  cacheLife("hours");
  const data = await cg<{ coins?: { id: string; symbol: string; name: string; thumb?: string; market_cap_rank: number | null }[] }>("search", "/search", { query: q });
  return (data?.coins ?? []).slice(0, 8).map((c) => ({ id: c.id, symbol: c.symbol.toUpperCase(), name: c.name, thumb: c.thumb ?? null, rank: c.market_cap_rank }));
}
