import "server-only";
import { query } from "./db";
import { isAdmin, ownerOf, type Viewer } from "./viewer";

/**
 * Limits on what people who sign up can spend on Claude. Reading sources and asking questions draw
 * on one Claude budget, so without a limit a few busy accounts could use up the day and stop the
 * feed from being read. Two limits apply to members (the admin, and the owner of an install
 * without sign-in, are not limited):
 * - each member may ask RESEARCH_DAILY_QUESTIONS questions a day (UTC), 20 by default;
 * - all members together may spend MEMBER_AI_SHARE of the day's Claude limit (half by default),
 *   on research and holdings briefs. The rest is kept for reading sources.
 */

/** Operations paid for on a member's behalf, as the spend ledger names them. */
const MEMBER_OPERATIONS = ["research", "brief_holdings"];

function dailyQuestions(): number {
  const n = Number(process.env.RESEARCH_DAILY_QUESTIONS ?? 20);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 20;
}

function memberShare(): number {
  const n = Number(process.env.MEMBER_AI_SHARE ?? 0.5);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.5;
}

export interface QuestionAllowance {
  /** Null when not limited. */
  limit: number | null;
  used: number;
  left: number | null;
}

/** How many questions the viewer may still ask today. */
export async function questionAllowance(v: Viewer): Promise<QuestionAllowance> {
  if (isAdmin(v)) return { limit: null, used: 0, left: null };
  const limit = dailyQuestions();
  const [row] = await query<{ n: number }>(
    `select count(*)::int as n from research_messages
      where user_id is not distinct from $1 and role = 'user'
        and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [ownerOf(v)],
  );
  const used = row?.n ?? 0;
  return { limit, used, left: Math.max(0, limit - used) };
}

/** Whether the viewer has now asked more than their day allows: checked after a question is recorded. */
export async function overAllowance(v: Viewer): Promise<boolean> {
  const allowance = await questionAllowance(v);
  return allowance.limit !== null && allowance.used > allowance.limit;
}

/** Whether members' share of today's Claude budget has room left. The admin always has room. */
export async function memberAiOpen(v: Viewer): Promise<boolean> {
  if (isAdmin(v)) return true;
  const [row] = await query<{ spent: number; limit: number | null }>(
    `select coalesce(sum(case when l.status = 'settled' then l.cost when l.status = 'reserved' then l.estimated_cost else 0 end), 0)::float8 as spent,
            (select daily_limit::float8 from budgets where provider = 'anthropic') as limit
       from usage_ledger l
      where l.provider = 'anthropic' and l.operation = any($1::text[])
        and l.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [MEMBER_OPERATIONS],
  );
  if (!row?.limit) return true;
  return row.spent < row.limit * memberShare();
}

/** Why a member cannot ask now, or null when they can. */
export async function researchBlocked(v: Viewer): Promise<string | null> {
  const allowance = await questionAllowance(v);
  if (allowance.left === 0) return `You have asked your ${allowance.limit} questions for today. More open at midnight UTC.`;
  if (!(await memberAiOpen(v))) return "Research is busy today and has reached its share of the day's budget. Try again tomorrow.";
  return null;
}
