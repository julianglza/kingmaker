import { release, removePost, reserve, settle, xPrices } from '@app/core';
import type { Ctx } from '../types';
import { countBillable, xGet } from './x-list';

/**
 * Keeping stored X posts in step with X. A post that was deleted, or whose account went private or
 * was suspended, must not stay in the app. Each displayed post is looked at about once a day:
 *
 * 1. X's public embed endpoint, which is free, says whether the post can still be shown.
 * 2. Only the posts it could not show are looked up through the paid API, in one request, and only
 *    what the API itself says it cannot give is removed. The API bills the posts it returns, so a
 *    post that really is gone costs nothing to confirm.
 *
 * Nothing is removed on a guess: a rate limit, a timeout, a refused budget or a failed call leaves
 * the post as it is, to be looked at again on the next run.
 */

const EMBED = 'https://publish.x.com/oembed';
const EMBED_TIMEOUT_MS = 8_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** This many embed requests in a row without a clear answer end the run: the endpoint is limiting us or down. */
const MAX_UNKNOWN_IN_A_ROW = 3;
/** The most post ids one API lookup takes. */
const LOOKUP_IDS = 100;

/** Where the time of the last scheduled run is kept, in app_settings. */
export const X_FRESH_KEY = 'x_fresh';
const DEFAULT_LIMIT = 60;
/** A run of 60 posts every 15 minutes looks at up to 5,760 posts a day. */
const RUN_EVERY_MS = 15 * 60_000;

export interface FreshnessSummary {
  /** Posts the embed endpoint was asked about. */
  checked: number;
  /** Confirmed to be on X still. */
  stillThere: number;
  /** Confirmed gone by the API, and removed here. */
  removed: number;
  /** No clear answer this time; left as they are and looked at again next run. */
  unknown: number;
}

interface DuePost {
  id: string;
  external_id: string;
  url: string | null;
}

/**
 * The X post id in what someone pasted: a bare id, or a post's address on x.com or twitter.com
 * (https://x.com/name/status/123, with or without a query string). Null when it is neither.
 */
export function xPostId(ref: string): string | null {
  const text = ref.trim();
  if (/^\d+$/.test(text)) return text;
  const match = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[^/?#]+\/)+status(?:es)?\/(\d+)(?:[/?#].*)?$/i.exec(text);
  return match ? match[1]! : null;
}

/**
 * The posts to look at now: X posts the app displays (they have an active signal) that are not
 * removed and have not been seen on X for a day, longest unseen first. A post counts as seen when
 * a check confirmed it or when X last returned it to us (last_read_at), so a post stored an hour
 * ago is not asked about again.
 */
async function duePosts(ctx: Ctx, limit: number): Promise<DuePost[]> {
  const { rows } = await ctx.db.query<DuePost>(
    `select i.id, i.external_id, i.url
       from items i
      where i.platform = 'x' and i.removed_at is null
        and greatest(i.last_read_at, i.checked_at) <= $1
        and exists (select 1 from signals s where s.item_id = i.id and s.status = 'active')
      order by greatest(i.last_read_at, i.checked_at), i.published_at
      limit $2`,
    [new Date(ctx.now().getTime() - DAY_MS).toISOString(), limit],
  );
  return rows;
}

/** The address to ask the embed endpoint about: the stored one, or one built from the post id. */
function postUrl(post: DuePost): string {
  return post.url && xPostId(post.url) === post.external_id ? post.url : `https://x.com/i/status/${post.external_id}`;
}

/**
 * Ask the embed endpoint about one post. 200: it is there. 404 or 403: it may be gone (deleted, or
 * its account is private or suspended). Anything else, a rate limit or a timeout included, says
 * nothing about the post.
 */
async function embedAnswer(ctx: Ctx, post: DuePost): Promise<'there' | 'maybe_gone' | 'unknown'> {
  const url = new URL(EMBED);
  url.searchParams.set('url', postUrl(post));
  url.searchParams.set('omit_script', '1');
  try {
    const res = await ctx.fetch(url, { signal: AbortSignal.timeout(EMBED_TIMEOUT_MS) });
    // The body is not needed; dropping it frees the connection.
    await res.body?.cancel().catch(() => {});
    if (res.status === 200) return 'there';
    if (res.status === 404 || res.status === 403) return 'maybe_gone';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

interface XLookupResponse {
  data?: { id: string }[];
  /** The ids X could not give, each with why: not found, not authorized (private), suspended. */
  errors?: { value?: string; resource_id?: string; resource_type?: string; title?: string; detail?: string }[];
}

interface LookupAnswer {
  /** Posts the API returned: still on X. */
  there: Set<string>;
  /** Posts the API said it cannot give, with the reason it gave. */
  gone: Map<string, string>;
}

/**
 * Look posts up through the X API, one request for up to 100 ids. The worst case (every post
 * returned and billed) is reserved against the X budget first. Null when the budget refuses the
 * call or the call fails: the caller then knows nothing more than before.
 */
async function lookUp(ctx: Ctx, ids: string[]): Promise<LookupAnswer | null> {
  const prices = xPrices(ctx.env);
  const hold = await reserve(ctx.db, 'x', 'post_lookup', ids.length * prices.postRead, {}, { posts: ids.length }, ctx.now());
  if (!hold.ok) {
    ctx.log('x post check: lookup skipped, over budget', { reason: hold.reason, posts: ids.length });
    return null;
  }
  let body: XLookupResponse;
  try {
    body = await xGet<XLookupResponse>(ctx, '/tweets', { ids: ids.join(',') });
  } catch (err) {
    await release(ctx.db, hold.reservation, 'request failed');
    ctx.log('x post check: lookup failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  const asked = new Set(ids);
  const there = new Set((body.data ?? []).map((post) => post.id).filter((id) => asked.has(id)));
  const billable = await countBillable(ctx, [...there]);
  await settle(ctx.db, hold.reservation, billable * prices.postRead, { asked: ids.length, returned: there.size, billable });

  const gone = new Map<string, string>();
  for (const error of body.errors ?? []) {
    const id = error.resource_id ?? error.value;
    if (!id || !asked.has(id) || there.has(id)) continue;
    if (error.resource_type !== undefined && error.resource_type !== 'tweet') continue;
    gone.set(id, error.title ?? error.detail ?? 'not available');
  }
  return { there, gone };
}

function pause(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * One freshness run over at most `limit` posts (default 60). Posts the embed endpoint shows get
 * their check time recorded. Posts it does not show are confirmed with the API before anything is
 * removed; those the API still returns are kept and recorded as checked too.
 */
export async function checkXPosts(
  ctx: Ctx,
  opts: { limit?: number; pauseMs?: number; signal?: AbortSignal } = {},
): Promise<FreshnessSummary> {
  const limit = Math.max(1, Math.round(opts.limit ?? DEFAULT_LIMIT));
  const pauseMs = opts.pauseMs ?? 400;
  const summary: FreshnessSummary = { checked: 0, stillThere: 0, removed: 0, unknown: 0 };
  const flagged: DuePost[] = [];
  let unknownInARow = 0;

  for (const [index, post] of (await duePosts(ctx, limit)).entries()) {
    if (opts.signal?.aborted) break;
    if (index > 0) await pause(pauseMs);
    const answer = await embedAnswer(ctx, post);
    summary.checked++;
    if (answer === 'unknown') {
      summary.unknown++;
      if (++unknownInARow >= MAX_UNKNOWN_IN_A_ROW) {
        ctx.log('x post check stopped early: the embed endpoint is not answering');
        break;
      }
      continue;
    }
    unknownInARow = 0;
    if (answer === 'maybe_gone') {
      flagged.push(post);
      continue;
    }
    await ctx.db.query(`update items set checked_at = $2 where id = $1`, [post.id, ctx.now().toISOString()]);
    summary.stillThere++;
  }

  for (let start = 0; start < flagged.length; start += LOOKUP_IDS) {
    const batch = flagged.slice(start, start + LOOKUP_IDS);
    const answer = await lookUp(ctx, batch.map((post) => post.external_id));
    for (const post of batch) {
      const why = answer?.gone.get(post.external_id);
      if (why !== undefined) {
        if (await removePost(ctx.db, post.id, 'deleted', ctx.now())) {
          summary.removed++;
          ctx.log('x post removed: no longer on X', { itemId: post.id, postId: post.external_id, why });
        }
      } else if (answer?.there.has(post.external_id)) {
        // The API returned it, which X bills: last_read_at moves too, so a later read today is not counted twice.
        await ctx.db.query(`update items set checked_at = $2, last_read_at = $2 where id = $1`, [post.id, ctx.now().toISOString()]);
        summary.stillThere++;
      } else {
        summary.unknown++;
      }
    }
  }
  return summary;
}

/**
 * Run the freshness check if the last run started at least `everyMs` ago (default 15 minutes).
 * The time is kept in app_settings and taken in one statement, so the schedule survives a restart
 * and two workers never run the same check. Returns null when no run was due.
 */
export async function checkXPostsIfDue(
  ctx: Ctx,
  opts: { everyMs?: number; limit?: number; pauseMs?: number; signal?: AbortSignal } = {},
): Promise<FreshnessSummary | null> {
  const now = ctx.now();
  const taken = await ctx.db.query(
    `insert into app_settings (key, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()
       where coalesce((app_settings.value->>'startedAt')::timestamptz, '-infinity') <= $3::timestamptz
     returning key`,
    [X_FRESH_KEY, JSON.stringify({ startedAt: now.toISOString() }), new Date(now.getTime() - (opts.everyMs ?? RUN_EVERY_MS)).toISOString()],
  );
  if (taken.rows.length === 0) return null;
  const summary = await checkXPosts(ctx, opts);
  await ctx.db.query(`update app_settings set value = value || $2::jsonb, updated_at = now() where key = $1`, [
    X_FRESH_KEY,
    JSON.stringify({ finishedAt: ctx.now().toISOString(), summary }),
  ]);
  if (summary.checked > 0) ctx.log('x post check', { ...summary });
  return summary;
}

/**
 * The worker's standing freshness job. It runs beside the polling loop, not inside it, so a slow
 * or failing check never holds up or fails a poll: every minute it asks whether a run is due, and
 * anything that goes wrong is logged and tried again later. Ends when `signal` is aborted.
 */
export async function keepXPostsFresh(ctx: Ctx, opts: { signal: AbortSignal; everyMs?: number; askMs?: number }): Promise<void> {
  const askMs = opts.askMs ?? 60_000;
  while (!opts.signal.aborted) {
    try {
      await checkXPostsIfDue(ctx, { everyMs: opts.everyMs, signal: opts.signal });
    } catch (err) {
      ctx.log('x post check failed', { error: err instanceof Error ? err.message : String(err) });
    }
    await new Promise<void>((resolve) => {
      if (opts.signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        opts.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, askMs);
      opts.signal.addEventListener('abort', done, { once: true });
    });
  }
}
