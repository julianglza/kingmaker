import { periodBounds, release, reserve, settle, xPrices, type BudgetDenied } from '@app/core';
import { linkFeedSource, upsertItem, upsertSource } from '../repo';
import type { Ctx, Feed, IngestResult } from '../types';

const API = 'https://api.x.com/2';
const DAY_MS = 24 * 60 * 60 * 1000;

export class XApiError extends Error {
  constructor(
    public status: number,
    public body: string,
  ) {
    super(`X API responded ${status}: ${body}`);
  }
}

export interface XListConfig {
  /** Posts to fetch on the very first poll. */
  initialBackfill: number;
  /** Upper bound on paid requests per poll while catching up. */
  maxPagesPerRun: number;
  /**
   * Also keep the post a new post quotes or replies to, as its context. They are looked up once, for
   * new posts only (see linkedPosts); each is billed as another post read.
   */
  expandQuotes: boolean;
  /** Send plain reposts to extraction. They are always stored. */
  includeReposts: boolean;
}

function readConfig(raw: Record<string, unknown>): XListConfig {
  const int = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  return {
    initialBackfill: int(raw.initialBackfill, 20, 1, 100),
    maxPagesPerRun: int(raw.maxPagesPerRun, 3, 1, 10),
    expandQuotes: raw.expandQuotes === true,
    includeReposts: raw.includeReposts === true,
  };
}

interface XTweet {
  id: string;
  text: string;
  author_id: string;
  created_at: string;
  conversation_id?: string;
  lang?: string;
  note_tweet?: { text?: string };
  referenced_tweets?: { type: 'retweeted' | 'quoted' | 'replied_to'; id: string }[];
  public_metrics?: Record<string, number>;
  entities?: unknown;
  attachments?: { media_keys?: string[] };
}

interface XMedia {
  media_key: string;
  type: string;
  url?: string;
  preview_image_url?: string;
  alt_text?: string;
}

interface XUser {
  id: string;
  username: string;
  name: string;
  description?: string;
  profile_image_url?: string;
  public_metrics?: Record<string, number>;
  verified?: boolean;
}

interface XListPostsResponse {
  data?: XTweet[];
  includes?: { tweets?: XTweet[]; media?: XMedia[] };
  meta?: { next_token?: string; result_count?: number };
}

/** One authenticated GET against the X API. Reserve its cost against the budget before calling. */
export async function xGet<T>(ctx: Ctx, path: string, params: Record<string, string | undefined>): Promise<T> {
  const token = ctx.env.X_BEARER_TOKEN;
  if (!token) throw new Error('X_BEARER_TOKEN is not set');
  const url = new URL(API + path);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  const res = await ctx.fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new XApiError(res.status, (await res.text()).slice(0, 500));
  return (await res.json()) as T;
}

/**
 * How many of these posts X will bill for. X does not re-bill a post it already returned to us
 * earlier in the same UTC day, so posts we stored or re-read today are free. X calls this a soft
 * guarantee; set X_ASSUME_BILLING_DEDUPE=false to count every returned post instead.
 */
export async function countBillable(ctx: Ctx, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  if (ctx.env.X_ASSUME_BILLING_DEDUPE === 'false') return ids.length;
  const { dayStart } = periodBounds(ctx.now(), 1);
  const { rows } = await ctx.db.query<{ external_id: string }>(
    `select external_id from items
      where platform = 'x' and external_id = any($1::text[]) and last_read_at >= $2`,
    [ids, dayStart.toISOString()],
  );
  const alreadyBilledToday = new Set(rows.map((r) => r.external_id));
  return ids.filter((id) => !alreadyBilledToday.has(id)).length;
}

/** How many posts to ask for, sized to what the list usually produces so we pay for little overlap. */
export function expectedNewPosts(postsPerHour: number, hoursSinceLastPoll: number): number {
  const expected = Math.ceil(postsPerHour * hoursSinceLastPoll * 1.5) + 3;
  return Math.min(100, Math.max(5, expected));
}

function postKind(tweet: XTweet): 'post' | 'reply' | 'quote' | 'repost' {
  const types = new Set((tweet.referenced_tweets ?? []).map((r) => r.type));
  if (types.has('retweeted')) return 'repost';
  if (types.has('quoted')) return 'quote';
  if (types.has('replied_to')) return 'reply';
  return 'post';
}

type MemberSync =
  | { status: 'ok'; members: number; cost: number; requests: number }
  | { status: 'budget_blocked'; denied: BudgetDenied; cost: number; requests: number };

/**
 * Fetch the list's member profiles so posts can be attributed to named sources. Costs one list
 * read plus one user read per member, reserved in full up front: if the whole sync does not fit
 * the budget it is refused rather than half-done.
 */
export async function syncListMembers(ctx: Ctx, feed: Feed, runId?: string): Promise<MemberSync> {
  const prices = xPrices(ctx.env);
  const refs = { feedId: feed.id, runId };
  let cost = 0;
  let requests = 0;

  const lookup = await reserve(ctx.db, 'x', 'list_lookup', prices.listRead, refs, {}, ctx.now());
  if (!lookup.ok) return { status: 'budget_blocked', denied: lookup, cost, requests };
  let memberCount: number;
  try {
    const list = await xGet<{ data?: { member_count?: number } }>(ctx, `/lists/${feed.external_ref}`, {
      'list.fields': 'member_count,name',
    });
    requests++;
    memberCount = list.data?.member_count ?? 0;
  } catch (err) {
    await release(ctx.db, lookup.reservation, 'request failed');
    throw err;
  }
  await settle(ctx.db, lookup.reservation, prices.listRead, { memberCount });
  cost += prices.listRead;

  const members = await reserve(
    ctx.db,
    'x',
    'list_members',
    memberCount * prices.userRead,
    refs,
    { memberCount },
    ctx.now(),
  );
  if (!members.ok) return { status: 'budget_blocked', denied: members, cost, requests };

  let fetched = 0;
  try {
    let token: string | undefined;
    do {
      const page = await xGet<{ data?: XUser[]; meta?: { next_token?: string } }>(
        ctx,
        `/lists/${feed.external_ref}/members`,
        {
          max_results: '100',
          'user.fields': 'username,name,description,profile_image_url,public_metrics,verified',
          pagination_token: token,
        },
      );
      requests++;
      for (const user of page.data ?? []) {
        const sourceId = await upsertSource(ctx.db, {
          kind: 'x_account',
          externalId: user.id,
          name: user.name,
          handle: user.username,
          url: `https://x.com/${user.username}`,
          avatarUrl: user.profile_image_url ?? null,
          bio: user.description ?? null,
          meta: { metrics: user.public_metrics ?? {}, verified: user.verified ?? false },
        });
        await linkFeedSource(ctx.db, feed.id, sourceId);
        fetched++;
      }
      token = page.meta?.next_token;
    } while (token);
  } finally {
    // Users already returned are billed even if a later page fails.
    await settle(ctx.db, members.reservation, fetched * prices.userRead, { users: fetched });
    cost += fetched * prices.userRead;
  }
  return { status: 'ok', members: fetched, cost, requests };
}

export async function ingestXList(ctx: Ctx, feed: Feed, runId: string): Promise<IngestResult> {
  const config = readConfig(feed.config);
  const prices = xPrices(ctx.env);
  const refs = { feedId: feed.id, runId };
  const now = ctx.now();
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const meta: Record<string, unknown> = {};
  let cost = 0;
  let requests = 0;
  let fetched = 0;
  let added = 0;

  // Member profiles: on the first poll (retried at most once a day). Authors added to the list later
  // are looked up one by one when their first post arrives (see lookUpAuthors), which costs one user
  // read each instead of reading every member again.
  const lastAttempt = typeof cursor.membersAttemptAt === 'string' ? Date.parse(cursor.membersAttemptAt) : 0;
  const needsMembers = !cursor.membersSyncedAt;
  if (needsMembers && now.getTime() - lastAttempt >= DAY_MS) {
    cursor.membersAttemptAt = now.toISOString();
    const sync = await syncListMembers(ctx, feed, runId);
    cost += sync.cost;
    requests += sync.requests;
    if (sync.status === 'ok') {
      cursor.membersSyncedAt = now.toISOString();
      cursor.unknownAuthors = false;
      meta.membersSynced = sync.members;
    } else {
      meta.membersBlocked = sync.denied.reason;
      ctx.log('member sync skipped: over budget', { feed: feed.name, reason: sync.denied.reason });
    }
  }

  const lastSeen = typeof cursor.lastSeenId === 'string' ? BigInt(cursor.lastSeenId) : null;
  const polledAt = typeof cursor.polledAt === 'string' ? Date.parse(cursor.polledAt) : null;
  const hoursSince = polledAt ? Math.max((now.getTime() - polledAt) / 3_600_000, 0.05) : null;
  const rate = typeof cursor.postsPerHour === 'number' ? cursor.postsPerHour : 10;

  let want = lastSeen === null || hoursSince === null ? config.initialBackfill : expectedNewPosts(rate, hoursSince);
  let maxId = lastSeen;
  let pageToken: string | undefined;
  let denied: BudgetDenied | undefined;
  let caughtUp = false;
  let freshTotal = 0;
  let pagesRead = 0;

  for (let page = 0; page < config.maxPagesPerRun; page++) {
    // Worst case for this request: every slot filled with a post not read today.
    const worstCase = want * prices.postRead;
    const hold = await reserve(ctx.db, 'x', 'list_posts', worstCase, refs, { maxResults: want }, now);
    if (!hold.ok) {
      denied = hold;
      break;
    }

    let body: XListPostsResponse;
    try {
      body = await xGet<XListPostsResponse>(ctx, `/lists/${feed.external_ref}/tweets`, {
        max_results: String(want),
        'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
        // Media comes back in the same response, so a chart or screenshot can be read with its post.
        expansions: 'attachments.media_keys',
        'media.fields': 'type,url,preview_image_url,alt_text',
        pagination_token: pageToken,
      });
      requests++;
      pagesRead++;
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      throw err;
    }

    const posts = body.data ?? [];
    const postIds = posts.map((p) => p.id);
    const billable = await countBillable(ctx, postIds);
    const pageCost = billable * prices.postRead;
    await settle(ctx.db, hold.reservation, pageCost, { returned: posts.length, billable });
    cost += pageCost;
    fetched += posts.length;

    const fresh = posts.filter((p) => lastSeen === null || BigInt(p.id) > lastSeen);
    freshTotal += fresh.length;
    const linked = await linkedPosts(ctx, config, fresh, refs);
    cost += linked.cost;
    requests += linked.requests;
    added += await storePosts(ctx, feed, config, fresh, linked.tweets, cursor, body.includes?.media ?? []);
    if (postIds.length > 0) {
      await ctx.db.query(
        `update items set last_read_at = $2 where platform = 'x' and external_id = any($1::text[])`,
        [postIds, now.toISOString()],
      );
    }
    for (const p of posts) {
      const id = BigInt(p.id);
      if (maxId === null || id > maxId) maxId = id;
    }

    pageToken = body.meta?.next_token;
    // Stop once a page reaches posts we already have. The first poll never pages back.
    if (lastSeen === null || fresh.length < posts.length || posts.length === 0 || !pageToken) {
      caughtUp = true;
      break;
    }
    want = 100;
  }

  // A poll that ran out of pages before reaching what it had already seen leaves a gap (after the
  // worker was stopped for a day, say). Its place is kept, and later polls page back through it
  // with the pages they have left over, so a pause is filled in rather than skipped.
  if (!caughtUp && lastSeen !== null && pageToken && !denied) {
    cursor.gap = { token: pageToken, untilId: lastSeen.toString() };
    meta.gap = 'left for the next polls';
  } else if (!caughtUp && lastSeen !== null) {
    meta.gap = denied ? `budget:${denied.reason}` : 'not reached';
  } else if (!denied && isGap(cursor.gap) && pagesRead < config.maxPagesPerRun) {
    const filled = await fillGap(ctx, feed, config, cursor, config.maxPagesPerRun - pagesRead, refs);
    fetched += filled.fetched;
    added += filled.added;
    cost += filled.cost;
    requests += filled.requests;
    meta.gapFilled = filled.added;
    if (filled.denied) denied = filled.denied;
  }

  // Authors not in the list's member profiles yet (added to the list since it was last read) are
  // looked up now, one user read each, so their posts show their name instead of a placeholder.
  if (cursor.unknownAuthors === true && !denied) {
    const looked = await lookUpAuthors(ctx, feed, refs);
    cost += looked.cost;
    requests += looked.requests;
    if (looked.resolved) cursor.unknownAuthors = false;
  }

  if (denied && fetched === 0) {
    return { status: 'budget_blocked', fetched, added, requests, cost, cursor, denied, meta };
  }

  if (maxId !== null) cursor.lastSeenId = maxId.toString();
  if (hoursSince !== null) {
    cursor.postsPerHour = Number((0.7 * rate + 0.3 * (freshTotal / hoursSince)).toFixed(3));
  }
  cursor.polledAt = now.toISOString();
  return { status: 'ok', fetched, added, requests, cost, cursor, meta };
}

interface Gap {
  token: string;
  untilId: string;
}

function isGap(value: unknown): value is Gap {
  return typeof value === 'object' && value !== null && typeof (value as Gap).token === 'string' && typeof (value as Gap).untilId === 'string';
}

/**
 * Page back through a gap left by an earlier poll, newest first, storing the posts newer than the
 * last one seen before the gap. Closes the gap when it reaches that post or the list runs out.
 */
async function fillGap(
  ctx: Ctx,
  feed: Feed,
  config: XListConfig,
  cursor: Record<string, unknown>,
  pages: number,
  refs: { feedId: string; runId?: string },
): Promise<{ fetched: number; added: number; cost: number; requests: number; denied?: BudgetDenied }> {
  const prices = xPrices(ctx.env);
  const gap = cursor.gap as Gap;
  const until = BigInt(gap.untilId);
  let fetched = 0;
  let added = 0;
  let cost = 0;
  let requests = 0;
  for (let page = 0; page < pages; page++) {
    const worstCase = 100 * prices.postRead;
    const hold = await reserve(ctx.db, 'x', 'list_posts_gap', worstCase, refs, { maxResults: 100 }, ctx.now());
    if (!hold.ok) return { fetched, added, cost, requests, denied: hold };
    let body: XListPostsResponse;
    try {
      body = await xGet<XListPostsResponse>(ctx, `/lists/${feed.external_ref}/tweets`, {
        max_results: '100',
        'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
        expansions: 'attachments.media_keys',
        'media.fields': 'type,url,preview_image_url,alt_text',
        pagination_token: gap.token,
      });
      requests++;
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      // A page token X no longer accepts cannot be resumed: the gap is given up.
      if (err instanceof XApiError && err.status === 400) delete cursor.gap;
      else throw err;
      break;
    }
    const posts = body.data ?? [];
    const billable = await countBillable(ctx, posts.map((p) => p.id));
    await settle(ctx.db, hold.reservation, billable * prices.postRead, { returned: posts.length, billable, gap: true });
    cost += billable * prices.postRead;
    fetched += posts.length;
    const inGap = posts.filter((p) => BigInt(p.id) > until);
    const linked = await linkedPosts(ctx, config, inGap, refs);
    cost += linked.cost;
    requests += linked.requests;
    added += await storePosts(ctx, feed, config, inGap, linked.tweets, cursor, body.includes?.media ?? []);
    const next = body.meta?.next_token;
    if (inGap.length < posts.length || posts.length === 0 || !next) {
      delete cursor.gap;
      break;
    }
    gap.token = next;
  }
  return { fetched, added, cost, requests };
}

/** Look up the list's authors still under a placeholder name, in one request (one user read each). */
async function lookUpAuthors(ctx: Ctx, feed: Feed, refs: { feedId: string; runId?: string }): Promise<{ resolved: boolean; cost: number; requests: number }> {
  const prices = xPrices(ctx.env);
  const { rows } = await ctx.db.query<{ external_id: string }>(
    `select s.external_id from sources s join feed_sources fs on fs.source_id = s.id
      where fs.feed_id = $1 and s.kind = 'x_account' and s.meta ? 'placeholder' limit 100`,
    [feed.id],
  );
  if (rows.length === 0) return { resolved: true, cost: 0, requests: 0 };
  const hold = await reserve(ctx.db, 'x', 'user_lookup', rows.length * prices.userRead, refs, { users: rows.length }, ctx.now());
  if (!hold.ok) return { resolved: false, cost: 0, requests: 0 };
  let users: XUser[] = [];
  try {
    const body = await xGet<{ data?: XUser[] }>(ctx, '/users', {
      ids: rows.map((r) => r.external_id).join(','),
      'user.fields': 'username,name,description,profile_image_url,public_metrics,verified',
    });
    users = body.data ?? [];
  } catch (err) {
    await release(ctx.db, hold.reservation, 'request failed');
    ctx.log('author lookup failed', { feed: feed.name, error: err instanceof Error ? err.message : String(err) });
    return { resolved: false, cost: 0, requests: 1 };
  }
  const cost = users.length * prices.userRead;
  await settle(ctx.db, hold.reservation, cost, { users: users.length });
  for (const user of users) {
    await upsertSource(ctx.db, {
      kind: 'x_account',
      externalId: user.id,
      name: user.name,
      handle: user.username,
      url: `https://x.com/${user.username}`,
      avatarUrl: user.profile_image_url ?? null,
      bio: user.description ?? null,
      meta: { metrics: user.public_metrics ?? {}, verified: user.verified ?? false },
    });
  }
  // Accounts X did not return (suspended or deleted) keep their placeholder; nothing more to learn.
  return { resolved: true, cost, requests: 1 };
}

/**
 * One-off: fetch up to `count` of the list's most recent posts regardless of what is already
 * stored, to seed history. Every page is checked against the budget like a normal poll. Does not
 * move the polling cursor.
 */
export async function backfillXList(
  ctx: Ctx,
  feed: Feed,
  count: number,
): Promise<{ fetched: number; added: number; cost: number; denied?: BudgetDenied }> {
  const config = readConfig(feed.config);
  const prices = xPrices(ctx.env);
  const cursor: Record<string, unknown> = { ...feed.cursor };
  let fetched = 0;
  let added = 0;
  let cost = 0;
  let pageToken: string | undefined;
  while (fetched < count) {
    const want = Math.min(100, Math.max(5, count - fetched));
    const worstCase = want * prices.postRead;
    const hold = await reserve(ctx.db, 'x', 'list_posts_backfill', worstCase, { feedId: feed.id }, { maxResults: want }, ctx.now());
    if (!hold.ok) return { fetched, added, cost, denied: hold };
    let body: XListPostsResponse;
    try {
      body = await xGet<XListPostsResponse>(ctx, `/lists/${feed.external_ref}/tweets`, {
        max_results: String(want),
        'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
        // Media comes back in the same response, so a chart or screenshot can be read with its post.
        expansions: 'attachments.media_keys',
        'media.fields': 'type,url,preview_image_url,alt_text',
        pagination_token: pageToken,
      });
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      throw err;
    }
    const posts = body.data ?? [];
    const billable = await countBillable(ctx, posts.map((p) => p.id));
    await settle(ctx.db, hold.reservation, billable * prices.postRead, { returned: posts.length, billable });
    cost += billable * prices.postRead;
    fetched += posts.length;
    const linked = await linkedPosts(ctx, config, posts, { feedId: feed.id });
    cost += linked.cost;
    added += await storePosts(ctx, feed, config, posts, linked.tweets, cursor, body.includes?.media ?? []);
    pageToken = body.meta?.next_token;
    if (posts.length === 0 || !pageToken) break;
  }
  return { fetched, added, cost };
}

/**
 * One-off: fill a stretch of time the list endpoint can no longer reach (it serves only the newest
 * ~800 posts) by reading each list member's own timeline for that window. Every page is checked
 * against the X budget first; stops when the budget says no. Does not move the polling cursor.
 */
export async function backfillXWindow(
  ctx: Ctx,
  feed: Feed,
  from: Date,
  to: Date,
): Promise<{ accounts: number; fetched: number; added: number; cost: number; denied?: BudgetDenied }> {
  const config = readConfig(feed.config);
  const prices = xPrices(ctx.env);
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const { rows: members } = await ctx.db.query<{ external_id: string }>(
    `select s.external_id from feed_sources fs join sources s on s.id = fs.source_id
      where fs.feed_id = $1 and s.kind = 'x_account' and not s.muted and s.external_id ~ '^[0-9]+$'`,
    [feed.id],
  );
  let fetched = 0;
  let added = 0;
  let cost = 0;
  // Accounts this window already read in the last day (a run the budget stopped part way) are skipped.
  const { rows: done } = await ctx.db.query<{ user: string }>(
    `select distinct meta->>'user' as user from usage_ledger
      where operation = 'user_posts_window' and status = 'settled' and feed_id = $1 and created_at > now() - interval '1 day'`,
    [feed.id],
  );
  const skip = new Set(done.map((d) => d.user));
  for (const { external_id } of members) {
    if (skip.has(external_id)) continue;
    let pageToken: string | undefined;
    do {
      const worstCase = 100 * prices.postRead;
      const hold = await reserve(ctx.db, 'x', 'user_posts_window', worstCase, { feedId: feed.id }, { user: external_id }, ctx.now());
      if (!hold.ok) return { accounts: members.length, fetched, added, cost, denied: hold };
      let body: XListPostsResponse;
      try {
        body = await xGet<XListPostsResponse>(ctx, `/users/${external_id}/tweets`, {
          max_results: '100',
          start_time: from.toISOString(),
          end_time: to.toISOString(),
          'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
          expansions: 'attachments.media_keys',
          'media.fields': 'type,url,preview_image_url,alt_text',
          pagination_token: pageToken,
        });
      } catch (err) {
        await release(ctx.db, hold.reservation, 'request failed');
        // A protected or suspended account: skip it, keep going.
        if (err instanceof XApiError && (err.status === 401 || err.status === 403 || err.status === 404)) break;
        throw err;
      }
      const posts = body.data ?? [];
      const billable = await countBillable(ctx, posts.map((p) => p.id));
      await settle(ctx.db, hold.reservation, billable * prices.postRead, { returned: posts.length, billable });
      cost += billable * prices.postRead;
      fetched += posts.length;
      const linked = await linkedPosts(ctx, config, posts, { feedId: feed.id });
      cost += linked.cost;
      added += await storePosts(ctx, feed, config, posts, linked.tweets, cursor, body.includes?.media ?? []);
      pageToken = posts.length > 0 ? body.meta?.next_token : undefined;
    } while (pageToken);
  }
  return { accounts: members.length, fetched, added, cost };
}

/** The most post ids one X lookup takes. */
const LOOKUP_IDS = 100;

/**
 * The posts that new posts quote or reply to, kept with them as context. Asked for once, for posts
 * not stored yet, in one lookup of up to 100: the list timeline's own expansion would return them
 * again with every poll's overlapping posts, and each would be paid for again. A lookup that fails
 * or is over budget leaves the posts without their context rather than losing them.
 */
async function linkedPosts(
  ctx: Ctx,
  config: XListConfig,
  posts: XTweet[],
  refs: { feedId: string; runId?: string },
): Promise<{ tweets: XTweet[]; cost: number; requests: number }> {
  const none = { tweets: [] as XTweet[], cost: 0, requests: 0 };
  if (!config.expandQuotes || posts.length === 0) return none;
  const { rows } = await ctx.db.query<{ external_id: string }>(
    `select external_id from items where platform = 'x' and external_id = any($1::text[])`,
    [posts.map((p) => p.id)],
  );
  const stored = new Set(rows.map((r) => r.external_id));
  const ids = [
    ...new Set(
      posts
        .filter((p) => !stored.has(p.id))
        .flatMap((p) => (p.referenced_tweets ?? []).filter((r) => r.type === 'quoted' || r.type === 'replied_to').map((r) => r.id)),
    ),
  ];
  if (ids.length === 0) return none;

  const prices = xPrices(ctx.env);
  const out = { tweets: [] as XTweet[], cost: 0, requests: 0 };
  for (let i = 0; i < ids.length; i += LOOKUP_IDS) {
    const batch = ids.slice(i, i + LOOKUP_IDS);
    const hold = await reserve(ctx.db, 'x', 'linked_posts', batch.length * prices.postRead, refs, { asked: batch.length }, ctx.now());
    if (!hold.ok) {
      ctx.log('x linked posts skipped: over budget', { reason: hold.reason, posts: batch.length });
      break;
    }
    let body: { data?: XTweet[] };
    try {
      body = await xGet<{ data?: XTweet[] }>(ctx, '/tweets', {
        ids: batch.join(','),
        'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
      });
      out.requests++;
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      ctx.log('x linked posts lookup failed', { error: err instanceof Error ? err.message : String(err) });
      break;
    }
    const found = body.data ?? [];
    const cost = found.length * prices.postRead;
    await settle(ctx.db, hold.reservation, cost, { asked: batch.length, returned: found.length });
    out.cost += cost;
    out.tweets.push(...found);
  }
  return out;
}

async function storePosts(
  ctx: Ctx,
  feed: Feed,
  config: XListConfig,
  posts: XTweet[],
  included: XTweet[],
  cursor: Record<string, unknown>,
  media: XMedia[] = [],
): Promise<number> {
  if (posts.length === 0) return 0;
  const authorIds = [...new Set(posts.map((p) => p.author_id))];
  const { rows } = await ctx.db.query<{ id: string; external_id: string; handle: string | null }>(
    `select id, external_id, handle from sources where kind = 'x_account' and external_id = any($1::text[])`,
    [authorIds],
  );
  const authors = new Map(rows.map((r) => [r.external_id, r]));
  const includedById = new Map(included.map((t) => [t.id, t]));
  const mediaByKey = new Map(media.map((m) => [m.media_key, m]));
  let added = 0;

  for (const post of posts) {
    let author = authors.get(post.author_id);
    if (!author) {
      // Not a known list member yet: keep the post under a placeholder and refresh members later.
      const id = await upsertSource(
        ctx.db,
        { kind: 'x_account', externalId: post.author_id, name: `X user ${post.author_id}` },
        { placeholder: true },
      );
      await linkFeedSource(ctx.db, feed.id, id);
      author = { id, external_id: post.author_id, handle: null };
      authors.set(post.author_id, author);
      cursor.unknownAuthors = true;
    }
    const kind = postKind(post);
    const parent = post.referenced_tweets?.[0];
    const quotedRef = post.referenced_tweets?.find((r) => r.type === 'quoted');
    const quoted = quotedRef ? includedById.get(quotedRef.id) : undefined;
    // The post a reply answers is looked up with the quoted ones (see linkedPosts). A reply often
    // only makes sense next to it, so it is kept with the reply.
    const repliedRef = post.referenced_tweets?.find((r) => r.type === 'replied_to');
    const replied = repliedRef ? includedById.get(repliedRef.id) : undefined;
    // A photo is kept by its own address; a video or GIF by its still frame.
    const pictures = (post.attachments?.media_keys ?? [])
      .map((key) => mediaByKey.get(key))
      .filter((m): m is XMedia => m !== undefined)
      .map((m) => ({ type: m.type, url: m.type === 'photo' ? m.url : m.preview_image_url, alt: m.alt_text ?? null }))
      .filter((m) => typeof m.url === 'string');
    const result = await upsertItem(
      ctx.db,
      {
        platform: 'x',
        externalId: post.id,
        feedId: feed.id,
        sourceId: author.id,
        kind,
        url: `https://x.com/${author.handle ?? 'i'}/status/${post.id}`,
        text: post.note_tweet?.text ?? post.text,
        lang: post.lang ?? null,
        publishedAt: new Date(post.created_at),
        parentExternalId: parent?.id ?? null,
        conversationId: post.conversation_id ?? null,
        metrics: post.public_metrics ?? {},
        raw: quoted || replied || pictures.length > 0 ? { ...post, ...(quoted ? { quoted } : {}), ...(replied ? { replied } : {}), ...(pictures.length > 0 ? { media: pictures } : {}) } : post,
        extractionStatus: kind === 'repost' && !config.includeReposts ? 'skipped' : 'pending',
      },
      ctx.now(),
    );
    if (result.inserted) added++;
  }
  return added;
}
