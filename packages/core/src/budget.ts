import type { Db, Queryable } from './db';

export type Provider = 'x' | 'anthropic' | 'coingecko' | 'hyperdash';

export interface LedgerRefs {
  feedId?: string;
  runId?: string;
  itemId?: string;
}

export interface Reservation {
  id: string;
  provider: Provider;
  estimated: number;
}

export interface BudgetDenied {
  ok: false;
  provider: Provider;
  /** Which limit stopped the spend. 'unconfigured' and 'disabled' block everything. */
  reason: 'daily' | 'monthly' | 'disabled' | 'unconfigured';
  spent: number;
  limit: number;
  /** When the blocking limit resets. */
  resetsAt: Date;
}

export type ReserveResult = { ok: true; reservation: Reservation } | BudgetDenied;

export interface BudgetStatus {
  provider: Provider;
  unit: 'usd' | 'credits';
  enabled: boolean;
  dailyLimit: number;
  monthlyLimit: number;
  cycleStartDay: number;
  spentToday: number;
  spentThisCycle: number;
  dayResetsAt: Date;
  cycleResetsAt: Date;
}

interface BudgetRow {
  provider: Provider;
  unit: 'usd' | 'credits';
  enabled: boolean;
  daily_limit: number;
  monthly_limit: number;
  cycle_start_day: number;
}

const EPSILON = 1e-9;

/** UTC day and billing-cycle boundaries around `now`. */
export function periodBounds(now: Date, cycleStartDay: number) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const dayStart = new Date(Date.UTC(y, m, d));
  const nextDay = new Date(Date.UTC(y, m, d + 1));
  const startsThisMonth = d >= cycleStartDay;
  const cycleStart = new Date(Date.UTC(y, startsThisMonth ? m : m - 1, cycleStartDay));
  const nextCycle = new Date(Date.UTC(y, startsThisMonth ? m + 1 : m, cycleStartDay));
  return { dayStart, nextDay, cycleStart, nextCycle };
}

const BUDGET_COLUMNS =
  'provider, unit, enabled, daily_limit::float8 as daily_limit, monthly_limit::float8 as monthly_limit, cycle_start_day';

async function spent(q: Queryable, provider: Provider, dayStart: Date, cycleStart: Date) {
  const { rows } = await q.query<{ daily: number; cycle: number }>(
    `select coalesce(sum(cost) filter (where created_at >= $2), 0)::float8 as daily,
            coalesce(sum(cost), 0)::float8 as cycle
       from usage_ledger
      where provider = $1 and status <> 'released' and created_at >= $3`,
    [provider, dayStart.toISOString(), cycleStart.toISOString()],
  );
  return rows[0] ?? { daily: 0, cycle: 0 };
}

/**
 * Hold `estimated` (the worst-case cost of the call about to be made) against the provider's
 * daily ceiling and monthly cap. Refuses if either would be exceeded. The budget row is locked
 * for the check, so concurrent workers cannot both squeeze under the limit.
 */
export async function reserve(
  db: Db,
  provider: Provider,
  operation: string,
  estimated: number,
  refs: LedgerRefs = {},
  meta: Record<string, unknown> = {},
  now: Date = new Date(),
): Promise<ReserveResult> {
  return db.tx(async (q) => {
    const { rows } = await q.query<BudgetRow>(
      `select ${BUDGET_COLUMNS} from budgets where provider = $1 for update`,
      [provider],
    );
    const budget = rows[0];
    if (!budget || !budget.enabled) {
      const { nextDay } = periodBounds(now, 1);
      return {
        ok: false,
        provider,
        reason: budget ? 'disabled' : 'unconfigured',
        spent: 0,
        limit: 0,
        resetsAt: nextDay,
      };
    }
    const bounds = periodBounds(now, budget.cycle_start_day);
    const used = await spent(q, provider, bounds.dayStart, bounds.cycleStart);
    if (used.cycle + estimated > budget.monthly_limit + EPSILON) {
      return {
        ok: false,
        provider,
        reason: 'monthly',
        spent: used.cycle,
        limit: budget.monthly_limit,
        resetsAt: bounds.nextCycle,
      };
    }
    if (used.daily + estimated > budget.daily_limit + EPSILON) {
      return {
        ok: false,
        provider,
        reason: 'daily',
        spent: used.daily,
        limit: budget.daily_limit,
        resetsAt: bounds.nextDay,
      };
    }
    const inserted = await q.query<{ id: string }>(
      `insert into usage_ledger (provider, operation, status, estimated_cost, cost, feed_id, run_id, item_id, meta, created_at)
       values ($1, $2, 'reserved', $3, $3, $4, $5, $6, $7::jsonb, $8)
       returning id::text as id`,
      [
        provider,
        operation,
        estimated,
        refs.feedId ?? null,
        refs.runId ?? null,
        refs.itemId ?? null,
        JSON.stringify(meta),
        now.toISOString(),
      ],
    );
    return { ok: true, reservation: { id: inserted.rows[0]!.id, provider, estimated } };
  });
}

/** Replace a reservation's worst-case cost with what the call actually cost. */
export async function settle(
  db: Queryable,
  reservation: Reservation,
  actualCost: number,
  meta: Record<string, unknown> = {},
): Promise<void> {
  await db.query(
    `update usage_ledger
        set status = 'settled', cost = $2, settled_at = now(), meta = meta || $3::jsonb
      where id = $1::bigint`,
    [reservation.id, actualCost, JSON.stringify(meta)],
  );
}

/** Drop a reservation for a call that never reached the provider or was not billed. */
export async function release(db: Queryable, reservation: Reservation, reason: string): Promise<void> {
  await db.query(
    `update usage_ledger
        set status = 'released', cost = 0, settled_at = now(), meta = meta || $2::jsonb
      where id = $1::bigint`,
    [reservation.id, JSON.stringify({ released: reason })],
  );
}

/**
 * For calls with a fixed, known price (one CoinGecko credit per request): check the limits and
 * record the cost in one step. Returns the denial if the budget cannot cover it.
 */
export async function charge(
  db: Db,
  provider: Provider,
  operation: string,
  cost: number,
  refs: LedgerRefs = {},
  meta: Record<string, unknown> = {},
  now: Date = new Date(),
): Promise<BudgetDenied | null> {
  const held = await reserve(db, provider, operation, cost, refs, meta, now);
  if (!held.ok) return held;
  await settle(db, held.reservation, cost);
  return null;
}

/**
 * The totals a quick charge checks against: read from the database at most every 30 seconds per
 * process, plus what this process has charged since. Keyed by connection, so tests stay apart.
 */
interface Totals {
  at: number;
  dayStart: number;
  budget: BudgetRow | null;
  daily: number;
  cycle: number;
  added: number;
}
const TOTALS_MS = 30_000;
const totals = new WeakMap<object, Map<Provider, Promise<Totals>>>();

async function currentTotals(db: Queryable, provider: Provider, now: Date): Promise<Totals> {
  let byProvider = totals.get(db);
  if (!byProvider) totals.set(db, (byProvider = new Map()));
  const known = byProvider.get(provider);
  if (known) {
    const t = await known;
    const dayStart = periodBounds(now, t.budget?.cycle_start_day ?? 1).dayStart.getTime();
    if (now.getTime() - t.at < TOTALS_MS && t.dayStart === dayStart) return t;
  }
  const fresh = (async (): Promise<Totals> => {
    const { rows } = await db.query<BudgetRow>(`select ${BUDGET_COLUMNS} from budgets where provider = $1`, [provider]);
    const budget = rows[0] ?? null;
    const bounds = periodBounds(now, budget?.cycle_start_day ?? 1);
    const used = budget ? await spent(db, provider, bounds.dayStart, bounds.cycleStart) : { daily: 0, cycle: 0 };
    return { at: now.getTime(), dayStart: bounds.dayStart.getTime(), budget, daily: used.daily, cycle: used.cycle, added: 0 };
  })();
  byProvider.set(provider, fresh);
  try {
    return await fresh;
  } catch (err) {
    byProvider.delete(provider);
    throw err;
  }
}

/**
 * `charge` for small, frequent, fixed-price calls (CoinGecko credits): one insert and no lock, so
 * many calls can run at once instead of queueing behind each other. The limits are checked against
 * totals at most 30 seconds old, so several processes together can overshoot by what they spend in
 * those 30 seconds; fine for credits, not for anything costly (use `reserve` for those).
 */
export async function chargeQuick(
  db: Queryable,
  provider: Provider,
  operation: string,
  cost: number,
  refs: LedgerRefs = {},
  meta: Record<string, unknown> = {},
  now: Date = new Date(),
): Promise<BudgetDenied | null> {
  const t = await currentTotals(db, provider, now);
  const budget = t.budget;
  if (!budget || !budget.enabled) {
    return { ok: false, provider, reason: budget ? 'disabled' : 'unconfigured', spent: 0, limit: 0, resetsAt: periodBounds(now, 1).nextDay };
  }
  const bounds = periodBounds(now, budget.cycle_start_day);
  if (t.cycle + t.added + cost > budget.monthly_limit + EPSILON) {
    return { ok: false, provider, reason: 'monthly', spent: t.cycle + t.added, limit: budget.monthly_limit, resetsAt: bounds.nextCycle };
  }
  if (t.daily + t.added + cost > budget.daily_limit + EPSILON) {
    return { ok: false, provider, reason: 'daily', spent: t.daily + t.added, limit: budget.daily_limit, resetsAt: bounds.nextDay };
  }
  t.added += cost;
  await db.query(
    `insert into usage_ledger (provider, operation, status, estimated_cost, cost, feed_id, run_id, item_id, meta, created_at, settled_at)
     values ($1, $2, 'settled', $3, $3, $4, $5, $6, $7::jsonb, $8, $8)`,
    [provider, operation, cost, refs.feedId ?? null, refs.runId ?? null, refs.itemId ?? null, JSON.stringify(meta), now.toISOString()],
  );
  return null;
}

export class BudgetExceededError extends Error {
  constructor(public denied: BudgetDenied) {
    super(`${denied.provider} budget reached (${denied.reason}): ${denied.spent} of ${denied.limit}`);
  }
}

export async function getBudgetStatus(db: Queryable, now: Date = new Date()): Promise<BudgetStatus[]> {
  const { rows } = await db.query<BudgetRow>(`select ${BUDGET_COLUMNS} from budgets order by provider`);
  const out: BudgetStatus[] = [];
  for (const b of rows) {
    const bounds = periodBounds(now, b.cycle_start_day);
    const used = await spent(db, b.provider, bounds.dayStart, bounds.cycleStart);
    out.push({
      provider: b.provider,
      unit: b.unit,
      enabled: b.enabled,
      dailyLimit: b.daily_limit,
      monthlyLimit: b.monthly_limit,
      cycleStartDay: b.cycle_start_day,
      spentToday: used.daily,
      spentThisCycle: used.cycle,
      dayResetsAt: bounds.nextDay,
      cycleResetsAt: bounds.nextCycle,
    });
  }
  return out;
}

export interface BudgetPatch {
  dailyLimit?: number;
  monthlyLimit?: number;
  cycleStartDay?: number;
  enabled?: boolean;
}

/** Change a provider's limits, then wake any feed that was parked waiting on a budget reset. */
export async function setBudget(
  db: Queryable,
  provider: Provider,
  patch: BudgetPatch,
  now: Date = new Date(),
): Promise<void> {
  const { rows } = await db.query(
    `update budgets
        set daily_limit = coalesce($2, daily_limit),
            monthly_limit = coalesce($3, monthly_limit),
            cycle_start_day = coalesce($4, cycle_start_day),
            enabled = coalesce($5, enabled),
            updated_at = $6
      where provider = $1
      returning provider`,
    [
      provider,
      patch.dailyLimit ?? null,
      patch.monthlyLimit ?? null,
      patch.cycleStartDay ?? null,
      patch.enabled ?? null,
      now.toISOString(),
    ],
  );
  if (rows.length === 0) throw new Error(`No budget row for provider "${provider}"`);
  // New limits apply at once to quick charges in this process.
  totals.get(db)?.delete(provider);
  await db.query(`update feeds set next_poll_at = $1 where last_error like 'budget:%'`, [now.toISOString()]);
}
