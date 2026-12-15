import { BudgetExceededError, type BudgetDenied } from '@app/core';
import { currentPrices, getAsset, priceAt, priceSeries, type Asset } from '../market/coingecko';
import type { Ctx } from '../types';

const HOUR = 3_600_000;
/** A conditional entry that price never reaches is dropped, unscored, after this long. */
const WAIT_DAYS = 30;
/** A mark CoinGecko has no price for yet is asked for again after this long, not on every pass. */
const MARK_RETRY_MS = HOUR;
/** How far past a mark's moment to look for a price when the market has none near it. */
const GAP_DAYS = 14;

/**
 * The first price at or after a moment, for a market that went quiet around it: thin tokenized
 * stocks can go days without a price. Null when there is none yet.
 */
async function firstPriceAfter(ctx: Ctx, asset: Asset, at: Date, now: Date): Promise<{ price: number; at: Date } | null> {
  const to = new Date(Math.min(at.getTime() + GAP_DAYS * 24 * HOUR, now.getTime()));
  if (to <= at) return null;
  const first = (await priceSeries(ctx, asset, at, to)).find(([t]) => t >= at.getTime());
  return first ? { price: first[1], at: new Date(first[0]) } : null;
}

/** Direction-adjusted return in percent: positive means the call is working. */
export function callReturn(direction: string, entry: number, price: number): number {
  const move = (price / entry - 1) * 100;
  return direction === 'short' ? -move : move;
}

/** First moment a price series reaches a level the author was waiting to enter at. */
export function firstTouch(series: [number, number][], direction: string, level: number): number | null {
  for (const [time, price] of series) {
    if (direction === 'long' ? price <= level : price >= level) return time;
  }
  return null;
}

/**
 * Whether a stated target or stop was reached first. Returns the level that decided the call,
 * or null when neither was touched and the call is judged on where price ended up.
 */
export function firstExit(
  series: [number, number][],
  direction: string,
  target: number | null,
  stop: number | null,
): { outcome: 'hit' | 'miss'; price: number; at: number } | null {
  const long = direction === 'long';
  for (const [at, price] of series) {
    if (stop !== null && (long ? price <= stop : price >= stop)) return { outcome: 'miss', price: stop, at };
    if (target !== null && (long ? price >= target : price <= target)) return { outcome: 'hit', price: target, at };
  }
  return null;
}

interface DueMark {
  id: string;
  asset_id: string;
  direction: string;
  entry_price: number;
  base_at: Date;
  horizon: string;
  seconds: number;
  stated_target: number | null;
  stated_stop: number | null;
  levels_comparable: boolean;
}

interface Waiting {
  id: string;
  asset_id: string;
  direction: string;
  stated_entry: number;
  called_at: Date;
  checked_at: string | null;
}

export interface MarkStats {
  marks: number;
  resolved: number;
  latest: number;
  entered: number;
  expired: number;
  blocked?: BudgetDenied;
}

/**
 * Mark extracted calls to market.
 * - A conditional call waits until price reaches its stated entry, then opens at that level.
 * - An open call is priced 1 hour, 24 hours, 7 days and 30 days after entry, and at its own
 *   horizon, where it resolves. If it stated a target or stop and price reached one first, that
 *   decides it; otherwise it is a hit when the direction-adjusted return is positive.
 * - When the market has no price near a mark's moment, the first price after it is used; when it
 *   has none yet, the mark is asked for again an hour later.
 * - Open calls also get a 'latest' mark from current prices.
 * Trades imported from wallets are resolved by the wallet's real exit instead.
 */
export async function markSignals(ctx: Ctx, limit = 60): Promise<MarkStats> {
  const stats: MarkStats = { marks: 0, resolved: 0, latest: 0, entered: 0, expired: 0 };
  const now = ctx.now();
  const assets = new Map<string, Asset | null>();
  const assetOf = async (id: string) => {
    if (!assets.has(id)) assets.set(id, await getAsset(ctx.db, id));
    return assets.get(id) ?? null;
  };

  try {
    // Conditional entries: has price reached the level since we last looked?
    const waiting = await ctx.db.query<Waiting>(
      `select id, asset_id, direction, stated_entry::float8 as stated_entry, called_at,
              asset_hint->>'entryCheckedAt' as checked_at
         from signals
        where outcome = 'waiting' and asset_id is not null and stated_entry is not null
          and coalesce((asset_hint->>'entryCheckedAt')::timestamptz, 'epoch') < $1::timestamptz - interval '1 hour'
        order by called_at limit $2`,
      [now.toISOString(), limit],
    );
    for (const signal of waiting.rows) {
      const asset = await assetOf(signal.asset_id);
      if (!asset) continue;
      const calledAt = new Date(signal.called_at);
      const deadline = new Date(calledAt.getTime() + WAIT_DAYS * 24 * HOUR);
      const from = signal.checked_at ? new Date(signal.checked_at) : calledAt;
      const to = now < deadline ? now : deadline;
      const series = to > from ? await priceSeries(ctx, asset, from, to) : [];
      const touched = firstTouch(series, signal.direction, signal.stated_entry);
      if (touched !== null) {
        await ctx.db.query(
          `update signals set outcome = 'open', entry_price = stated_entry, entry_price_at = $2, entry_granularity = 'stated'
            where id = $1`,
          [signal.id, new Date(touched).toISOString()],
        );
        stats.entered++;
      } else if (now >= deadline) {
        await ctx.db.query(
          `update signals set outcome = 'unscored', asset_hint = asset_hint || $2::jsonb where id = $1`,
          [signal.id, JSON.stringify({ unscoredReason: 'entry level never reached' })],
        );
        stats.expired++;
      } else {
        await ctx.db.query(`update signals set asset_hint = asset_hint || $2::jsonb where id = $1`, [
          signal.id,
          JSON.stringify({ entryCheckedAt: now.toISOString() }),
        ]);
      }
    }

    const due = await ctx.db.query<DueMark>(
      `select s.id, s.asset_id, s.direction, s.entry_price::float8 as entry_price, b.base_at,
              h.horizon, h.seconds::float8 as seconds,
              s.stated_target::float8 as stated_target, s.stated_stop::float8 as stated_stop,
              coalesce((s.asset_hint->>'levelsComparable')::boolean, true) as levels_comparable
         from signals s
        cross join lateral (select case when s.entry_granularity = 'stated' then s.entry_price_at else s.called_at end as base_at) b
        cross join lateral (values ('1h', 3600), ('24h', 86400), ('7d', 604800), ('30d', 2592000),
                                   ('horizon', s.horizon_seconds)) as h(horizon, seconds)
        where s.origin = 'extracted' and s.type = 'call' and s.entry_price is not null and s.asset_id is not null
          and s.outcome <> 'waiting' and s.direction in ('long', 'short') and h.seconds is not null
          and b.base_at + h.seconds * interval '1 second' <= $1
          and not exists (select 1 from signal_marks m where m.signal_id = s.id and m.horizon = h.horizon)
          and coalesce((s.asset_hint->'markRetryAt'->>h.horizon)::timestamptz, 'epoch') <= $1
        order by b.base_at
        limit $2`,
      [now.toISOString(), limit],
    );
    for (const mark of due.rows) {
      const asset = await assetOf(mark.asset_id);
      if (!asset) continue;
      const base = new Date(mark.base_at);
      const at = new Date(base.getTime() + mark.seconds * 1000);
      const point = (await priceAt(ctx, asset, at)) ?? (await firstPriceAfter(ctx, asset, at, now));
      if (!point) {
        // No price yet: wait before asking again rather than spend a request on it every pass.
        await ctx.db.query(
          `update signals
              set asset_hint = jsonb_set(asset_hint, '{markRetryAt}', coalesce(asset_hint->'markRetryAt', '{}'::jsonb) || jsonb_build_object($2::text, $3::text))
            where id = $1`,
          [mark.id, mark.horizon, new Date(now.getTime() + MARK_RETRY_MS).toISOString()],
        );
        continue;
      }
      const ret = callReturn(mark.direction, mark.entry_price, point.price);
      await ctx.db.query(
        `insert into signal_marks (signal_id, horizon, price, return_pct, marked_at) values ($1, $2, $3, $4, $5)
         on conflict (signal_id, horizon) do nothing`,
        [mark.id, mark.horizon, point.price, ret, point.at.toISOString()],
      );
      stats.marks++;
      if (mark.horizon !== 'horizon') continue;

      let outcome: 'hit' | 'miss' = ret > 0 ? 'hit' : 'miss';
      let finalReturn = ret;
      let resolvedAt = point.at;
      let decidedBy = 'horizon';
      const hasLevels = mark.levels_comparable && (mark.stated_target !== null || mark.stated_stop !== null);
      if (hasLevels) {
        const exit = firstExit(await priceSeries(ctx, asset, base, at), mark.direction, mark.stated_target, mark.stated_stop);
        if (exit) {
          outcome = exit.outcome;
          finalReturn = callReturn(mark.direction, mark.entry_price, exit.price);
          resolvedAt = new Date(exit.at);
          decidedBy = exit.outcome === 'hit' ? 'target' : 'stop';
        }
      }
      await ctx.db.query(
        `update signals set outcome = $2, return_pct = $3, resolved_at = $4, asset_hint = asset_hint || $5::jsonb
          where id = $1 and outcome = 'open'`,
        [mark.id, outcome, finalReturn, resolvedAt.toISOString(), JSON.stringify({ decidedBy })],
      );
      stats.resolved++;
    }

    const open = await ctx.db.query<{ id: string; asset_id: string; direction: string; entry_price: number }>(
      `select id, asset_id, direction, entry_price::float8 as entry_price from signals
        where origin = 'extracted' and outcome = 'open' and asset_id is not null and entry_price is not null`,
    );
    const openAssets: Asset[] = [];
    for (const id of new Set(open.rows.map((r) => r.asset_id))) {
      const asset = await assetOf(id);
      if (asset) openAssets.push(asset);
    }
    const prices = openAssets.length > 0 ? await currentPrices(ctx, openAssets) : new Map<string, number>();
    for (const signal of open.rows) {
      const price = prices.get(signal.asset_id);
      if (price === undefined) continue;
      const ret = callReturn(signal.direction, signal.entry_price, price);
      await ctx.db.query(
        `insert into signal_marks (signal_id, horizon, price, return_pct, marked_at) values ($1, 'latest', $2, $3, $4)
         on conflict (signal_id, horizon) do update
           set price = excluded.price, return_pct = excluded.return_pct, marked_at = excluded.marked_at`,
        [signal.id, price, ret, now.toISOString()],
      );
      await ctx.db.query(`update signals set return_pct = $2 where id = $1`, [signal.id, ret]);
      stats.latest++;
    }
  } catch (err) {
    if (!(err instanceof BudgetExceededError)) throw err;
    stats.blocked = err.denied;
  }
  return stats;
}
