import { evaluateAlerts } from './alerts';
import { briefIfDue } from './brief';
import { draftCasts } from './extract/cast';
import { extractPending } from './extract/extract';
import { readPosts } from './extract/read';
import { syncSourcePictures } from './avatars';
import { processTranscripts } from './ingest/transcripts';
import { keepXPostsFresh } from './ingest/x-fresh';
import { claimDueFeed, listEnabledFeeds, runFeed } from './runner';
import { markSignals } from './signals/mark';
import { priceSignals } from './signals/price';
import type { Ctx } from './types';

export const REFRESH_KEY = 'refresh';
/** A run that has not reported for this long is taken to have died, and another may start. */
export const REFRESH_STALE_MS = 6 * 60_000;

export type RefreshStep = 'sources' | 'transcripts' | 'reading' | 'pricing' | 'marking' | 'brief' | 'done';

export interface RefreshState {
  status: 'running' | 'done' | 'failed';
  step: RefreshStep;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  /** What the run has done so far. Costs are dollars. */
  totals: { posts: number; episodes: number; trades: number; read: number; signals: number; calls: number; priced: number; xCost: number; claudeCost: number };
  /** Plain sentences about anything that stopped short, such as a spend limit. */
  notes: string[];
  /** Started by the app's automatic schedule, which only fetches the feeds that are due. */
  auto?: boolean;
  error?: string;
}

async function save(ctx: Ctx, state: RefreshState): Promise<void> {
  state.updatedAt = ctx.now().toISOString();
  await ctx.db.query(
    `insert into app_settings (key, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [REFRESH_KEY, JSON.stringify(state)],
  );
}

export async function readRefresh(ctx: Ctx): Promise<RefreshState | null> {
  const { rows } = await ctx.db.query<{ value: RefreshState }>('select value from app_settings where key = $1', [REFRESH_KEY]);
  return rows[0]?.value ?? null;
}

const limitNote = (what: string, blocked: { reason?: string } | undefined) => `${what} stopped at the ${blocked?.reason === 'monthly' ? 'monthly' : 'daily'} spend limit.`;

/**
 * One full pass: poll sources, fetch waiting transcripts, read what is new, price it and mark open
 * calls. Started by hand it polls every source now; started by the app's automatic schedule
 * (`due`) it polls only the feeds whose own interval has passed, so how often a paid source is
 * read is set per feed, not by how often the app asks. Progress is written to app_settings after
 * every step so the app can show it. Every paid request goes through the same spend limits as the
 * worker's, and a limit ends that step with a note, not the run. The day's brief is written by the
 * first run after BRIEF_HOUR_UTC, so it stays current while the app is open even with no worker running.
 */
export async function refresh(ctx: Ctx, opts: { due?: boolean } = {}): Promise<RefreshState> {
  const current = await readRefresh(ctx);
  if (current?.status === 'running' && ctx.now().getTime() - new Date(current.updatedAt).getTime() < REFRESH_STALE_MS) return current;

  const state: RefreshState = {
    status: 'running',
    step: 'sources',
    startedAt: ctx.now().toISOString(),
    updatedAt: ctx.now().toISOString(),
    totals: { posts: 0, episodes: 0, trades: 0, read: 0, signals: 0, calls: 0, priced: 0, xCost: 0, claudeCost: 0 },
    notes: [],
    ...(opts.due ? { auto: true } : {}),
  };
  await save(ctx, state);
  // Due feeds are claimed one at a time, like the worker does, so two runs never poll the same feed.
  async function* feeds() {
    if (!opts.due) {
      yield* await listEnabledFeeds(ctx);
      return;
    }
    for (let feed = await claimDueFeed(ctx); feed; feed = await claimDueFeed(ctx)) yield feed;
  }
  try {
    for await (const feed of feeds()) {
      const run = await runFeed(ctx, feed);
      if (feed.kind === 'x_list') {
        state.totals.posts += run.added;
        state.totals.xCost += run.cost;
      } else if (feed.kind === 'hyperdash') state.totals.trades += run.added;
      else state.totals.episodes += run.added;
      if (run.status === 'budget_blocked') state.notes.push(`${feed.name}: fetching stopped at the spend limit.`);
      if (run.status === 'error') state.notes.push(`${feed.name}: could not be fetched${run.error ? ` (${run.error.slice(0, 120)})` : ''}.`);
      await save(ctx, state);
    }

    state.step = 'transcripts';
    await save(ctx, state);
    await processTranscripts(ctx, 10);
    await syncSourcePictures(ctx, { limit: 10 });
    // A new show gets its cast before its episodes are read, so their speakers are named right.
    try {
      const cast = await draftCasts(ctx, { limit: 3 });
      state.totals.claudeCost += cast.cost;
    } catch (err) {
      ctx.log('cast draft failed', { error: err instanceof Error ? err.message : String(err) });
    }

    state.step = 'reading';
    await save(ctx, state);
    // Small passes, so progress is reported often; enough of them for a busy day's posts.
    for (let pass = 0; pass < 30; pass++) {
      const stats = await extractPending(ctx, { postBatches: 2, longItems: 1, lanes: 4 });
      state.totals.read += stats.items;
      state.totals.signals += stats.signals;
      state.totals.calls += stats.calls;
      state.totals.claudeCost += stats.cost;
      await save(ctx, state);
      if (stats.blocked) {
        state.notes.push(limitNote('Reading new posts', stats.blocked));
        break;
      }
      // Say so when posts could not be read at all, instead of finishing as if nothing was new.
      if (stats.stoppedBy) {
        state.notes.push(`New posts were fetched but not read: ${stats.stoppedBy}. They will be read on the next refresh once it is fixed.`);
        break;
      }
      if (stats.items + stats.failed === 0) break;
    }

    // Our read of the new X posts: one small request per ten posts.
    const read = await readPosts(ctx, { days: 2, limit: 60 });
    state.totals.claudeCost += read.cost;
    if (read.blocked) state.notes.push(limitNote('Reading posts', read.blocked as Parameters<typeof limitNote>[1]));

    state.step = 'pricing';
    await save(ctx, state);
    for (let pass = 0; pass < 6; pass++) {
      const stats = await priceSignals(ctx);
      state.totals.priced += stats.priced;
      await save(ctx, state);
      if (stats.blocked) {
        state.notes.push(limitNote('Pricing', stats.blocked));
        break;
      }
      if (stats.priced + stats.unresolved + stats.unpriced + stats.errors === 0) break;
    }

    state.step = 'marking';
    await save(ctx, state);
    const marked = await markSignals(ctx, 200);
    if (marked.blocked) state.notes.push(limitNote('Marking calls to market', marked.blocked));
    await evaluateAlerts(ctx);

    state.step = 'brief';
    await save(ctx, state);
    try {
      const brief = await briefIfDue(ctx);
      if (brief) {
        state.totals.claudeCost += brief.cost;
        if (brief.status === 'budget_blocked') state.notes.push("Today's brief stopped at the spend limit.");
      }
    } catch (err) {
      state.notes.push(`Today's brief could not be written (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}).`);
    }

    state.status = 'done';
    state.step = 'done';
  } catch (err) {
    state.status = 'failed';
    state.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }
  state.finishedAt = ctx.now().toISOString();
  await save(ctx, state);
  return state;
}

/** Where the hosted app leaves a refresh someone asked for; the always-on worker takes it. */
export const REFRESH_REQUEST_KEY = 'refresh_request';

/** Take the refresh someone asked for in the app, if there is one. Only one worker gets it. */
export async function takeRefreshRequest(ctx: Ctx): Promise<boolean> {
  const { rows } = await ctx.db.query(`delete from app_settings where key = $1 returning key`, [REFRESH_REQUEST_KEY]);
  return rows.length > 0;
}

async function automaticOn(ctx: Ctx): Promise<boolean> {
  const { rows } = await ctx.db.query<{ value: { on?: boolean } }>(`select value from app_settings where key = 'refresh_auto'`);
  return rows[0]?.value?.on !== false;
}

/**
 * The hosted worker: every `everyMs` one pass over whatever is due (each source on its own
 * interval), the same pass the app's Refresh runs; and at once, a full refresh whenever someone
 * asks for one in the app. The admin's automatic switch in the app pauses the scheduled passes.
 * Beside them, stored X posts are checked against X about once a day each (see ingest/x-fresh.ts).
 */
export async function serveLoop(ctx: Ctx, opts: { signal: AbortSignal; everyMs?: number; checkMs?: number }): Promise<void> {
  const everyMs = opts.everyMs ?? 60_000;
  const checkMs = opts.checkMs ?? 5_000;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      opts.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  // Checking that stored X posts are still on X runs beside the passes, so it never holds one up.
  // It keeps running while the automatic passes are switched off: a post deleted on X has to go either way.
  const fresh = keepXPostsFresh(ctx, { signal: opts.signal });
  let nextPass = 0;
  while (!opts.signal.aborted) {
    try {
      const asked = await takeRefreshRequest(ctx);
      if (asked || (Date.now() >= nextPass && (await automaticOn(ctx)))) {
        const state = await refresh(ctx, asked ? {} : { due: true });
        nextPass = Date.now() + everyMs;
        if (asked || state.totals.signals > 0 || state.status === 'failed') ctx.log(asked ? 'refresh (asked)' : 'refresh', { status: state.status, ...state.totals, notes: state.notes, error: state.error });
      }
    } catch (err) {
      ctx.log('serve pass failed', { error: err instanceof Error ? err.message : String(err) });
      nextPass = Date.now() + everyMs;
    }
    // Look for a request every few seconds, so the button answers quickly between passes.
    await sleep(checkMs);
  }
  await fresh;
}
