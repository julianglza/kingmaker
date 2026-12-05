import "server-only";
import { cacheLife } from "next/cache";
import { cg } from "./cg";
import { topMarkets } from "./screener";
import { query } from "./db";

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

// ── Coin profile ─────────────────────────────────────────────────────────────

export interface CoinProfile {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  rank: number | null;
  categories: string[];
  homepage: string | null;
  twitter: string | null;
  description: string;
  sentimentUp: number | null;
  price: number | null;
  marketCap: number | null;
  fdv: number | null;
  volume: number | null;
  high24h: number | null;
  low24h: number | null;
  ath: number | null;
  athChange: number | null;
  athDate: string | null;
  atl: number | null;
  atlChange: number | null;
  atlDate: string | null;
  circulating: number | null;
  total: number | null;
  max: number | null;
  change24h: number | null;
  change7d: number | null;
  change30d: number | null;
  change1y: number | null;
}

/** CoinGecko descriptions carry links and line breaks as HTML; keep the words only. */
function plain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 6000);
}

/** Everything about one coin: what it is, where it trades in its range, supply and performance. */
export async function coinProfile(id: string): Promise<CoinProfile | null> {
  "use cache";
  cacheLife("minutes");
  type Usd = { usd?: number | null };
  const d = await cg<{
    id: string;
    symbol: string;
    name: string;
    image?: { small?: string; large?: string };
    description?: { en?: string };
    links?: { homepage?: string[]; twitter_screen_name?: string | null };
    categories?: (string | null)[];
    market_cap_rank?: number | null;
    sentiment_votes_up_percentage?: number | null;
    market_data?: {
      current_price?: Usd;
      market_cap?: Usd;
      fully_diluted_valuation?: Usd;
      total_volume?: Usd;
      high_24h?: Usd;
      low_24h?: Usd;
      ath?: Usd;
      ath_change_percentage?: Usd;
      ath_date?: { usd?: string | null };
      atl?: Usd;
      atl_change_percentage?: Usd;
      atl_date?: { usd?: string | null };
      circulating_supply?: number | null;
      total_supply?: number | null;
      max_supply?: number | null;
      price_change_percentage_24h?: number | null;
      price_change_percentage_7d?: number | null;
      price_change_percentage_30d?: number | null;
      price_change_percentage_1y?: number | null;
    };
  }>("coin", `/coins/${encodeURIComponent(id)}`, {
    localization: "false",
    tickers: "false",
    community_data: "false",
    developer_data: "false",
    sparkline: "false",
  });
  if (!d?.id) return null;
  const m = d.market_data ?? {};
  return {
    id: d.id,
    symbol: d.symbol.toUpperCase(),
    name: d.name,
    image: d.image?.small ?? d.image?.large ?? null,
    rank: d.market_cap_rank ?? null,
    categories: (d.categories ?? []).filter((c): c is string => !!c),
    homepage: (d.links?.homepage ?? []).find((h) => /^https?:\/\//.test(h ?? "")) ?? null,
    twitter: d.links?.twitter_screen_name || null,
    description: plain(d.description?.en ?? ""),
    sentimentUp: n(d.sentiment_votes_up_percentage),
    price: n(m.current_price?.usd),
    marketCap: n(m.market_cap?.usd),
    fdv: n(m.fully_diluted_valuation?.usd),
    volume: n(m.total_volume?.usd),
    high24h: n(m.high_24h?.usd),
    low24h: n(m.low_24h?.usd),
    ath: n(m.ath?.usd),
    athChange: n(m.ath_change_percentage?.usd),
    athDate: m.ath_date?.usd ?? null,
    atl: n(m.atl?.usd),
    atlChange: n(m.atl_change_percentage?.usd),
    atlDate: m.atl_date?.usd ?? null,
    circulating: n(m.circulating_supply),
    total: n(m.total_supply),
    max: n(m.max_supply),
    change24h: n(m.price_change_percentage_24h),
    change7d: n(m.price_change_percentage_7d),
    change30d: n(m.price_change_percentage_30d),
    change1y: n(m.price_change_percentage_1y),
  };
}

export type CoinCard = Omit<CoinProfile, "description" | "categories"> & { assetId: string };

/** The compact profile for the home module, looked up by ticker (or by our asset id). */
export async function coinCard(asset: string): Promise<CoinCard | null> {
  const rows = await query<{ id: string; coingecko_id: string | null }>(
    /^[0-9a-f-]{36}$/.test(asset)
      ? "select id, coingecko_id from assets where id = $1"
      : "select id, coingecko_id from assets where upper(symbol) = upper($1) and coingecko_id is not null limit 1",
    [asset],
  );
  const row = rows[0];
  if (!row?.coingecko_id) return null;
  const p = await coinProfile(row.coingecko_id);
  if (!p) return null;
  const { description: _d, categories: _c, ...rest } = p;
  return { ...rest, assetId: row.id };
}

// ── Onchain screener ─────────────────────────────────────────────────────────

export interface ScreenerPool {
  address: string;
  network: string;
  name: string;
  symbol: string | null;
  image: string | null;
  createdAt: string | null;
  price: number | null;
  fdv: number | null;
  marketCap: number | null;
  liquidity: number | null;
  volume24h: number | null;
  change5m: number | null;
  change1h: number | null;
  change6h: number | null;
  change24h: number | null;
  buys24h: number | null;
  sells24h: number | null;
}

export const SCREENER_NETWORKS = ["solana", "base", "eth"] as const;
export const SCREENER_SORTS = ["h6_trending", "h24_volume_usd_desc", "pool_created_at_desc", "h24_price_change_percentage_desc"] as const;

/** Pools from CoinGecko's onchain megafilter, already filtered by liquidity so dust never shows. */
export async function screener(network: string, sort: string, minLiquidity: number, page = 1): Promise<ScreenerPool[]> {
  "use cache";
  cacheLife("minutes");
  const net = (SCREENER_NETWORKS as readonly string[]).includes(network) ? network : "solana";
  const order = (SCREENER_SORTS as readonly string[]).includes(sort) ? sort : "h6_trending";
  const floor = [10_000, 100_000, 1_000_000].includes(minLiquidity) ? minLiquidity : 100_000;
  type Pool = {
    attributes: {
      address: string;
      name: string;
      pool_created_at?: string | null;
      base_token_price_usd?: string | null;
      fdv_usd?: string | null;
      market_cap_usd?: string | null;
      reserve_in_usd?: string | null;
      price_change_percentage?: { m5?: string; h1?: string; h6?: string; h24?: string };
      transactions?: { h24?: { buys?: number; sells?: number } };
      volume_usd?: { h24?: string };
    };
    relationships?: { base_token?: { data?: { id?: string } } };
  };
  type Token = { id: string; type: string; attributes: { symbol?: string; image_url?: string | null } };
  const data = await cg<{ data?: Pool[]; included?: Token[] }>("screener", "/onchain/pools/megafilter", {
    networks: net,
    sort: order,
    reserve_in_usd_min: String(floor),
    // Gainers and new pools are noise without some real trading behind them.
    ...(order === "h24_price_change_percentage_desc" || order === "pool_created_at_desc" ? { h24_volume_usd_min: String(Math.max(10_000, floor / 10)) } : {}),
    include: "base_token",
    page: String(Math.min(10, Math.max(1, Math.floor(page) || 1))),
  });
  const tokens = new Map((data?.included ?? []).map((t) => [t.id, t.attributes]));
  return (data?.data ?? []).map(({ attributes: a, relationships }) => {
    const token = tokens.get(relationships?.base_token?.data?.id ?? "");
    const image = token?.image_url && /^https?:\/\//.test(token.image_url) ? token.image_url : null;
    return {
      address: a.address,
      network: net,
      name: a.name,
      symbol: token?.symbol ?? null,
      image,
      createdAt: a.pool_created_at ?? null,
      price: n(a.base_token_price_usd),
      fdv: n(a.fdv_usd),
      marketCap: n(a.market_cap_usd),
      liquidity: n(a.reserve_in_usd),
      volume24h: n(a.volume_usd?.h24),
      change5m: n(a.price_change_percentage?.m5),
      change1h: n(a.price_change_percentage?.h1),
      change6h: n(a.price_change_percentage?.h6),
      change24h: n(a.price_change_percentage?.h24),
      buys24h: n(a.transactions?.h24?.buys),
      sells24h: n(a.transactions?.h24?.sells),
    };
  });
}

// ── Public company treasuries ────────────────────────────────────────────────

export interface TreasuryCompany {
  name: string;
  symbol: string;
  country: string | null;
  holdings: number;
  entryValue: number | null;
  currentValue: number | null;
  supplyShare: number | null;
}

export interface Treasuries {
  coin: string;
  totalHoldings: number | null;
  totalValue: number | null;
  supplyShare: number | null;
  companies: TreasuryCompany[];
}

export const TREASURY_COINS: Record<string, string> = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana" };

/** Public companies holding a coin on their balance sheet, largest first. */
export async function treasuries(symbol: string): Promise<Treasuries> {
  "use cache";
  cacheLife("hours");
  const coin = TREASURY_COINS[symbol] ? symbol : "BTC";
  const d = await cg<{
    total_holdings?: number;
    total_value_usd?: number;
    market_cap_dominance?: number;
    companies?: { name: string; symbol?: string; country?: string | null; total_holdings?: number; total_entry_value_usd?: number; total_current_value_usd?: number; percentage_of_total_supply?: number }[];
  }>("treasury", `/companies/public_treasury/${TREASURY_COINS[coin]}`);
  const companies = (d?.companies ?? [])
    .map((c) => ({
      name: c.name,
      symbol: (c.symbol ?? "").trim(),
      country: c.country || null,
      holdings: n(c.total_holdings) ?? 0,
      entryValue: n(c.total_entry_value_usd),
      currentValue: n(c.total_current_value_usd),
      supplyShare: n(c.percentage_of_total_supply),
    }))
    .sort((a, b) => b.holdings - a.holdings);
  return { coin, totalHoldings: n(d?.total_holdings), totalValue: n(d?.total_value_usd), supplyShare: n(d?.market_cap_dominance), companies };
}

// ── Funding and open interest ────────────────────────────────────────────────

export interface DerivativeRow {
  id: string;
  symbol: string;
  name: string;
  price: number | null;
  change24h: number | null;
  openInterest: number | null;
  oiChange1h: number | null;
  oiChange24h: number | null;
  /** Percent per funding interval as CoinGecko reports it (0.01 means 0.01%). Not annualized. */
  funding: number | null;
  volume: number | null;
  image: string | null;
}

export interface Derivatives {
  /** "underlyings" is CoinGecko's own per-asset aggregate; "tickers" is our own roll-up of the largest contracts. */
  source: "underlyings" | "tickers";
  rows: DerivativeRow[];
}

/** Perpetual futures rolled up per asset: open interest, how it is changing, funding, and each asset's logo. */
export async function derivatives(): Promise<Derivatives> {
  const [d, top] = await Promise.all([rawDerivatives(), topMarkets()]);
  const byId = new Map(top.map((m) => [m.id, m.image ?? null]));
  // Rank order matters for symbols shared by several coins: the largest wins.
  const bySymbol = new Map<string, string | null>();
  for (const m of top) if (!bySymbol.has(m.symbol.toUpperCase())) bySymbol.set(m.symbol.toUpperCase(), m.image ?? null);
  return { ...d, rows: d.rows.map((r) => ({ ...r, image: byId.get(r.id) ?? bySymbol.get(r.symbol) ?? null })) };
}

async function rawDerivatives(): Promise<Derivatives> {
  "use cache";
  cacheLife("minutes");
  const direct = await cg<
    { id: string; symbol: string; name: string; current_price?: number | null; price_change_percentage_24h?: number | null; open_interest?: number | null; open_interest_change_percentage_1h?: number | null; open_interest_change_percentage_24h?: number | null; funding_rate?: number | null; total_volume?: number | null }[]
  >("derivatives", "/derivatives/underlyings", { underlying_type: "coin", order: "open_interest_desc", per_page: "50" });
  if (Array.isArray(direct) && direct.length > 0) {
    return {
      source: "underlyings",
      rows: direct.map((r) => ({
        id: r.id,
        symbol: r.symbol.toUpperCase(),
        name: r.name,
        price: n(r.current_price),
        change24h: n(r.price_change_percentage_24h),
        openInterest: n(r.open_interest),
        oiChange1h: n(r.open_interest_change_percentage_1h),
        oiChange24h: n(r.open_interest_change_percentage_24h),
        funding: n(r.funding_rate),
        volume: n(r.total_volume),
        image: null,
      })),
    };
  }
  // Fallback: the largest contracts across exchanges, summed per asset with funding weighted by open interest.
  const tickers = await cg<{ symbol: string; index_id?: string | null; contract_type?: string; price?: string | null; price_percentage_change_24h?: number | null; funding_rate?: number | null; open_interest?: number | null; volume_24h?: number | null }[]>(
    "derivatives_tickers",
    "/derivatives",
    { order: "open_interest_desc", per_page: "250" },
  );
  const by = new Map<string, { oi: number; volume: number; fundingOi: number; fundingWeight: number; price: number | null; change: number | null; top: number }>();
  for (const t of Array.isArray(tickers) ? tickers : []) {
    if (!t.index_id || t.contract_type !== "perpetual") continue;
    const oi = n(t.open_interest) ?? 0;
    const row = by.get(t.index_id) ?? { oi: 0, volume: 0, fundingOi: 0, fundingWeight: 0, price: null, change: null, top: -1 };
    row.oi += oi;
    row.volume += n(t.volume_24h) ?? 0;
    const f = n(t.funding_rate);
    if (f !== null && oi > 0) {
      row.fundingOi += f * oi;
      row.fundingWeight += oi;
    }
    if (oi > row.top) {
      row.top = oi;
      row.price = n(t.price);
      row.change = n(t.price_percentage_change_24h);
    }
    by.set(t.index_id, row);
  }
  return {
    source: "tickers",
    rows: [...by.entries()]
      .sort(([, a], [, b]) => b.oi - a.oi)
      .slice(0, 50)
      .map(([symbol, r]) => ({ id: symbol, symbol, name: symbol, price: r.price, change24h: r.change, openInterest: r.oi, oiChange1h: null, oiChange24h: null, funding: r.fundingWeight > 0 ? r.fundingOi / r.fundingWeight : null, volume: r.volume, image: null })),
  };
}

// ── Stablecoins ──────────────────────────────────────────────────────────────

export interface Stablecoin {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  marketCap: number | null;
  /** Share of the listed stablecoins' combined market cap, in percent. */
  share: number | null;
  /** Distance from $1.00 in basis points. Null for coins pegged to something other than the dollar. */
  pegBps: number | null;
  marketCapChange24h: number | null;
  volume: number | null;
  spark: number[];
}

export interface SectorCoin {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  change24h: number | null;
  change7d: number | null;
  marketCap: number | null;
  volume: number | null;
  spark: number[];
}

/** The 50 largest coins of one CoinGecko category, for the sector picked on the Markets page. */
export async function sectorCoins(category: string): Promise<SectorCoin[]> {
  "use cache";
  cacheLife("minutes");
  if (!/^[a-z0-9-]{1,80}$/.test(category)) return [];
  const data = await cg<
    { id: string; symbol: string; name: string; image?: string; current_price?: number | null; market_cap?: number | null; total_volume?: number | null; price_change_percentage_24h?: number | null; price_change_percentage_7d_in_currency?: number | null; sparkline_in_7d?: { price?: number[] } }[]
  >("sector_coins", "/coins/markets", { vs_currency: "usd", category, order: "market_cap_desc", per_page: "50", sparkline: "true", price_change_percentage: "7d" });
  return (Array.isArray(data) ? data : []).map((r) => {
    const series = r.sparkline_in_7d?.price ?? [];
    const step = Math.max(1, Math.floor(series.length / 42));
    return {
      id: r.id,
      symbol: r.symbol.toUpperCase(),
      name: r.name,
      image: r.image ?? null,
      price: n(r.current_price),
      change24h: n(r.price_change_percentage_24h),
      change7d: n(r.price_change_percentage_7d_in_currency),
      marketCap: n(r.market_cap),
      volume: n(r.total_volume),
      spark: series.filter((_, i) => i % step === 0),
    };
  });
}

export interface Stablecoins {
  totalMarketCap: number;
  totalVolume: number;
  marketCapChange24h: number | null;
  coins: Stablecoin[];
}

/** The 30 largest stablecoins with how far each sits from its dollar peg. */
export async function stablecoins(): Promise<Stablecoins> {
  "use cache";
  cacheLife("minutes");
  const data = await cg<
    { id: string; symbol: string; name: string; image?: string; current_price?: number | null; market_cap?: number | null; total_volume?: number | null; market_cap_change_24h?: number | null; market_cap_change_percentage_24h?: number | null; sparkline_in_7d?: { price?: number[] } }[]
  >("stablecoins", "/coins/markets", { vs_currency: "usd", category: "stablecoins", order: "market_cap_desc", per_page: "30", sparkline: "true", price_change_percentage: "7d" });
  const rows = Array.isArray(data) ? data : [];
  const total = rows.reduce((s, r) => s + (r.market_cap ?? 0), 0);
  const change = rows.reduce((s, r) => s + (r.market_cap_change_24h ?? 0), 0);
  return {
    totalMarketCap: total,
    totalVolume: rows.reduce((s, r) => s + (r.total_volume ?? 0), 0),
    marketCapChange24h: total - change > 0 ? (change / (total - change)) * 100 : null,
    coins: rows.map((r) => {
      const price = n(r.current_price);
      // The category also lists euro, yen and other pegs. Anything further than 5% from $1 is not a dollar peg.
      const dollar = price !== null && Math.abs(price - 1) <= 0.05;
      const series = r.sparkline_in_7d?.price ?? [];
      const step = Math.max(1, Math.floor(series.length / 42));
      return {
        id: r.id,
        symbol: r.symbol.toUpperCase(),
        name: r.name,
        image: r.image ?? null,
        price,
        marketCap: n(r.market_cap),
        share: total > 0 && r.market_cap ? (r.market_cap / total) * 100 : null,
        pegBps: dollar ? (price - 1) * 10_000 : null,
        marketCapChange24h: n(r.market_cap_change_percentage_24h),
        volume: n(r.total_volume),
        spark: series.filter((_, i) => i % step === 0),
      };
    }),
  };
}

// ── Tokenized real-world assets ──────────────────────────────────────────────

export interface RwaRow {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  change24h: number | null;
  marketCap: number | null;
  marketCapChange24h: number | null;
  volume: number | null;
}

export interface Rwa {
  type: string;
  totalMarketCap: number;
  totalVolume: number;
  rows: RwaRow[];
}

export const RWA_TYPES = ["stock", "commodity", "etf"] as const;

/** Tokenized stocks, commodities or ETFs: the combined market of every token that tracks each one. */
export async function rwa(type: string): Promise<Rwa> {
  "use cache";
  cacheLife("minutes");
  const kind = (RWA_TYPES as readonly string[]).includes(type) ? type : "stock";
  const data = await cg<
    { id: string; symbol: string; name: string; image?: string | null; tokenized_market_data?: { current_price?: number | null; market_cap?: number | null; total_volume?: number | null; price_change_percentage_24h?: number | null; market_cap_change_percentage_24h?: number | null } }[]
  >("rwa", "/rwas/markets", { asset_type: kind });
  const rows = (Array.isArray(data) ? data : [])
    .map((r) => {
      const m = r.tokenized_market_data ?? {};
      return {
        id: r.id,
        symbol: r.symbol.toUpperCase(),
        name: r.name,
        image: r.image ?? null,
        price: n(m.current_price),
        change24h: n(m.price_change_percentage_24h),
        marketCap: n(m.market_cap),
        marketCapChange24h: n(m.market_cap_change_percentage_24h),
        volume: n(m.total_volume),
      };
    })
    .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0));
  return { type: kind, totalMarketCap: rows.reduce((s, r) => s + (r.marketCap ?? 0), 0), totalVolume: rows.reduce((s, r) => s + (r.volume ?? 0), 0), rows };
}
