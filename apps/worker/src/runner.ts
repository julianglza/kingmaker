import { evaluateAlerts } from './alerts';
import { syncSourcePictures } from './avatars';
import { briefIfDue } from './brief';
import { draftCasts } from './extract/cast';
import { extractPending } from './extract/extract';
import { readPosts } from './extract/read';
import { ingestEmail } from './ingest/email';
import { ingestHyperdash } from './ingest/hyperdash';
import { ingestPodcast } from './ingest/podcast';
import { FeedUnavailable, ingestRss, ingestYoutube } from './ingest/rss';
import { processTranscripts } from './ingest/transcripts';
import { keepXPostsFresh } from './ingest/x-fresh';
import { ingestXList } from './ingest/x-list';
import { markSignals } from './signals/mark';
import { priceSignals } from './signals/price';
import type { Ctx, Feed, IngestResult } from './types';

const FEED_COLUMNS = 'id, kind, name, external_ref, config, cursor, poll_interval_seconds, consecutive_failures';
const LOCK_MINUTES = 10;
const MAX_BACKOFF_SECONDS = 6 * 60 * 60;

export interface RunSummary {
  feed: string;
  status: 'ok' | 'not_modified' | 'budget_blocked' | 'error';
  fetched: number;
  added: number;
  cost: number;
  error?: string;
}

/** Take the most overdue enabled feed and lock it so no other worker polls it at the same time. */
export async function claimDueFeed(ctx: Ctx): Promise<Feed | null> {
  const now = ctx.now().toISOString();
  const { rows } = await ctx.db.query<Feed>(
    `update feeds set locked_until = $1::timestamptz + interval '${LOCK_MINUTES} minutes'
      where id = (
        select id from feeds
         where enabled and next_poll_at <= $1 and (locked_until is null or locked_until < $1)
         order by next_poll_at
         limit 1
         for update skip locked)
      returning ${FEED_COLUMNS}`,
    [now],
  );
  return rows[0] ?? null;
}

export async function getFeed(ctx: Ctx, id: string): Promise<Feed | null> {
  const { rows } = await ctx.db.query<Feed>(`select ${FEED_COLUMNS} from feeds where id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listEnabledFeeds(ctx: Ctx): Promise<Feed[]> {
  const { rows } = await ctx.db.query<Feed>(
    `select ${FEED_COLUMNS} from feeds where enabled order by created_at`,
  );
  return rows;
}

/** Poll one feed, record the run, and schedule the next poll. Never throws. */
export async function runFeed(ctx: Ctx, feed: Feed): Promise<RunSummary> {
  const startedAt = ctx.now();
  const run = await ctx.db.query<{ id: string }>(
    'insert into ingest_runs (feed_id, started_at) values ($1, $2) returning id',
    [feed.id, startedAt.toISOString()],
  );
  const runId = run.rows[0]!.id;

  let result: IngestResult | null = null;
  let error: string | null = null;
  let unavailable = false;
  try {
    if (feed.kind === 'x_list') result = await ingestXList(ctx, feed, runId);
    else if (feed.kind === 'rss') result = await ingestRss(ctx, feed);
    else if (feed.kind === 'hyperdash') result = await ingestHyperdash(ctx, feed, runId);
    else if (feed.kind === 'podcast') result = await ingestPodcast(ctx, feed);
    else if (feed.kind === 'email') result = await ingestEmail(ctx, feed);
    else result = await ingestYoutube(ctx, feed);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    unavailable = err instanceof FeedUnavailable;
  }

  // The ledger is the source of truth for cost, including calls made before a failure.
  const spent = await ctx.db.query<{ cost: number }>(
    `select coalesce(sum(cost), 0)::float8 as cost from usage_ledger where run_id = $1 and status = 'settled'`,
    [runId],
  );
  const cost = spent.rows[0]?.cost ?? 0;
  const status = result ? result.status : 'error';
  const now = ctx.now();

  await ctx.db.query(
    `update ingest_runs
        set finished_at = $2, status = $3, fetched_count = $4, new_count = $5, request_count = $6,
            cost = $7, error = $8, meta = $9::jsonb
      where id = $1`,
    [
      runId,
      now.toISOString(),
      status,
      result?.fetched ?? 0,
      result?.added ?? 0,
      result?.requests ?? 0,
      cost,
      error,
      JSON.stringify(result?.meta ?? {}),
    ],
  );

  let nextPollAt: Date;
  let lastError: string | null = null;
  let failures = 0;
  if (!result && unavailable) {
    // The feed's server is failing, not the feed: try again at the usual time, so a new episode
    // still lands quickly once the server is back.
    failures = feed.consecutive_failures;
    nextPollAt = new Date(now.getTime() + feed.poll_interval_seconds * 1000);
    lastError = error;
  } else if (!result) {
    failures = feed.consecutive_failures + 1;
    const backoff = Math.min(feed.poll_interval_seconds * 2 ** Math.min(failures, 8), MAX_BACKOFF_SECONDS);
    nextPollAt = new Date(now.getTime() + backoff * 1000);
    lastError = error;
  } else if (result.status === 'budget_blocked' && result.denied) {
    // Parked until the blocking limit resets. Raising the budget wakes the feed immediately.
    nextPollAt = result.denied.resetsAt;
    lastError = `budget:${result.denied.reason}`;
  } else {
    nextPollAt = new Date(now.getTime() + feed.poll_interval_seconds * 1000);
  }

  await ctx.db.query(
    `update feeds
        set cursor = coalesce($2::jsonb, cursor), next_poll_at = $3, locked_until = null, last_polled_at = $4,
            last_success_at = case when $5 then $4::timestamptz else last_success_at end,
            last_error = $6, consecutive_failures = $7, updated_at = $4
      where id = $1`,
    [
      feed.id,
      result ? JSON.stringify(result.cursor) : null,
      nextPollAt.toISOString(),
      now.toISOString(),
      status === 'ok' || status === 'not_modified',
      lastError,
      failures,
    ],
  );

  const summary: RunSummary = {
    feed: feed.name,
    status,
    fetched: result?.fetched ?? 0,
    added: result?.added ?? 0,
    cost,
    ...(error ? { error } : {}),
  };
  ctx.log(`feed ${status}`, { ...summary });
  return summary;
}

/** After ingestion: extract signals from new items, price them, and mark open calls to market. */
export async function processSignals(ctx: Ctx, opts: { postBatches?: number; longItems?: number } = {}) {
  const extracted = await extractPending(ctx, opts);
  // New X posts with a call or take get our read; it is skipped quietly when the spend limit is reached.
  await readPosts(ctx, { days: 2, limit: 40 });
  const priced = await priceSignals(ctx);
  const marked = await markSignals(ctx);
  if (extracted.items + extracted.failed + priced.priced + priced.unresolved + marked.marks + marked.resolved > 0) {
    ctx.log('signals', { extracted, priced, marked });
  }
  return { extracted, priced, marked };
}

/** One pass: poll every due feed, fetch a few waiting transcripts, then process signals. */
export async function tick(ctx: Ctx): Promise<{ runs: RunSummary[] }> {
  const runs: RunSummary[] = [];
  for (let feed = await claimDueFeed(ctx); feed; feed = await claimDueFeed(ctx)) {
    runs.push(await runFeed(ctx, feed));
  }
  const transcripts = await processTranscripts(ctx);
  // New shows and newsletters get their picture on the next pass.
  await syncSourcePictures(ctx, { limit: 5 });
  if (transcripts.ready + transcripts.skipped + transcripts.retrying + transcripts.unavailable > 0) {
    ctx.log('transcripts', transcripts);
  }
  // A show with no cast yet gets one drafted, one show a pass, so its speakers are named right.
  try {
    await draftCasts(ctx, { limit: 1 });
  } catch (err) {
    ctx.log('cast draft failed', { error: err instanceof Error ? err.message : String(err) });
  }
  await processSignals(ctx);
  const alerts = await evaluateAlerts(ctx);
  if (alerts.fired > 0) ctx.log('alerts', alerts);
  await briefIfDue(ctx);
  return { runs };
}

export async function runLoop(ctx: Ctx, opts: { signal: AbortSignal; idleMs?: number }): Promise<void> {
  const idleMs = opts.idleMs ?? 15_000;
  // Checking that stored X posts are still on X runs beside the passes, so it never holds one up.
  const fresh = keepXPostsFresh(ctx, { signal: opts.signal });
  while (!opts.signal.aborted) {
    try {
      await tick(ctx);
    } catch (err) {
      ctx.log('tick failed', { error: err instanceof Error ? err.message : String(err) });
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, idleMs);
      opts.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  await fresh;
}
