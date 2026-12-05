import { BudgetExceededError, release, reserve, settle, type BudgetDenied } from '@app/core';
import { resolveAsset, type AssetHint } from '../market/coingecko';
import { linkFeedSource, upsertItem, upsertSource } from '../repo';
import { callReturn } from '../signals/mark';
import type { Ctx, Feed, IngestResult } from '../types';

const API = 'https://data.hyperdash.com';
/** Reserved per request before the real charge is known from the response header. */
const POSITIONS_RESERVE = 80;
const CLOSED_TRADE_RESERVE = 350;

export interface TrackedWallet {
  name: string;
  address: string;
  /** The trader's X handle, without the @. Their X profile picture and link stand in for the wallet's. */
  x?: string;
}

interface Position {
  coin: string;
  size: string;
  entry_px: string;
  position_value: string;
  unrealized_pnl: string;
  leverage_value: number;
  leverage_type: string;
  liquidation_px: string | null;
}

interface CompletedTrade {
  coin: string;
  side: 'long' | 'short';
  open_time: number;
  close_time: number;
  entry_px: string;
  exit_px: string;
  net_pnl: string;
}

interface OpenSignal {
  id: string;
  coin: string;
  direction: 'long' | 'short';
  entry_price: number;
  called_at: Date;
  last_price: number | null;
}

class Blocked extends Error {
  constructor(public denied: BudgetDenied) {
    super('hyperdash budget reached');
  }
}

function readWallets(config: Record<string, unknown>): TrackedWallet[] {
  const raw = Array.isArray(config.wallets) ? config.wallets : [];
  return raw
    .filter((w): w is TrackedWallet => typeof w?.name === 'string' && /^0x[0-9a-fA-F]{40}$/.test(w?.address ?? ''))
    .map((w) => ({ name: w.name, address: w.address.toLowerCase(), ...(typeof w.x === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(w.x) ? { x: w.x } : {}) }));
}

/** One Hyperdash request. Credits are held up front and settled to what the response says it cost. */
async function hdGet<T>(
  ctx: Ctx,
  operation: string,
  path: string,
  params: Record<string, string | undefined>,
  reserveCredits: number,
  refs: { feedId: string; runId: string },
  spent: { credits: number; requests: number },
): Promise<T> {
  const key = ctx.env.HYPERDASH_API_KEY;
  if (!key) throw new Error('HYPERDASH_API_KEY is not set');
  const hold = await reserve(ctx.db, 'hyperdash', operation, reserveCredits, refs, { path }, ctx.now());
  if (!hold.ok) throw new Blocked(hold);
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await ctx.fetch(url, { headers: { authorization: `Bearer ${key}` } });
  } catch (err) {
    await release(ctx.db, hold.reservation, 'request failed');
    throw err;
  }
  spent.requests++;
  const header = Number(res.headers.get('x-credits-charged'));
  if (!res.ok) {
    await settle(ctx.db, hold.reservation, Number.isFinite(header) ? header : 0, { status: res.status });
    throw new Error(`Hyperdash ${res.status} for ${path}: ${(await res.text()).slice(0, 200)}`);
  }
  // If the header is ever missing, keep the full reservation rather than under-count.
  const charged = Number.isFinite(header) && header > 0 ? header : reserveCredits;
  await settle(ctx.db, hold.reservation, charged, { charged });
  spent.credits += charged;
  return (await res.json()) as T;
}

/**
 * Hyperliquid market name to something CoinGecko can find. Builder-dex markets ("xyz:TSLA") are
 * stocks and other real-world assets; a "k" prefix ("kPEPE") is the exchange's 1000x unit.
 */
export function marketHint(coin: string): AssetHint {
  if (coin.includes(':')) return { ticker: coin.split(':').pop()!, assetClass: 'stock' };
  const ticker = /^k[A-Z0-9]{2,}$/.test(coin) ? coin.slice(1) : coin;
  return { ticker, assetClass: 'crypto' };
}

const usd = (n: number) =>
  n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(0)}`;

async function assetIdFor(ctx: Ctx, coin: string): Promise<string | null> {
  const alias = `hl:${coin.toLowerCase()}`;
  const known = await ctx.db.query<{ asset_id: string }>('select asset_id from asset_aliases where alias = $1', [alias]);
  if (known.rows[0]) return known.rows[0].asset_id;
  try {
    const asset = await resolveAsset(ctx, marketHint(coin));
    if (!asset) return null;
    await ctx.db.query(
      `insert into asset_aliases (alias, asset_id, kind) values ($1, $2, 'hl_market') on conflict (alias) do nothing`,
      [alias, asset.id],
    );
    return asset.id;
  } catch (err) {
    // The trade is still recorded with its real entry price; the asset link can be filled in later.
    if (err instanceof BudgetExceededError) return null;
    throw err;
  }
}

async function openTrade(
  ctx: Ctx,
  feed: Feed,
  sourceId: string,
  wallet: TrackedWallet,
  pos: Position,
  dex: string,
  preexisting: boolean,
): Promise<void> {
  const now = ctx.now();
  const size = Number(pos.size);
  const direction = size < 0 ? 'short' : 'long';
  const entry = Number(pos.entry_px);
  const notional = Math.abs(Number(pos.position_value));
  const summary = `${wallet.name} ${preexisting ? 'holds' : 'opened'} a ${pos.leverage_value}x ${direction} on ${pos.coin}: ${usd(notional)} at ${entry}.`;
  const item = await upsertItem(
    ctx.db,
    {
      platform: 'hyperliquid',
      externalId: `${wallet.address}:${pos.coin}:${direction}:${now.getTime()}`,
      feedId: feed.id,
      sourceId,
      kind: 'trade',
      text: summary,
      publishedAt: now,
      raw: { ...pos, dex, preexisting },
      extractionStatus: 'skipped',
    },
    now,
  );
  await ctx.db.query(
    `insert into signals (item_id, source_id, type, origin, asset_id, asset_text, asset_hint, direction, thesis,
                          leverage, size_usd, called_at, entry_price, entry_price_at, entry_granularity,
                          outcome, pricing_status)
     values ($1, $2, 'call', 'trade', $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $10, 'live', 'open', 'priced')`,
    [
      item.id,
      sourceId,
      await assetIdFor(ctx, pos.coin),
      pos.coin,
      // A position that was already open when tracking began: its real open time is unknown.
      JSON.stringify({ coin: pos.coin, dex, marginMode: pos.leverage_type, preexisting }),
      direction,
      summary,
      pos.leverage_value,
      notional,
      now.toISOString(),
      entry,
    ],
  );
}

async function updateTrade(ctx: Ctx, signal: OpenSignal, pos: Position): Promise<void> {
  const size = Math.abs(Number(pos.size));
  const notional = Math.abs(Number(pos.position_value));
  const entry = Number(pos.entry_px);
  const price = size > 0 ? notional / size : entry;
  const ret = callReturn(signal.direction, entry, price);
  // Adding to a position moves its average entry, so the entry is refreshed on every poll.
  await ctx.db.query(`update signals set entry_price = $2, size_usd = $3, leverage = $4, return_pct = $5 where id = $1`, [
    signal.id,
    entry,
    notional,
    pos.leverage_value,
    ret,
  ]);
  await ctx.db.query(
    `insert into signal_marks (signal_id, horizon, price, return_pct, marked_at) values ($1, 'latest', $2, $3, $4)
     on conflict (signal_id, horizon) do update
       set price = excluded.price, return_pct = excluded.return_pct, marked_at = excluded.marked_at`,
    [signal.id, price, ret, ctx.now().toISOString()],
  );
}

async function closeTrade(
  ctx: Ctx,
  wallet: TrackedWallet,
  signal: OpenSignal,
  refs: { feedId: string; runId: string },
  spent: { credits: number; requests: number },
): Promise<void> {
  const now = ctx.now();
  let exit = signal.last_price ?? signal.entry_price;
  let entry = signal.entry_price;
  let closedAt = now;
  let pnl: number | null = null;
  let exact = false;
  try {
    const res = await hdGet<{ data?: CompletedTrade[] }>(
      ctx,
      'completed_trades',
      `/v1/accounts/${wallet.address}/completed-trades`,
      { coin: signal.coin, side: signal.direction, limit: '1', sort: 'close_time', order: 'desc' },
      CLOSED_TRADE_RESERVE,
      refs,
      spent,
    );
    const trade = res.data?.[0];
    // Only accept the round trip that closed after we first saw this position.
    if (trade && trade.close_time >= new Date(signal.called_at).getTime() - 60_000) {
      exit = Number(trade.exit_px);
      entry = Number(trade.entry_px);
      closedAt = new Date(trade.close_time);
      pnl = Number(trade.net_pnl);
      exact = true;
    }
  } catch (err) {
    // Over budget or not indexed yet: close on the last price we saw rather than leave it open.
    if (!(err instanceof Blocked)) ctx.log('completed trade lookup failed', { wallet: wallet.name, coin: signal.coin });
  }
  const ret = callReturn(signal.direction, entry, exit);
  const won = pnl !== null ? pnl > 0 : ret > 0;
  await ctx.db.query(
    `update signals
        set outcome = $2, return_pct = $3, exit_price = $4, realized_pnl_usd = $5, resolved_at = $6, entry_price = $7,
            asset_hint = asset_hint || $8::jsonb
      where id = $1`,
    [signal.id, won ? 'hit' : 'miss', ret, exit, pnl, closedAt.toISOString(), entry, JSON.stringify({ exitExact: exact })],
  );
}

/**
 * The trader's public face: their X handle, link and profile picture when the wallet names one.
 * The picture is taken from the X account the list already tracks; for a handle outside the list,
 * whatever picture `avatars:sync` stored is kept, since the upsert would otherwise clear it.
 */
async function traderProfile(ctx: Ctx, wallet: TrackedWallet): Promise<{ handle?: string; url?: string; avatarUrl?: string; meta: Record<string, unknown> }> {
  const meta: Record<string, unknown> = { network: 'hyperliquid' };
  const { rows } = await ctx.db.query<{ x_avatar: string | null; x_id: string | null; own: string | null }>(
    `select (select avatar_url from sources where kind = 'x_account' and lower(handle) = lower($2) limit 1) as x_avatar,
            (select id from sources where kind = 'x_account' and lower(handle) = lower($2) limit 1) as x_id,
            (select avatar_url from sources where kind = 'trader' and external_id = $1) as own`,
    [wallet.address, wallet.x ?? ''],
  );
  const found = rows[0];
  if (!wallet.x) return { avatarUrl: found?.own ?? undefined, meta };
  if (found?.x_id) meta.xSourceId = found.x_id;
  return { handle: wallet.x, url: `https://x.com/${wallet.x}`, avatarUrl: found?.x_avatar ?? found?.own ?? undefined, meta };
}

/**
 * Track wallets on Hyperliquid through the Hyperdash API. Each open position becomes a call with
 * the trader's real direction, leverage and entry; when the position disappears the call is
 * resolved with the real exit and PnL. No LLM is involved.
 */
export async function ingestHyperdash(ctx: Ctx, feed: Feed, runId: string): Promise<IngestResult> {
  const wallets = readWallets(feed.config);
  const dexes = Array.isArray(feed.config.dexes) ? (feed.config.dexes as string[]) : [''];
  const refs = { feedId: feed.id, runId };
  const spent = { credits: 0, requests: 0 };
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const seen = new Set<string>(Array.isArray(cursor.seen) ? (cursor.seen as string[]) : []);
  let fetched = 0;
  let added = 0;
  let denied: BudgetDenied | undefined;

  try {
    for (const wallet of wallets) {
      const sourceId = await upsertSource(ctx.db, { kind: 'trader', externalId: wallet.address, name: wallet.name, ...(await traderProfile(ctx, wallet)) });
      await linkFeedSource(ctx.db, feed.id, sourceId);

      for (const dex of dexes) {
        const key = `${wallet.address}|${dex}`;
        const res = await hdGet<{ data?: Position[] }>(
          ctx,
          'positions',
          `/v1/accounts/${wallet.address}/positions`,
          { dex: dex || undefined },
          POSITIONS_RESERVE,
          refs,
          spent,
        );
        const positions = (res.data ?? []).filter((p) => Number(p.size) !== 0);
        fetched += positions.length;

        const open = await ctx.db.query<OpenSignal>(
          `select s.id, s.asset_hint->>'coin' as coin, s.direction, s.entry_price::float8 as entry_price, s.called_at,
                  (select m.price::float8 from signal_marks m where m.signal_id = s.id and m.horizon = 'latest') as last_price
             from signals s
            where s.source_id = $1 and s.origin = 'trade' and s.outcome = 'open'
              and coalesce(s.asset_hint->>'dex', '') = $2`,
          [sourceId, dex],
        );
        const stillOpen = new Set<string>();
        for (const pos of positions) {
          const direction = Number(pos.size) < 0 ? 'short' : 'long';
          const match = open.rows.find((s) => s.coin === pos.coin && s.direction === direction);
          if (match) {
            stillOpen.add(match.id);
            await updateTrade(ctx, match, pos);
          } else {
            await openTrade(ctx, feed, sourceId, wallet, pos, dex, !seen.has(key));
            added++;
          }
        }
        // Anything we had open that the wallet no longer holds (or holds the other way) has closed.
        for (const signal of open.rows) {
          if (!stillOpen.has(signal.id)) await closeTrade(ctx, wallet, signal, refs, spent);
        }
        seen.add(key);
      }
    }
  } catch (err) {
    if (!(err instanceof Blocked)) {
      cursor.seen = [...seen];
      await ctx.db.query('update feeds set cursor = $2::jsonb where id = $1', [feed.id, JSON.stringify(cursor)]);
      throw err;
    }
    denied = err.denied;
  }

  cursor.seen = [...seen];
  const base = { fetched, added, requests: spent.requests, cost: spent.credits, cursor };
  if (denied && spent.requests === 0) return { status: 'budget_blocked', ...base, denied };
  return { status: 'ok', ...base, meta: denied ? { stoppedEarly: `budget:${denied.reason}` } : {} };
}
