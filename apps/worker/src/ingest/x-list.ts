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
  /** Also fetch the post a quote refers to. Each quoted post is billed as another post read. */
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

async function xGet<T>(ctx: Ctx, path: string, params: Record<string, string | undefined>): Promise<T> {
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
async function countBillable(ctx: Ctx, ids: string[]): Promise<number> {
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

  // Member profiles: on the first poll, and again when an unknown author shows up, at most once a day.
  const lastAttempt = typeof cursor.membersAttemptAt === 'string' ? Date.parse(cursor.membersAttemptAt) : 0;
  const needsMembers = !cursor.membersSyncedAt || cursor.unknownAuthors === true;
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

  for (let page = 0; page < config.maxPagesPerRun; page++) {
    // Worst case for this request: every slot filled, plus one quoted post each if expanding quotes.
    const worstCase = want * prices.postRead * (config.expandQuotes ? 2 : 1);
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
        expansions: config.expandQuotes ? 'referenced_tweets.id,attachments.media_keys' : 'attachments.media_keys',
        'media.fields': 'type,url,preview_image_url,alt_text',
        pagination_token: pageToken,
      });
      requests++;
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      throw err;
    }

    const posts = body.data ?? [];
    const included = body.includes?.tweets ?? [];
    const postIds = posts.map((p) => p.id);
    // Included (quoted) posts are not stored as items, so they always count as billable.
    const billable = (await countBillable(ctx, postIds)) + included.length;
    const pageCost = billable * prices.postRead;
    await settle(ctx.db, hold.reservation, pageCost, {
      returned: posts.length,
      included: included.length,
      billable,
    });
    cost += pageCost;
    fetched += posts.length;

    const fresh = posts.filter((p) => lastSeen === null || BigInt(p.id) > lastSeen);
    freshTotal += fresh.length;
    added += await storePosts(ctx, feed, config, fresh, included, cursor, body.includes?.media ?? []);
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

  if (denied && fetched === 0) {
    return { status: 'budget_blocked', fetched, added, requests, cost, cursor, denied, meta };
  }
  // Posts older than what we fetched but newer than the last poll were not reached.
  if (!caughtUp && lastSeen !== null) meta.gap = denied ? `budget:${denied.reason}` : 'max pages reached';

  if (maxId !== null) cursor.lastSeenId = maxId.toString();
  if (hoursSince !== null) {
    cursor.postsPerHour = Number((0.7 * rate + 0.3 * (freshTotal / hoursSince)).toFixed(3));
  }
  cursor.polledAt = now.toISOString();
  return { status: 'ok', fetched, added, requests, cost, cursor, meta };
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
    const worstCase = want * prices.postRead * (config.expandQuotes ? 2 : 1);
    const hold = await reserve(ctx.db, 'x', 'list_posts_backfill', worstCase, { feedId: feed.id }, { maxResults: want }, ctx.now());
    if (!hold.ok) return { fetched, added, cost, denied: hold };
    let body: XListPostsResponse;
    try {
      body = await xGet<XListPostsResponse>(ctx, `/lists/${feed.external_ref}/tweets`, {
        max_results: String(want),
        'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,entities,public_metrics,note_tweet,lang,attachments',
        // Media comes back in the same response, so a chart or screenshot can be read with its post.
        expansions: config.expandQuotes ? 'referenced_tweets.id,attachments.media_keys' : 'attachments.media_keys',
        'media.fields': 'type,url,preview_image_url,alt_text',
        pagination_token: pageToken,
      });
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      throw err;
    }
    const posts = body.data ?? [];
    const included = body.includes?.tweets ?? [];
    const billable = (await countBillable(ctx, posts.map((p) => p.id))) + included.length;
    await settle(ctx.db, hold.reservation, billable * prices.postRead, { returned: posts.length, included: included.length, billable });
    cost += billable * prices.postRead;
    fetched += posts.length;
    added += await storePosts(ctx, feed, config, posts, included, cursor, body.includes?.media ?? []);
    pageToken = body.meta?.next_token;
    if (posts.length === 0 || !pageToken) break;
  }
  return { fetched, added, cost };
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
    // The post a reply answers comes back in the same expansion as quoted posts, at no extra request.
    // A reply often only makes sense next to it, so it is kept with the reply.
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
