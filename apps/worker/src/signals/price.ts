import { BudgetExceededError, type BudgetDenied } from '@app/core';
import { getAsset, priceAt, resolveAsset, type AssetHint } from '../market/coingecko';
import type { Ctx } from '../types';

const MAX_ATTEMPTS = 3;

interface PendingSignal {
  id: string;
  type: 'call' | 'take';
  direction: string | null;
  asset_id: string | null;
  asset_hint: AssetHint;
  called_at: Date;
  pricing_attempts: number;
  entry_type: 'market' | 'conditional';
  stated_entry: number | null;
  stated_target: number | null;
  stated_stop: number | null;
}

/**
 * Whether a level the source stated is in the same units as the price we track. A proxy such as
 * a tokenized ETF can trade at a fraction of the underlying, which makes stated levels unusable.
 */
export function comparable(level: number | null, price: number): level is number {
  return level !== null && level > 0 && level / price > 1 / 3 && level / price < 3;
}

export interface PriceStats {
  priced: number;
  unresolved: number;
  unpriced: number;
  errors: number;
  blocked?: BudgetDenied;
}

/**
 * Give each new signal its asset and the price at the time of the call. A call that gets both
 * becomes 'open' and is marked to market from then on.
 */
export async function priceSignals(ctx: Ctx, limit = 40): Promise<PriceStats> {
  const stats: PriceStats = { priced: 0, unresolved: 0, unpriced: 0, errors: 0 };
  const { rows } = await ctx.db.query<PendingSignal>(
    `select id, type, direction, asset_id, asset_hint, called_at, pricing_attempts, entry_type,
            stated_entry::float8 as stated_entry, stated_target::float8 as stated_target, stated_stop::float8 as stated_stop
       from signals where pricing_status = 'pending' order by created_at limit $1`,
    [limit],
  );
  for (const signal of rows) {
    try {
      const asset = signal.asset_id ? await getAsset(ctx.db, signal.asset_id) : await resolveAsset(ctx, signal.asset_hint);
      if (!asset) {
        await ctx.db.query(`update signals set pricing_status = 'unresolved' where id = $1`, [signal.id]);
        stats.unresolved++;
        continue;
      }
      const point = await priceAt(ctx, asset, new Date(signal.called_at));
      if (!point) {
        await ctx.db.query(`update signals set asset_id = $2, pricing_status = 'unpriced' where id = $1`, [
          signal.id,
          asset.id,
        ]);
        stats.unpriced++;
        continue;
      }
      const scored = signal.type === 'call' && (signal.direction === 'long' || signal.direction === 'short');
      const stated = [signal.stated_entry, signal.stated_target, signal.stated_stop].filter((l) => l !== null);
      const levelsComparable = stated.every((l) => comparable(l, point.price));
      let outcome: 'open' | 'waiting' | 'unscored' | null = scored ? 'open' : null;
      let reason: string | null = null;
      if (scored && signal.entry_type === 'conditional') {
        const level = signal.stated_entry;
        if (!comparable(level, point.price)) {
          // No usable level to wait for, so there is nothing fair to score.
          outcome = 'unscored';
          reason = level === null ? 'conditional entry without a level' : 'stated level not comparable to tracked price';
        } else {
          const reached = signal.direction === 'long' ? point.price <= level : point.price >= level;
          // Already through the level when they said it: they could enter at market.
          outcome = reached ? 'open' : 'waiting';
        }
      }
      await ctx.db.query(
        `update signals
            set asset_id = $2, entry_price = $3, entry_price_at = $4, entry_granularity = $5,
                pricing_status = 'priced', outcome = coalesce($6, outcome),
                asset_hint = asset_hint || $7::jsonb
          where id = $1`,
        [
          signal.id,
          asset.id,
          // A waiting call has no entry yet; the price when it was said is kept for reference.
          outcome === 'waiting' ? null : point.price,
          outcome === 'waiting' ? null : point.at.toISOString(),
          outcome === 'waiting' ? null : point.granularity,
          outcome,
          JSON.stringify({
            referencePrice: point.price,
            ...(stated.length > 0 ? { levelsComparable } : {}),
            ...(reason ? { unscoredReason: reason } : {}),
          }),
        ],
      );
      stats.priced++;
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        stats.blocked = err.denied;
        break;
      }
      stats.errors++;
      const attempts = signal.pricing_attempts + 1;
      await ctx.db.query(
        `update signals set pricing_attempts = $2, pricing_status = $3 where id = $1`,
        [signal.id, attempts, attempts >= MAX_ATTEMPTS ? 'unpriced' : 'pending'],
      );
      ctx.log('pricing failed', { signal: signal.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return stats;
}
