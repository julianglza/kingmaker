import { BudgetExceededError } from '@app/core';
import { currentPrices, getAsset, type Asset } from './market/coingecko';
import type { Ctx } from './types';

interface AlertRow {
  id: string;
  user_id: string | null;
  kind: 'price_cross' | 'pct_move' | 'new_call' | 'source_post' | 'call_resolved';
  asset_id: string | null;
  source_id: string | null;
  rule: { direction?: 'above' | 'below'; price?: number; percent?: number; checkedAt?: string; lastPrice?: number };
  created_at: Date;
}

async function fire(ctx: Ctx, alert: AlertRow, payload: { title: string; detail?: string; signalId?: string }) {
  await ctx.db.query(
    `insert into alert_events (alert_id, user_id, signal_id, payload, triggered_at) values ($1, $2, $3, $4::jsonb, $5)`,
    [alert.id, alert.user_id, payload.signalId ?? null, JSON.stringify(payload), ctx.now().toISOString()],
  );
  await ctx.db.query(`update alerts set last_triggered_at = $2 where id = $1`, [alert.id, ctx.now().toISOString()]);
}

const fmt = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 5 })}`;

/**
 * Check every enabled alert once.
 * - price_cross fires once when price moves through the level, then switches itself off.
 * - pct_move fires when price has moved the given percent since the alert last fired or was set.
 * - new_call and source_post fire for each new signal matching the asset or source.
 * - call_resolved fires when a tracked call resolves as a hit or miss.
 */
export async function evaluateAlerts(ctx: Ctx): Promise<{ fired: number }> {
  const now = ctx.now();
  const { rows: alerts } = await ctx.db.query<AlertRow>(
    `select id, user_id, kind, asset_id, source_id, rule, created_at from alerts where enabled order by created_at`,
  );
  let fired = 0;

  const priced = alerts.filter((a) => (a.kind === 'price_cross' || a.kind === 'pct_move') && a.asset_id);
  const assets = new Map<string, Asset>();
  for (const id of new Set(priced.map((a) => a.asset_id!))) {
    const asset = await getAsset(ctx.db, id);
    if (asset) assets.set(id, asset);
  }
  let prices = new Map<string, number>();
  if (assets.size > 0) {
    try {
      prices = await currentPrices(ctx, [...assets.values()]);
    } catch (err) {
      if (!(err instanceof BudgetExceededError)) throw err;
    }
  }

  for (const alert of alerts) {
    const since = alert.rule.checkedAt ?? new Date(alert.created_at).toISOString();
    if (alert.kind === 'price_cross' || alert.kind === 'pct_move') {
      const asset = alert.asset_id ? assets.get(alert.asset_id) : undefined;
      const price = alert.asset_id ? prices.get(alert.asset_id) : undefined;
      if (!asset || price === undefined) continue;
      if (alert.kind === 'price_cross' && alert.rule.price) {
        const crossed = alert.rule.direction === 'below' ? price <= alert.rule.price : price >= alert.rule.price;
        if (crossed) {
          await fire(ctx, alert, { title: `${asset.symbol} ${alert.rule.direction === 'below' ? 'fell below' : 'rose above'} ${fmt(alert.rule.price)}`, detail: `Now ${fmt(price)}.` });
          await ctx.db.query(`update alerts set enabled = false where id = $1`, [alert.id]);
          fired++;
        }
      } else if (alert.kind === 'pct_move' && alert.rule.percent) {
        const base = alert.rule.lastPrice;
        if (base === undefined) {
          await ctx.db.query(`update alerts set rule = rule || $2::jsonb where id = $1`, [alert.id, JSON.stringify({ lastPrice: price })]);
          continue;
        }
        const move = (price / base - 1) * 100;
        if (Math.abs(move) >= alert.rule.percent) {
          await fire(ctx, alert, { title: `${asset.symbol} moved ${move > 0 ? '+' : ''}${move.toFixed(1)}%`, detail: `From ${fmt(base)} to ${fmt(price)}.` });
          await ctx.db.query(`update alerts set rule = rule || $2::jsonb where id = $1`, [alert.id, JSON.stringify({ lastPrice: price })]);
          fired++;
        }
      }
      continue;
    }

    if (alert.kind === 'new_call' || alert.kind === 'source_post') {
      const { rows } = await ctx.db.query<{ id: string; thesis: string; direction: string | null; symbol: string | null; who: string }>(
        `select s.id, coalesce(s.headline, s.thesis) as thesis, s.direction, coalesce(a.symbol, s.asset_text) as symbol, coalesce(p.name, src.name) as who
           from signals s join sources src on src.id = s.source_id
           left join sources p on p.id = s.speaker_source_id left join assets a on a.id = s.asset_id
          where s.created_at > $1 and s.status = 'active'
            and ($2::uuid is null or s.asset_id = $2)
            and ($3::uuid is null or s.source_id = $3 or s.speaker_source_id = $3)
            and ($4 or s.type = 'call')
          order by s.created_at limit 20`,
        [since, alert.asset_id, alert.source_id, alert.kind === 'source_post'],
      );
      for (const s of rows) {
        await fire(ctx, alert, { title: `${s.who}: ${s.direction && s.direction !== 'neutral' ? `${s.direction} ` : ''}${s.symbol ?? 'new take'}`, detail: s.thesis, signalId: s.id });
        fired++;
      }
    } else if (alert.kind === 'call_resolved') {
      const { rows } = await ctx.db.query<{ id: string; outcome: string; return_pct: number | null; symbol: string | null; who: string }>(
        `select s.id, s.outcome, s.return_pct::float8 as return_pct, coalesce(a.symbol, s.asset_text) as symbol, coalesce(p.name, src.name) as who
           from signals s join sources src on src.id = s.source_id
           left join sources p on p.id = s.speaker_source_id left join assets a on a.id = s.asset_id
          where s.resolved_at > $1 and s.outcome in ('hit', 'miss')
            and ($2::uuid is null or s.asset_id = $2)
            and ($3::uuid is null or s.source_id = $3 or s.speaker_source_id = $3)
          order by s.resolved_at limit 20`,
        [since, alert.asset_id, alert.source_id],
      );
      for (const s of rows) {
        await fire(ctx, alert, { title: `${s.who}'s ${s.symbol ?? ''} call was a ${s.outcome}`, detail: s.return_pct === null ? undefined : `${s.return_pct > 0 ? '+' : ''}${s.return_pct.toFixed(1)}%`, signalId: s.id });
        fired++;
      }
    }
    await ctx.db.query(`update alerts set rule = rule || $2::jsonb where id = $1`, [alert.id, JSON.stringify({ checkedAt: now.toISOString() })]);
  }
  return { fired };
}
