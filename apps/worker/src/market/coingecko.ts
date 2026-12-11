import { BudgetExceededError, chargeQuick, type Queryable } from '@app/core';
import type { Ctx } from '../types';

const BASE = 'https://pro-api.coingecko.com/api/v3';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Asset {
  id: string;
  asset_class: string;
  price_source: 'cg_coin' | 'cg_onchain' | 'none';
  coingecko_id: string | null;
  network: string | null;
  contract_address: string | null;
  pool_address: string | null;
  symbol: string;
  name: string;
}

export interface AssetHint {
  ticker?: string | null;
  assetClass?: string | null;
  contractAddress?: string | null;
  network?: string | null;
}

export interface PricePoint {
  price: number;
  at: Date;
  granularity: '1m' | '5m' | '1h' | '1d' | 'live';
}

const ASSET_COLUMNS =
  'id, asset_class, price_source, coingecko_id, network, contract_address, pool_address, symbol, name';

/** One CoinGecko request, charged as one call credit against the budget before it is sent. */
export async function cgGet<T>(
  ctx: Ctx,
  operation: string,
  path: string,
  params: Record<string, string | undefined> = {},
): Promise<T> {
  const key = ctx.env.COINGECKO_API_KEY;
  if (!key) throw new Error('COINGECKO_API_KEY is not set');
  const denied = await chargeQuick(ctx.db, 'coingecko', operation, 1, {}, { path }, ctx.now());
  if (denied) throw new BudgetExceededError(denied);
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await ctx.fetch(url, { headers: { 'x-cg-pro-api-key': key, accept: 'application/json' } });
  if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${path}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

function normalize(ticker: string): string {
  return ticker.replace(/^\$/, '').trim().toLowerCase();
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

async function findAlias(q: Queryable, alias: string): Promise<Asset | null> {
  const { rows } = await q.query<Asset>(
    `select ${ASSET_COLUMNS.split(', ').map((c) => `a.${c}`).join(', ')}
       from asset_aliases x join assets a on a.id = x.asset_id where x.alias = $1`,
    [alias],
  );
  return rows[0] ?? null;
}

async function saveAlias(q: Queryable, alias: string, assetId: string, kind: string): Promise<void> {
  await q.query(
    'insert into asset_aliases (alias, asset_id, kind) values ($1, $2, $3) on conflict (alias) do nothing',
    [alias, assetId, kind],
  );
}

interface NewAsset {
  assetClass: string;
  priceSource: 'cg_coin' | 'cg_onchain';
  coingeckoId?: string | null;
  network?: string | null;
  contractAddress?: string | null;
  poolAddress?: string | null;
  symbol: string;
  name: string;
  imageUrl?: string | null;
  meta?: Record<string, unknown>;
}

async function saveAsset(q: Queryable, a: NewAsset): Promise<Asset> {
  const existing = await q.query<Asset>(
    `select ${ASSET_COLUMNS} from assets
      where ($1::text is not null and coingecko_id = $1)
         or ($2::text is not null and network = $2 and contract_address = $3)
      limit 1`,
    [a.coingeckoId ?? null, a.network ?? null, a.contractAddress ?? null],
  );
  if (existing.rows[0]) return existing.rows[0];
  const { rows } = await q.query<Asset>(
    `insert into assets (asset_class, price_source, coingecko_id, network, contract_address, pool_address,
                         symbol, name, image_url, meta)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     returning ${ASSET_COLUMNS}`,
    [
      a.assetClass,
      a.priceSource,
      a.coingeckoId ?? null,
      a.network ?? null,
      a.contractAddress ?? null,
      a.poolAddress ?? null,
      a.symbol,
      a.name,
      a.imageUrl ?? null,
      JSON.stringify(a.meta ?? {}),
    ],
  );
  return rows[0]!;
}

interface SearchCoin {
  id: string;
  name: string;
  symbol: string;
  market_cap_rank: number | null;
  large?: string;
}

const byRank = (a: SearchCoin, b: SearchCoin) =>
  (a.market_cap_rank ?? Number.MAX_SAFE_INTEGER) - (b.market_cap_rank ?? Number.MAX_SAFE_INTEGER);

/**
 * Pick the coin a ticker most plausibly means. Many coins share a symbol, so an exact symbol
 * match wins by market-cap rank, and an unranked coin is accepted only when it is the sole match.
 */
export function pickCoin(coins: SearchCoin[], ticker: string): SearchCoin | null {
  const want = normalize(ticker);
  const bySymbol = coins.filter((c) => c.symbol.toLowerCase() === want).sort(byRank);
  if (bySymbol.length > 0) {
    const best = bySymbol[0]!;
    return best.market_cap_rank !== null || bySymbol.length === 1 ? best : null;
  }
  const byName = coins.filter((c) => c.name.toLowerCase() === want).sort(byRank);
  return byName[0] ?? null;
}

/**
 * Stocks, ETFs and commodities are priced through their tokenized versions. Solana xStocks are
 * preferred; any other tokenized listing is the fallback.
 */
export function pickTokenized(coins: SearchCoin[], ticker: string): SearchCoin | null {
  const want = normalize(ticker);
  // Tokenized symbols are the ticker plus a short issuer suffix (NVDAX, NKEON). Matching anywhere
  // in the symbol would confuse BB with ABBVX, so the symbol must start with the ticker.
  const related = coins.filter((c) => {
    const symbol = c.symbol.toLowerCase();
    return symbol.startsWith(want) && symbol.length - want.length <= 2;
  });
  const xstock = related.filter((c) => /xstock/i.test(c.name)).sort(byRank);
  if (xstock[0]) return xstock[0];
  const tokenized = related.filter((c) => /tokenized|stock|ondo/i.test(c.name)).sort(byRank);
  return tokenized[0] ?? null;
}

interface OnchainToken {
  data?: {
    attributes?: { name?: string; symbol?: string; coingecko_coin_id?: string | null; image_url?: string | null };
    relationships?: { top_pools?: { data?: { id: string }[] } };
  };
}

async function resolveContract(ctx: Ctx, network: string, address: string): Promise<Asset | null> {
  const alias = `${network}:${address.toLowerCase()}`;
  const known = await findAlias(ctx.db, alias);
  if (known) return known;
  const token = await cgGet<OnchainToken>(ctx, 'onchain_token', `/onchain/networks/${network}/tokens/${address}`, {
    include: 'top_pools',
  }).catch((err) => {
    if (err instanceof BudgetExceededError) throw err;
    return null;
  });
  const attrs = token?.data?.attributes;
  if (!attrs?.symbol) return null;
  // Pool ids look like "solana_<address>".
  const pool = token?.data?.relationships?.top_pools?.data?.[0]?.id?.split('_').slice(1).join('_') ?? null;
  const asset = await saveAsset(ctx.db, {
    assetClass: 'crypto',
    priceSource: attrs.coingecko_coin_id ? 'cg_coin' : 'cg_onchain',
    coingeckoId: attrs.coingecko_coin_id ?? null,
    network,
    contractAddress: address,
    poolAddress: pool,
    symbol: attrs.symbol.toUpperCase(),
    name: attrs.name ?? attrs.symbol,
    imageUrl: attrs.image_url ?? null,
  });
  await saveAlias(ctx.db, alias, asset.id, 'address');
  return asset;
}

/**
 * Commodities quoted per ounce are priced through tokens backed 1:1 by the metal, so the levels
 * a source states ("gold to 3,000") are in the same units as the price we track.
 */
const COMMODITY_TOKENS: Record<string, string> = { gold: 'paxg', xau: 'paxg', xauusd: 'paxg', gld: 'paxg' };

/** Turn what a source wrote ("$SOL", "NVDA", a mint address) into a priced asset, or null. */
export async function resolveAsset(ctx: Ctx, hint: AssetHint): Promise<Asset | null> {
  const address = hint.contractAddress?.trim();
  if (address) {
    const network = hint.network ?? (SOLANA_ADDRESS.test(address) ? 'solana' : null);
    if (network && (SOLANA_ADDRESS.test(address) || EVM_ADDRESS.test(address))) {
      const asset = await resolveContract(ctx, network, address);
      if (asset) return asset;
    }
  }
  if (!hint.ticker) return null;
  const written = normalize(hint.ticker);
  if (!written || written.length > 40) return null;
  const metal = hint.assetClass !== 'crypto' ? COMMODITY_TOKENS[written] : undefined;
  const ticker = metal ?? written;
  const tokenized =
    !metal && Boolean(hint.assetClass && hint.assetClass !== 'crypto' && hint.assetClass !== 'other');
  const alias = tokenized ? `tokenized:${ticker}` : ticker;
  const known = await findAlias(ctx.db, alias);
  if (known) return known;

  const found = await cgGet<{ coins?: SearchCoin[] }>(ctx, 'search', '/search', { query: ticker });
  const coins = found.coins ?? [];
  const coin = tokenized ? pickTokenized(coins, ticker) : pickCoin(coins, ticker);
  if (!coin) return null;
  const asset = await saveAsset(ctx.db, {
    assetClass: tokenized ? (hint.assetClass as string) : metal ? 'commodity' : 'crypto',
    priceSource: 'cg_coin',
    coingeckoId: coin.id,
    symbol: coin.symbol.toUpperCase(),
    name: coin.name,
    imageUrl: coin.large ?? null,
    meta: tokenized || metal ? { underlying: written.toUpperCase() } : {},
  });
  await saveAlias(ctx.db, alias, asset.id, 'ticker');
  return asset;
}

function nearest(points: [number, number][], at: number): [number, number] | null {
  let best: [number, number] | null = null;
  for (const p of points) {
    if (!best || Math.abs(p[0] - at) < Math.abs(best[0] - at)) best = p;
  }
  return best;
}

/**
 * The asset's USD price at a moment in time. CoinGecko keeps 5-minute data for the last day only;
 * older moments resolve to hourly, and beyond 90 days to daily. Onchain pools give 1-minute candles.
 */
export async function priceAt(ctx: Ctx, asset: Asset, at: Date): Promise<PricePoint | null> {
  const t = at.getTime();
  const now = ctx.now().getTime();
  if (asset.price_source === 'cg_onchain' && asset.network && asset.pool_address) {
    const res = await cgGet<{ data?: { attributes?: { ohlcv_list?: number[][] } } }>(
      ctx,
      'onchain_ohlcv',
      `/onchain/networks/${asset.network}/pools/${asset.pool_address}/ohlcv/minute`,
      { aggregate: '1', limit: '5', before_timestamp: String(Math.floor(Math.min(t, now) / 1000) + 60), currency: 'usd' },
    );
    const candle = (res.data?.attributes?.ohlcv_list ?? []).sort((a, b) => b[0]! - a[0]!)[0];
    if (!candle || candle[4] === undefined) return null;
    return { price: candle[4], at: new Date(candle[0]! * 1000), granularity: '1m' };
  }
  if (asset.price_source !== 'cg_coin' || !asset.coingecko_id) return null;

  const age = now - t;
  const [window, granularity] =
    age < DAY - HOUR ? ([20 * 60_000, '5m'] as const) : age < 89 * DAY ? ([1.5 * HOUR, '1h'] as const) : ([1.5 * DAY, '1d'] as const);
  const res = await cgGet<{ prices?: [number, number][] }>(
    ctx,
    'price_at',
    `/coins/${asset.coingecko_id}/market_chart/range`,
    {
      vs_currency: 'usd',
      from: String(Math.floor((t - window) / 1000)),
      to: String(Math.floor(Math.min(t + window, now) / 1000)),
    },
  );
  const point = nearest(res.prices ?? [], t);
  if (!point) return null;
  return { price: point[1], at: new Date(point[0]), granularity };
}

/** USD prices between two moments, oldest first: hourly up to 90 days, daily beyond. */
export async function priceSeries(ctx: Ctx, asset: Asset, from: Date, to: Date): Promise<[number, number][]> {
  if (asset.price_source !== 'cg_coin' || !asset.coingecko_id) return [];
  const res = await cgGet<{ prices?: [number, number][] }>(
    ctx,
    'price_series',
    `/coins/${asset.coingecko_id}/market_chart/range`,
    {
      vs_currency: 'usd',
      from: String(Math.floor(from.getTime() / 1000)),
      to: String(Math.floor(to.getTime() / 1000)),
    },
  );
  return (res.prices ?? []).sort((a, b) => a[0] - b[0]);
}

/** Latest USD price for many assets in as few requests as possible. */
export async function currentPrices(ctx: Ctx, assets: Asset[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const coins = assets.filter((a) => a.price_source === 'cg_coin' && a.coingecko_id);
  for (let i = 0; i < coins.length; i += 200) {
    const batch = coins.slice(i, i + 200);
    const res = await cgGet<Record<string, { usd?: number }>>(ctx, 'simple_price', '/simple/price', {
      ids: batch.map((a) => a.coingecko_id).join(','),
      vs_currencies: 'usd',
    });
    for (const a of batch) {
      const price = res[a.coingecko_id!]?.usd;
      if (typeof price === 'number') out.set(a.id, price);
    }
  }
  const onchain = assets.filter((a) => a.price_source === 'cg_onchain' && a.network && a.contract_address);
  const networks = new Set(onchain.map((a) => a.network!));
  for (const network of networks) {
    const group = onchain.filter((a) => a.network === network);
    for (let i = 0; i < group.length; i += 30) {
      const batch = group.slice(i, i + 30);
      const res = await cgGet<{ data?: { attributes?: { token_prices?: Record<string, string> } } }>(
        ctx,
        'onchain_price',
        `/onchain/simple/networks/${network}/token_price/${batch.map((a) => a.contract_address).join(',')}`,
      );
      const prices = res.data?.attributes?.token_prices ?? {};
      for (const a of batch) {
        const raw = prices[a.contract_address!] ?? prices[a.contract_address!.toLowerCase()];
        const price = raw === undefined ? NaN : Number(raw);
        if (Number.isFinite(price)) out.set(a.id, price);
      }
    }
  }
  return out;
}

export async function getAsset(q: Queryable, id: string): Promise<Asset | null> {
  const { rows } = await q.query<Asset>(`select ${ASSET_COLUMNS} from assets where id = $1`, [id]);
  return rows[0] ?? null;
}
