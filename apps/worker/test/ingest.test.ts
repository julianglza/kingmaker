import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { chunkText, createDb, getBudgetStatus, migrate, periodBounds, release, reserve, setBudget, settle, type Db } from '@app/core';
import { callTimeOf } from '../src/extract/extract';
import { publicSite, siteIcon } from '../src/avatars';
import { cleanUrl, issueText } from '../src/ingest/email';
import { parseCues, parsePodcastJson, pickTranscript } from '../src/ingest/podcast';
import { recapOverlap, titleKey } from '../src/ingest/recap';
import { isLivesRef, youtubeChannelOf, youtubeFeedUrl, youtubeRef } from '../src/ingest/rss';
import { groupSegments, parseCaptions, processTranscripts, retryDelayMinutes } from '../src/ingest/transcripts';
import { expectedNewPosts } from '../src/ingest/x-list';
import { claimDueFeed, runFeed, tick } from '../src/runner';
import type { Ctx, Feed } from '../src/types';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');
const LIST_ID = '111';

interface FakeX {
  posts: { id: string; author_id: string; text: string; created_at: string; referenced_tweets?: unknown[] }[];
  members: { id: string; username: string; name: string }[];
  /** Accounts the users lookup knows that are not (yet) in the list's member profiles. */
  users?: { id: string; username: string; name: string }[];
  calls: string[];
  failNext?: number;
  /** Posts the lookup by id knows: what list posts quote or reply to. */
  linked?: { id: string; author_id: string; text: string; created_at: string }[];
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** Serves the fake X API (newest first, like the real list timeline) and any registered URLs. */
function fakeFetch(x: FakeX, pages: Map<string, (req: Request) => Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.host === 'api.x.com') {
      x.calls.push(url.pathname + url.search);
      if (x.failNext) {
        const status = x.failNext;
        x.failNext = undefined;
        return new Response('nope', { status });
      }
      if (url.pathname === `/2/lists/${LIST_ID}`) return json({ data: { id: LIST_ID, member_count: x.members.length } });
      if (url.pathname === `/2/lists/${LIST_ID}/members`) return json({ data: x.members, meta: {} });
      if (url.pathname === '/2/users' && x.users) {
        const ids = (url.searchParams.get('ids') ?? '').split(',');
        return json({ data: x.users.filter((u) => ids.includes(u.id)) });
      }
      if (url.pathname === '/2/tweets' && x.linked) {
        const ids = (url.searchParams.get('ids') ?? '').split(',');
        return json({ data: x.linked.filter((t) => ids.includes(t.id)) });
      }
      if (url.pathname === `/2/lists/${LIST_ID}/tweets`) {
        const max = Number(url.searchParams.get('max_results'));
        const offset = Number(url.searchParams.get('pagination_token') ?? 0);
        const sorted = [...x.posts].sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
        const data = sorted.slice(offset, offset + max);
        const next = offset + max < sorted.length ? String(offset + max) : undefined;
        return json({ data, meta: { result_count: data.length, next_token: next } });
      }
      return new Response('not found', { status: 404 });
    }
    const handler = pages.get(url.toString());
    return handler ? handler(req) : new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function post(id: number, author = 'u1', text = `post ${id}`) {
  return { id: String(id), author_id: author, text, created_at: '2026-12-02T10:00:00.000Z' };
}

let db: Db;
let x: FakeX;
let pages: Map<string, (req: Request) => Response>;
let clock: Date;
let ctx: Ctx;

async function addFeed(kind: Feed['kind'], ref: string, config: Record<string, unknown> = {}): Promise<Feed> {
  await db.query(
    `insert into feeds (kind, name, external_ref, config, next_poll_at) values ($1, $2, $3, $4::jsonb, $5)`,
    [kind, `${kind} feed`, ref, JSON.stringify(config), clock.toISOString()],
  );
  return (await claimDueFeed(ctx))!;
}

async function reload(feed: Feed): Promise<Feed> {
  const { rows } = await db.query<Feed>(
    'select id, kind, name, external_ref, config, cursor, poll_interval_seconds, consecutive_failures from feeds where id = $1',
    [feed.id],
  );
  return rows[0]!;
}

async function xSpend(): Promise<number> {
  const status = await getBudgetStatus(db, clock);
  return status.find((b) => b.provider === 'x')!.spentToday;
}

beforeEach(async () => {
  db = await createDb('pglite://memory');
  await migrate(db, MIGRATIONS);
  x = { posts: [], members: [{ id: 'u1', username: 'alice', name: 'Alice' }, { id: 'u2', username: 'bob', name: 'Bob' }], calls: [] };
  pages = new Map();
  clock = new Date('2026-12-02T12:00:00.000Z');
  ctx = {
    db,
    fetch: fakeFetch(x, pages),
    env: { X_BEARER_TOKEN: 'test-token' },
    now: () => clock,
    log: () => {},
    transcribe: async () => ({ lines: null }),
    llm: async () => ({ output: { reviewed: [], signals: [] }, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } }),
  };
});

describe('migrations', () => {
  it('apply once and are idempotent', async () => {
    expect(await migrate(db, MIGRATIONS)).toEqual([]);
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from budgets`);
    expect(rows[0]!.n).toBe(4);
  });
});

describe('budget guard', () => {
  it('refuses spend past the daily ceiling and frees it on release', async () => {
    await setBudget(db, 'x', { dailyLimit: 1, monthlyLimit: 10 });
    const a = await reserve(db, 'x', 'test', 0.6, {}, {}, clock);
    expect(a.ok).toBe(true);
    const b = await reserve(db, 'x', 'test', 0.6, {}, {}, clock);
    expect(b).toMatchObject({ ok: false, reason: 'daily', limit: 1 });
    if (!b.ok) expect(b.resetsAt.toISOString()).toBe('2026-12-03T00:00:00.000Z');
    if (a.ok) await release(db, a.reservation, 'test');
    expect((await reserve(db, 'x', 'test', 0.6, {}, {}, clock)).ok).toBe(true);
  });

  it('counts the settled cost, not the estimate', async () => {
    await setBudget(db, 'x', { dailyLimit: 1, monthlyLimit: 10 });
    const a = await reserve(db, 'x', 'test', 0.9, {}, {}, clock);
    if (a.ok) await settle(db, a.reservation, 0.1);
    expect(await xSpend()).toBeCloseTo(0.1);
    expect((await reserve(db, 'x', 'test', 0.9, {}, {}, clock)).ok).toBe(true);
  });

  it('refuses spend past the monthly cap across days', async () => {
    await setBudget(db, 'x', { dailyLimit: 1, monthlyLimit: 1.5 });
    expect((await reserve(db, 'x', 'test', 1, {}, {}, clock)).ok).toBe(true);
    const nextDay = new Date('2026-12-03T12:00:00.000Z');
    const denied = await reserve(db, 'x', 'test', 1, {}, {}, nextDay);
    expect(denied).toMatchObject({ ok: false, reason: 'monthly' });
    if (!denied.ok) expect(denied.resetsAt.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('blocks everything when disabled', async () => {
    await setBudget(db, 'x', { enabled: false });
    expect(await reserve(db, 'x', 'test', 0.001, {}, {}, clock)).toMatchObject({ ok: false, reason: 'disabled' });
  });

  it('computes cycle bounds around a custom start day', () => {
    const b = periodBounds(new Date('2026-12-02T12:00:00Z'), 15);
    expect(b.cycleStart.toISOString()).toBe('2026-11-15T00:00:00.000Z');
    expect(b.nextCycle.toISOString()).toBe('2026-12-15T00:00:00.000Z');
  });
});

describe('X list ingestion', () => {
  it('first poll syncs members, stores the backfill and records cost', async () => {
    x.posts = Array.from({ length: 30 }, (_, i) => post(1000 + i, i % 2 ? 'u1' : 'u2'));
    const feed = await addFeed('x_list', LIST_ID, { initialBackfill: 20 });
    const run = await runFeed(ctx, feed);

    expect(run).toMatchObject({ status: 'ok', fetched: 20, added: 20 });
    // list lookup 0.005 + 2 members x 0.01 + 20 posts x 0.005
    expect(run.cost).toBeCloseTo(0.125);
    expect(await xSpend()).toBeCloseTo(0.125);
    const items = await db.query<{ handle: string; url: string }>(
      `select s.handle, i.url from items i join sources s on s.id = i.source_id order by i.external_id desc limit 1`,
    );
    expect(items.rows[0]).toEqual({ handle: 'alice', url: 'https://x.com/alice/status/1029' });
    expect((await reload(feed)).cursor).toMatchObject({ lastSeenId: '1029' });
  });

  it('later polls add only new posts and do not pay twice for posts read the same day', async () => {
    x.posts = Array.from({ length: 10 }, (_, i) => post(1000 + i));
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);
    const before = await xSpend();

    clock = new Date('2026-12-02T12:15:00.000Z');
    x.posts.push(post(2000), post(2001));
    const run = await runFeed(ctx, await reload(feed));
    expect(run).toMatchObject({ status: 'ok', added: 2 });
    expect(run.fetched).toBeGreaterThan(2);
    expect((await xSpend()) - before).toBeCloseTo(2 * 0.005);
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from items`);
    expect(rows[0]!.n).toBe(12);
  });

  it('pays again for an old post re-read on a later UTC day', async () => {
    x.posts = Array.from({ length: 10 }, (_, i) => post(1000 + i));
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);

    clock = new Date('2026-12-03T00:10:00.000Z');
    const run = await runFeed(ctx, await reload(feed));
    expect(run.added).toBe(0);
    expect(run.cost).toBeCloseTo(run.fetched * 0.005);
  });

  it('pages back until it reaches posts it already has', async () => {
    x.posts = Array.from({ length: 5 }, (_, i) => post(1000 + i));
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);

    clock = new Date('2026-12-02T12:15:00.000Z');
    for (let i = 0; i < 150; i++) x.posts.push(post(3000 + i));
    const run = await runFeed(ctx, await reload(feed));
    expect(run.added).toBe(150);
    expect((await reload(feed)).cursor).toMatchObject({ lastSeenId: '3149' });
  });

  it('makes no API call when the budget cannot cover the request', async () => {
    x.posts = Array.from({ length: 10 }, (_, i) => post(1000 + i));
    await setBudget(db, 'x', { dailyLimit: 0.001 });
    const feed = await addFeed('x_list', LIST_ID);
    const run = await runFeed(ctx, feed);

    expect(run).toMatchObject({ status: 'budget_blocked', fetched: 0, cost: 0 });
    expect(x.calls).toEqual([]);
    const { rows } = await db.query<{ next_poll_at: Date; last_error: string }>(
      'select next_poll_at, last_error from feeds where id = $1',
      [feed.id],
    );
    expect(rows[0]!.last_error).toBe('budget:daily');
    expect(new Date(rows[0]!.next_poll_at).toISOString()).toBe('2026-12-03T00:00:00.000Z');

    // Raising the limit wakes the parked feed.
    await setBudget(db, 'x', { dailyLimit: 2 }, clock);
    expect((await tick(ctx)).runs[0]).toMatchObject({ status: 'ok', added: 10 });
  });

  it('stops mid-catch-up when the ceiling is reached and keeps what it paid for', async () => {
    x.posts = Array.from({ length: 5 }, (_, i) => post(1000 + i));
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);
    const spentSoFar = await xSpend();

    clock = new Date('2026-12-02T12:15:00.000Z');
    for (let i = 0; i < 150; i++) x.posts.push(post(3000 + i));
    // Room for the first small page only; the next 100-post page (0.50) does not fit.
    await setBudget(db, 'x', { dailyLimit: spentSoFar + 0.1 });
    const run = await runFeed(ctx, await reload(feed));
    expect(run.status).toBe('ok');
    expect(run.added).toBeGreaterThan(0);
    expect(run.added).toBeLessThan(150);
    expect(await xSpend()).toBeLessThanOrEqual(spentSoFar + 0.1 + 1e-9);
    const { rows } = await db.query<{ meta: { gap?: string } }>(
      'select meta from ingest_runs order by started_at desc limit 1',
    );
    expect(rows[0]!.meta.gap).toBe('budget:daily');
  });

  it('releases the reservation and backs off when the API fails', async () => {
    x.posts = [post(1000)];
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);
    const before = await xSpend();

    clock = new Date('2026-12-02T12:15:00.000Z');
    x.failNext = 503;
    const run = await runFeed(ctx, await reload(feed));
    expect(run.status).toBe('error');
    expect(run.error).toContain('503');
    expect(await xSpend()).toBeCloseTo(before);
    const after = await reload(feed);
    expect(after.consecutive_failures).toBe(1);
    expect(after.cursor).toMatchObject({ lastSeenId: '1000' });
  });

  it('stores reposts but keeps them out of extraction, and files unknown authors under a placeholder', async () => {
    x.posts = [
      { ...post(1000, 'u1'), referenced_tweets: [{ type: 'retweeted', id: '5' }] },
      post(1001, 'stranger'),
    ];
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);
    const { rows } = await db.query<{ external_id: string; kind: string; extraction_status: string; name: string }>(
      `select i.external_id, i.kind, i.extraction_status, s.name
         from items i join sources s on s.id = i.source_id order by i.external_id`,
    );
    expect(rows[0]).toMatchObject({ kind: 'repost', extraction_status: 'skipped' });
    expect(rows[1]).toMatchObject({ kind: 'post', extraction_status: 'pending', name: 'X user stranger' });
    expect((await reload(feed)).cursor).toMatchObject({ unknownAuthors: true });
  });

  it('looks up an author added to the list since its members were read, instead of leaving a placeholder', async () => {
    x.posts = [post(1001, 'grains')];
    x.users = [{ id: 'grains', username: 'Grains_BTC', name: 'Grains' }];
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);
    const { rows } = await db.query<{ name: string; handle: string; meta: Record<string, unknown> }>(`select name, handle, meta from sources where external_id = 'grains'`);
    expect(rows[0]).toMatchObject({ name: 'Grains', handle: 'Grains_BTC' });
    expect(rows[0]!.meta).not.toHaveProperty('placeholder');
    expect((await reload(feed)).cursor).toMatchObject({ unknownAuthors: false });
  });

  it('fills in a gap left by a long pause over the next polls instead of skipping it', async () => {
    // Enough budget for the whole gap: this is about paging back, not the spend limit.
    await setBudget(db, 'x', { dailyLimit: 10, monthlyLimit: 100 });
    x.posts = Array.from({ length: 5 }, (_, i) => post(1000 + i));
    const feed = await addFeed('x_list', LIST_ID);
    await runFeed(ctx, feed);

    // A long pause: far more new posts than one poll's three pages reach.
    clock = new Date('2026-12-02T12:15:00.000Z');
    for (let i = 0; i < 450; i++) x.posts.push(post(5000 + i));
    await runFeed(ctx, await reload(feed));
    const stored = async () => (await db.query<{ n: number }>(`select count(*)::int as n from items where platform = 'x'`)).rows[0]!.n;
    expect(await stored()).toBeLessThan(455);
    expect((await reload(feed)).cursor).toHaveProperty('gap');

    // The next polls have nothing new, so they spend their pages going back through the gap.
    for (let i = 0; i < 3 && (await reload(feed)).cursor.gap; i++) {
      clock = new Date(clock.getTime() + 15 * 60_000);
      await runFeed(ctx, await reload(feed));
    }
    expect(await stored()).toBe(455);
    expect((await reload(feed)).cursor).not.toHaveProperty('gap');
  });

  it('looks up what new posts quote or reply to once, and never again for posts it already has', async () => {
    const quoting = (id: number, ref: string, type: 'quoted' | 'replied_to') => ({ ...post(id), referenced_tweets: [{ type, id: ref }] });
    x.linked = [post(9001, 'u9', 'the quoted post'), post(9002, 'u9', 'the post replied to')];
    x.posts = [post(1000), quoting(1001, '9001', 'quoted'), quoting(1002, '9002', 'replied_to')];
    const feed = await addFeed('x_list', LIST_ID, { expandQuotes: true });
    await runFeed(ctx, feed);

    const lookups = () => x.calls.filter((c) => c.startsWith('/2/tweets?'));
    expect(lookups()).toHaveLength(1);
    // The list's own request no longer asks for linked posts.
    expect(x.calls.find((c) => c.startsWith(`/2/lists/${LIST_ID}/tweets`))).not.toContain('referenced_tweets.id');
    const raw = await db.query<{ external_id: string; raw: { quoted?: { text: string }; replied?: { text: string } } }>(
      `select external_id, raw from items where external_id in ('1001', '1002') order by external_id`,
    );
    expect(raw.rows[0]!.raw.quoted?.text).toBe('the quoted post');
    expect(raw.rows[1]!.raw.replied?.text).toBe('the post replied to');

    // A later poll that reads the same posts again (and one new plain post) looks nothing up.
    clock = new Date('2026-12-02T12:05:00.000Z');
    x.posts.push(post(1003));
    const before = await xSpend();
    await runFeed(ctx, await reload(feed));
    expect(lookups()).toHaveLength(1);
    expect((await xSpend()) - before).toBeCloseTo(0.005);
  });

  it('keeps new posts when the lookup of what they quote fails', async () => {
    x.posts = [{ ...post(1000), referenced_tweets: [{ type: 'quoted' as const, id: '9001' }] }];
    const feed = await addFeed('x_list', LIST_ID, { expandQuotes: true });
    // No lookup data: the fake answers 404 for /2/tweets, as a failing API would.
    const run = await runFeed(ctx, feed);
    expect(run).toMatchObject({ status: 'ok', added: 1 });
  });

  it('sizes requests to the expected volume', () => {
    expect(expectedNewPosts(10, 0.25)).toBe(7);
    expect(expectedNewPosts(0, 0.25)).toBe(5);
    expect(expectedNewPosts(500, 1)).toBe(100);
  });
});

const RSS = (items: string) => `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>Macro Notes</title><link>https://example.com</link><description>Weekly macro</description>
${items}</channel></rss>`;
const rssItem = (n: number, day: string, body = `<p>Issue ${n} body with <a href="https://e.com">a link</a>.</p>`) =>
  `<item><title>Issue ${n}</title><link>https://example.com/p/${n}</link><guid>g${n}</guid>
   <pubDate>${new Date(day).toUTCString()}</pubDate><content:encoded><![CDATA[${body}]]></content:encoded></item>`;

describe('newsletter ingestion', () => {
  const url = 'https://example.com/feed';

  it('backfills the newest issues only, then picks up new ones and honours 304', async () => {
    let xml = RSS([1, 2, 3, 4].map((n) => rssItem(n, `2026-11-0${n}`)).join(''));
    pages.set(url, (req) =>
      req.headers.get('if-none-match') === 'v1' && xml.includes('Issue 4') && !xml.includes('Issue 5')
        ? new Response(null, { status: 304 })
        : new Response(xml, { headers: { etag: xml.includes('Issue 5') ? 'v2' : 'v1' } }),
    );
    const feed = await addFeed('rss', url, { initialBackfill: 2 });

    expect(await runFeed(ctx, feed)).toMatchObject({ status: 'ok', added: 2, cost: 0 });
    expect(await runFeed(ctx, await reload(feed))).toMatchObject({ status: 'not_modified', added: 0 });

    xml = RSS([1, 2, 3, 4, 5].map((n) => rssItem(n, `2026-11-0${n}`)).join(''));
    expect(await runFeed(ctx, await reload(feed))).toMatchObject({ status: 'ok', added: 1 });

    const { rows } = await db.query<{ title: string; text: string; name: string }>(
      `select i.title, i.text, s.name from items i join sources s on s.id = i.source_id order by i.published_at`,
    );
    expect(rows.map((r) => r.title)).toEqual(['Issue 3', 'Issue 4', 'Issue 5']);
    expect(rows[0]).toMatchObject({ text: 'Issue 3 body with a link.', name: 'Macro Notes' });
  });

  it('splits long issues into segments', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `<p>${`Paragraph ${i} `.repeat(30)}</p>`).join('');
    pages.set(url, () => new Response(RSS(rssItem(1, '2026-11-01', long))));
    const feed = await addFeed('rss', url);
    await runFeed(ctx, feed);
    const { rows } = await db.query<{ n: number; longest: number }>(
      `select count(*)::int as n, max(length(text))::int as longest from item_segments`,
    );
    expect(rows[0]!.n).toBeGreaterThan(1);
    expect(rows[0]!.longest).toBeLessThanOrEqual(6000);
  });
});

describe('video transcripts', () => {
  const channel = 'UCabcdefghijklmnopqrstuv';
  const atom = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
    xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom"><title>The Show</title>
    <entry><id>yt:video:vid1</id><yt:videoId>vid1</yt:videoId><title>Episode 1</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=vid1"/><published>2026-12-01T10:00:00+00:00</published>
      <media:group><media:description>Show notes</media:description></media:group></entry>
    <entry><id>yt:video:short1</id><yt:videoId>short1</yt:videoId><title>Clip</title>
      <link rel="alternate" href="https://www.youtube.com/shorts/short1"/><published>2026-12-01T11:00:00+00:00</published></entry>
  </feed>`;

  it('reads a feed again at its usual time when its server fails, and waits longer only for other errors', async () => {
    const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
    const nextPoll = async (id: string) =>
      (await db.query<{ next_poll_at: Date; last_error: string | null }>('select next_poll_at, last_error from feeds where id = $1', [id])).rows[0]!;

    pages.set(url, () => new Response('unavailable', { status: 503 }));
    const feed = await addFeed('youtube', channel);
    expect(await runFeed(ctx, feed)).toMatchObject({ status: 'error' });
    let after = await reload(feed);
    expect(after.consecutive_failures).toBe(0);
    let row = await nextPoll(feed.id);
    expect(row.last_error).toContain('503');
    expect(new Date(row.next_poll_at).getTime()).toBe(clock.getTime() + feed.poll_interval_seconds * 1000);

    pages.set(url, () => new Response('gone', { status: 404 }));
    expect(await runFeed(ctx, after)).toMatchObject({ status: 'error' });
    after = await reload(feed);
    expect(after.consecutive_failures).toBe(1);
    row = await nextPoll(feed.id);
    expect(new Date(row.next_poll_at).getTime()).toBe(clock.getTime() + feed.poll_interval_seconds * 2000);
  }, 15_000);

  it('holds a video back from extraction until its transcript arrives', async () => {
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`, () => new Response(atom));
    const feed = await addFeed('youtube', channel);
    expect(await runFeed(ctx, feed)).toMatchObject({ status: 'ok', added: 1 });

    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 0, retrying: 1, unavailable: 0, airing: 0 });
    // Not retried before its backoff elapses.
    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 0, retrying: 0, unavailable: 0, airing: 0 });

    clock = new Date(clock.getTime() + 31 * 60_000);
    ctx.transcribe = async (id) => {
      expect(id).toBe('vid1');
      return {
        lines: [
          { startSeconds: 0, endSeconds: 2, text: 'Welcome back.' },
          { startSeconds: 2, endSeconds: 5, text: 'I am long SOL here.' },
        ],
      };
    };
    expect(await processTranscripts(ctx)).toEqual({ ready: 1, skipped: 0, retrying: 0, unavailable: 0, airing: 0 });
    const { rows } = await db.query<{ text: string; content_status: string; segments: number }>(
      `select text, content_status, (select count(*)::int from item_segments s where s.item_id = items.id) as segments from items`,
    );
    expect(rows[0]).toEqual({ text: 'Welcome back. I am long SOL here.', content_status: 'ready', segments: 1 });
  });

  it('drops clips shorter than the feed minimum and filters by title', async () => {
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`, () => new Response(atom));
    const feed = await addFeed('youtube', channel, { minDurationSeconds: 600 });
    await runFeed(ctx, feed);
    ctx.transcribe = async () => ({ lines: [{ startSeconds: 0, endSeconds: 45, text: 'A short clip.' }] });
    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 1, retrying: 0, unavailable: 0, airing: 0 });
    const { rows } = await db.query<{ extraction_status: string; segments: number }>(
      `select extraction_status, (select count(*)::int from item_segments s where s.item_id = items.id) as segments from items`,
    );
    expect(rows[0]).toEqual({ extraction_status: 'skipped', segments: 0 });

    const other = 'UCzyxwvutsrqponmlkjihgfe';
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${other}`, () => new Response(atom));
    const filtered = await addFeed('youtube', other, { titleInclude: 'Diet' });
    expect(await runFeed(ctx, filtered)).toMatchObject({ status: 'ok', added: 0 });
  });

  it('gives up after repeated failures and skips extraction', async () => {
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`, () => new Response(atom));
    await runFeed(ctx, await addFeed('youtube', channel));
    for (let i = 0; i < 10; i++) {
      await processTranscripts(ctx);
      clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    }
    const { rows } = await db.query<{ content_status: string; extraction_status: string }>(
      'select content_status, extraction_status from items',
    );
    expect(rows[0]).toEqual({ content_status: 'unavailable', extraction_status: 'skipped' });
  });

  it('follows a channel\'s Live tab, waits out a stream on air and dates it from its real start', async () => {
    const lives = youtubeRef(channel, 'lives');
    const playlist = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
      xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom"><title>Live streams</title>
      <entry><id>yt:video:live1</id><yt:videoId>live1</yt:videoId><title>Market Open</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=live1"/><author><name>The Channel</name></author>
        <published>2026-12-01T14:00:00+00:00</published></entry>
    </feed>`;
    pages.set(`https://www.youtube.com/feeds/videos.xml?playlist_id=${lives}`, () => new Response(playlist));
    expect(await runFeed(ctx, await addFeed('youtube', lives))).toMatchObject({ status: 'ok', added: 1 });
    // The show is the channel, named after it rather than after the tab.
    const show = await db.query<{ external_id: string; name: string }>(`select external_id, name from sources where kind = 'show'`);
    expect(show.rows).toEqual([{ external_id: channel, name: 'The Channel' }]);

    ctx.transcribe = async () => ({ lines: null, stream: 'live', startedAt: new Date('2026-12-01T13:30:00Z') });
    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 0, retrying: 0, unavailable: 0, airing: 1 });
    const waiting = await db.query<{ content_attempts: number; next: Date }>(`select content_attempts, content_next_attempt_at as next from items`);
    expect(waiting.rows[0]!.content_attempts).toBe(0);
    expect(new Date(waiting.rows[0]!.next).getTime() - clock.getTime()).toBe(10 * 60_000);

    clock = new Date(clock.getTime() + 11 * 60_000);
    ctx.transcribe = async () => ({
      lines: [{ startSeconds: 0, endSeconds: 7200, text: 'Long BTC here.' }],
      stream: 'ended',
      startedAt: new Date('2026-12-01T13:30:00Z'),
    });
    expect(await processTranscripts(ctx)).toEqual({ ready: 1, skipped: 0, retrying: 0, unavailable: 0, airing: 0 });
    const { rows } = await db.query<{ published_at: Date; raw: { live?: boolean; startedAt?: string } }>(`select published_at, raw from items`);
    expect(new Date(rows[0]!.published_at).toISOString()).toBe('2026-12-01T13:30:00.000Z');
    expect(rows[0]!.raw).toMatchObject({ live: true, startedAt: '2026-12-01T13:30:00.000Z' });
  });

  it('maps a channel to its tab feeds and back', () => {
    expect(youtubeRef(channel, 'lives')).toBe('UULVabcdefghijklmnopqrstuv');
    expect(youtubeRef(channel, 'videos')).toBe('UULFabcdefghijklmnopqrstuv');
    expect(youtubeRef(channel)).toBe(channel);
    expect(youtubeChannelOf('UULVabcdefghijklmnopqrstuv')).toBe(channel);
    expect(youtubeChannelOf(channel)).toBe(channel);
    expect(isLivesRef(youtubeRef(channel, 'lives'))).toBe(true);
    expect(isLivesRef(youtubeRef(channel, 'videos'))).toBe(false);
    expect(youtubeFeedUrl('UULFabcdefghijklmnopqrstuv')).toBe('https://www.youtube.com/feeds/videos.xml?playlist_id=UULFabcdefghijklmnopqrstuv');
    expect(youtubeFeedUrl(channel)).toBe(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`);
  });

  it('retries captions every 15 minutes for the first hour, then backs off to 4 hours', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(retryDelayMinutes)).toEqual([15, 15, 15, 15, 30, 60, 120, 240, 240]);
  });

  it('times a stream\'s call from the stream start plus its offset, and anything else from publication', () => {
    const published = '2026-12-01T18:45:00Z';
    expect(callTimeOf({ published_at: published, raw: { startedAt: '2026-12-01T13:43:00.000Z' } }, 3600)).toEqual({ at: '2026-12-01T14:43:00.000Z', estimated: false });
    expect(callTimeOf({ published_at: published, raw: { startedAt: '2026-12-01T13:43:00.000Z' } }, null).at).toBe('2026-12-01T18:45:00.000Z');
    expect(callTimeOf({ published_at: published, raw: {} }, 3600).at).toBe('2026-12-01T18:45:00.000Z');
  });

  it('places a recap\'s call at the same share of the live it was cut from, marked as an estimate', () => {
    const recap = { published_at: '2026-12-02T08:00:00Z', raw: { liveStartedAt: '2026-12-01T13:40:00.000Z', liveEndedAt: '2026-12-01T16:10:00.000Z', recapSeconds: 2700 } };
    // 1,080 s of a 2,700 s recap is 40% in; 40% of a 150-minute live is 60 minutes.
    expect(callTimeOf(recap, 1080)).toEqual({ at: '2026-12-01T14:40:00.000Z', estimated: true });
    expect(callTimeOf(recap, 99_999)).toEqual({ at: '2026-12-01T16:10:00.000Z', estimated: true });
    expect(callTimeOf(recap, null)).toEqual({ at: '2026-12-01T14:55:00.000Z', estimated: true });
  });

  it('parses json3 and XML captions and groups them into passages', () => {
    const json3 = JSON.stringify({ events: [{ tStartMs: 1200, dDurationMs: 2000, segs: [{ utf8: 'Hello\nthere' }] }, { tStartMs: 5000 }] });
    expect(parseCaptions(json3)).toEqual([{ startSeconds: 1.2, endSeconds: 3.2, text: 'Hello there' }]);
    const xml = '<transcript><text start="1.5" dur="2">It&#39;s &amp; on</text></transcript>';
    expect(parseCaptions(xml)).toEqual([{ startSeconds: 1.5, endSeconds: 3.5, text: "It's & on" }]);
    const grouped = groupSegments(
      [{ startSeconds: 0, endSeconds: 1, text: 'aaaa' }, { startSeconds: 1, endSeconds: 2, text: 'bbbb' }, { startSeconds: 2, endSeconds: 3, text: 'cccc' }],
      10,
    );
    expect(grouped).toEqual([
      { text: 'aaaa bbbb', startSeconds: 0, endSeconds: 2 },
      { text: 'cccc', startSeconds: 2, endSeconds: 3 },
    ]);
  });
});

describe('podcasts and recaps', () => {
  const channel = 'UCabcdefghijklmnopqrstuv';
  const lives = 'UULVabcdefghijklmnopqrstuv';
  const podcastUrl = 'https://pod.test/feed.xml';
  const started = new Date('2026-12-01T13:40:00Z');
  const ended = new Date('2026-12-01T16:10:00Z');
  const liveTalk =
    'good morning everyone the market just opened and bitcoin is getting crushed again this morning ' +
    'i think we have one more leg down before any real bounce so i am staying short here into the close ' +
    'the miners are capitulating and the funding rates are still far too positive for a bottom ' +
    'my plan is simple stay patient keep the shorts on and buy spot only once we flush below fifty thousand';

  function liveFeed(videos: { id: string; title: string }[]) {
    const entries = videos
      .map((v) => `<entry><id>yt:video:${v.id}</id><yt:videoId>${v.id}</yt:videoId><title>${v.title}</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=${v.id}"/><author><name>The Channel</name></author>
        <published>2026-12-01T14:00:00+00:00</published></entry>`)
      .join('');
    return `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom"><title>Live streams</title>${entries}</feed>`;
  }

  function podcastFeed(episodes: { guid: string; title: string; transcript: string }[]) {
    const items = episodes
      .map((e) => `<item><guid>${e.guid}</guid><title>${e.title}</title><link>https://pod.test/${e.guid}</link>
        <pubDate>Wed, 02 Dec 2026 08:00:00 GMT</pubDate>
        <podcast:transcript url="${e.transcript}.html" type="text/html"/>
        <podcast:transcript url="${e.transcript}" type="application/json"/></item>`)
      .join('');
    return `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>The Channel Podcast</title>${items}</channel></rss>`;
  }

  /** A word-per-segment JSON transcript, as Buzzsprout publishes them, one second per word. */
  function wordTranscript(text: string, speaker = 'SPEAKER_00', total?: number) {
    const words = text.split(' ');
    const step = total ? total / words.length : 1;
    return JSON.stringify({
      version: '1.0.0',
      segments: words.map((body, i) => ({ speaker, startTime: i * step, endTime: (i + 1) * step, body })),
    });
  }

  async function addLive(id: string, title: string, lines: { startSeconds: number; endSeconds: number; text: string }[] | null) {
    pages.set(`https://www.youtube.com/feeds/videos.xml?playlist_id=${lives}`, () => new Response(liveFeed([{ id, title }])));
    await runFeed(ctx, await addFeed('youtube', lives));
    ctx.transcribe = async () => ({ lines, stream: 'ended', startedAt: started, endedAt: ended });
    await processTranscripts(ctx);
    const { rows } = await db.query<{ id: string }>(`select id from items where external_id = $1`, [id]);
    return rows[0]!.id;
  }

  async function addRecap(title: string, transcript: string) {
    pages.set(podcastUrl, () => new Response(podcastFeed([{ guid: 'ep1', title, transcript: 'https://pod.test/ep1.json' }])));
    pages.set('https://pod.test/ep1.json', () => new Response(transcript));
    expect(await runFeed(ctx, await addFeed('podcast', podcastUrl, { channel, recapPattern: 'Stream Recap' }))).toMatchObject({ status: 'ok', added: 1 });
    clock = new Date(clock.getTime() + 60_000);
    await processTranscripts(ctx);
    const { rows } = await db.query<{ id: string; source_id: string; extraction_status: string; text: string; raw: Record<string, unknown> }>(
      `select id, source_id, extraction_status, text, raw from items where platform = 'podcast'`,
    );
    return rows[0]!;
  }

  it('keeps a stream\'s real start and end even when it has no captions', async () => {
    const id = await addLive('live1', 'MARKET OPEN', null);
    const { rows } = await db.query<{ published_at: Date; raw: Record<string, unknown>; content_status: string }>(
      `select published_at, raw, content_status from items where id = $1`,
      [id],
    );
    expect(rows[0]!.content_status).toBe('pending_transcript');
    expect(new Date(rows[0]!.published_at).toISOString()).toBe(started.toISOString());
    expect(rows[0]!.raw).toMatchObject({ live: true, startedAt: started.toISOString(), endedAt: ended.toISOString() });
  });

  it('reads a recap in place of a live that has no captions, timed back into the live', async () => {
    const liveId = await addLive('live1', 'MARKET OPEN', null);
    const recap = await addRecap('Bitcoin Is Cooked [Stream Recap]', wordTranscript(liveTalk, 'SPEAKER_00', 2700));
    expect(recap.extraction_status).toBe('pending');
    expect(recap.text.startsWith('Speaker 1: good morning everyone')).toBe(true);
    expect(recap.raw).toMatchObject({
      recap: true,
      recapOf: liveId,
      liveStartedAt: started.toISOString(),
      liveEndedAt: ended.toISOString(),
      recapSeconds: 2700,
    });
    // Credited to the show the YouTube channel already is, not to a new podcast source.
    const show = await db.query<{ external_id: string }>(`select external_id from sources where id = $1`, [recap.source_id]);
    expect(show.rows[0]!.external_id).toBe(channel);
  });

  it('skips a recap of a live that was already read', async () => {
    await addLive('live1', 'MARKET OPEN', [{ startSeconds: 0, endSeconds: 9000, text: `intro chatter about the weekend ${liveTalk} and that is the show` }]);
    const recap = await addRecap('Bitcoin Is Cooked [Stream Recap]', wordTranscript(liveTalk.replace('crushed', 'smashed')));
    expect(recap.extraction_status).toBe('skipped');
    expect(recap.raw).toMatchObject({ skipped: 'live_was_read' });
  });

  it('reads one copy of an episode posted to both YouTube and the podcast, but every stream', async () => {
    const videos = 'UULFabcdefghijklmnopqrstuv';
    const upload = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom"><title>Videos</title>
      <entry><id>yt:video:vid9</id><yt:videoId>vid9</yt:videoId><title>Jordi Alexander’s $100M Trade</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=vid9"/><author><name>The Channel</name></author>
        <published>2026-12-02T07:00:00+00:00</published></entry></feed>`;
    pages.set(`https://www.youtube.com/feeds/videos.xml?playlist_id=${videos}`, () => new Response(upload));
    await runFeed(ctx, await addFeed('youtube', videos));
    ctx.transcribe = async () => ({ lines: [{ startSeconds: 0, endSeconds: 600, text: 'An interview.' }] });
    await processTranscripts(ctx);
    const episode = await addRecap('Jordi Alexander&#39;s $100M Trade', wordTranscript('an interview'));
    expect(episode.extraction_status).toBe('skipped');
    expect(episode.raw).toHaveProperty('duplicateOf');

    // A copy dropped unread (too short for its feed) does not stop the other from being read.
    const clips = 'UULFzyxwvutsrqponmlkjihgfe';
    pages.set(`https://www.youtube.com/feeds/videos.xml?playlist_id=${clips}`, () => new Response(upload.replace(/vid9/g, 'vid10').replace('Jordi Alexander’s $100M Trade', 'A Short Talk')));
    await runFeed(ctx, await addFeed('youtube', clips, { minDurationSeconds: 3600 }));
    await processTranscripts(ctx);
    await db.query(`update items set source_id = $1 where external_id = 'vid10'`, [episode.source_id]);
    pages.set(podcastUrl, () => new Response(podcastFeed([{ guid: 'ep2', title: 'A Short Talk', transcript: 'https://pod.test/ep2.json' }])));
    pages.set('https://pod.test/ep2.json', () => new Response(wordTranscript('a short talk')));
    const podcast = (await db.query<Feed>(`select id, kind, name, external_ref, config, cursor, poll_interval_seconds, consecutive_failures from feeds where kind = 'podcast'`)).rows[0]!;
    await runFeed(ctx, podcast);
    clock = new Date(clock.getTime() + 60_000);
    await processTranscripts(ctx);
    const talk = await db.query<{ platform: string; extraction_status: string }>(`select platform, extraction_status from items where title = 'A Short Talk' order by platform`);
    expect(talk.rows).toEqual([{ platform: 'podcast', extraction_status: 'pending' }, { platform: 'youtube', extraction_status: 'skipped' }]);

    // Two streams under one title on one day are two streams.
    const both = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom"><title>Live streams</title>
      ${['s1', 's2'].map((id) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>EMERGENCY STREAM</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><author><name>The Channel</name></author>
        <published>2026-12-02T09:00:00+00:00</published></entry>`).join('')}</feed>`;
    pages.set(`https://www.youtube.com/feeds/videos.xml?playlist_id=${lives}`, () => new Response(both));
    await runFeed(ctx, await addFeed('youtube', lives));
    ctx.transcribe = async () => ({ lines: [{ startSeconds: 0, endSeconds: 1200, text: 'Live talk.' }], stream: 'ended', startedAt: started, endedAt: ended });
    await processTranscripts(ctx);
    const streams = await db.query<{ extraction_status: string }>(`select extraction_status from items where title = 'EMERGENCY STREAM'`);
    expect(streams.rows.map((r) => r.extraction_status)).toEqual(['pending', 'pending']);
  });

  it('parses transcripts and matches titles', () => {
    const json = JSON.stringify({
      segments: [
        { speaker: 'SPEAKER_00', startTime: 0, endTime: 1, body: 'Welcome' },
        { speaker: 'SPEAKER_00', startTime: 1, endTime: 2, body: 'back.' },
        { speaker: 'SPEAKER_01', startTime: 2, endTime: 3, body: 'Thanks.' },
      ],
    });
    expect(parsePodcastJson(json)).toEqual([
      { startSeconds: 0, endSeconds: 2, text: 'Speaker 1: Welcome back.' },
      { startSeconds: 2, endSeconds: 3, text: 'Speaker 2: Thanks.' },
    ]);
    const vtt = 'WEBVTT\n\n00:00:01.500 --> 00:00:03.000\n<v Host>Long gold.\n\n00:01:00.000 --> 00:01:02.000\nAnd silver.';
    expect(parseCues(vtt)).toEqual([
      { startSeconds: 1.5, endSeconds: 3, text: 'Host: Long gold.' },
      { startSeconds: 60, endSeconds: 62, text: 'And silver.' },
    ]);
    expect(
      pickTranscript([
        { $: { url: 'a.html', type: 'text/html' } },
        { $: { url: 'a.vtt', type: 'text/vtt' } },
        { $: { url: 'a.json', type: 'application/json' } },
      ]),
    ).toEqual({ url: 'a.json', type: 'application/json' });
    expect(pickTranscript([{ $: { url: 'a.html', type: 'text/html' } }])).toBeNull();
    expect(titleKey('Jordi Alexander&#39;s $100M NBIS Trade [Stream Recap]')).toBe(titleKey('Jordi Alexander’s $100M NBIS Trade [Stream Recap]'));
    expect(recapOverlap('one two three four five', 'zero one two three four five six')).toBe(1);
    expect(recapOverlap('one two three four five', 'six seven eight nine ten')).toBe(0);
  });
});

describe('email newsletters', () => {
  const inbox = 'letters@test.com';
  const body = (lines: string[]) => lines.join('\r\n');

  function message(opts: { from: string; subject: string; html: string; id: string; auth?: string; listId?: string; date?: string; bulk?: boolean }) {
    return body([
      `Authentication-Results: mx.test; dkim=${opts.auth ?? 'pass'} header.d=sender.test; spf=${opts.auth ?? 'pass'}`,
      `From: ${opts.from}`,
      `To: ${inbox}`,
      `Subject: ${opts.subject}`,
      `Date: ${opts.date ?? 'Tue, 01 Dec 2026 13:00:00 +0000'}`,
      `Message-ID: <${opts.id}@sender.test>`,
      ...(opts.listId ? [`List-Id: Bankless <${opts.listId}>`] : []),
      ...(opts.bulk === false ? [] : ['List-Unsubscribe: <https://sender.test/unsubscribe?token=SECRET>']),
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      opts.html,
    ]);
  }

  const issue = message({
    from: 'Bankless <bankless@substack.com>',
    subject: 'The ETH trade is back',
    id: 'issue-1',
    listId: 'bankless.substack.com',
    html: `<html><body>
      <p><a href="https://substack.com/app-link/post?publication_id=1&amp;post_id=2&amp;token=SECRET&amp;r=abc">View in browser</a></p>
      <h1>The ETH trade is back</h1>
      <p>We think ETH outperforms from here. I am long ETH into the upgrade, target 5,000.</p>
      ${'<p>More analysis about the market structure and why flows are turning.</p>'.repeat(8)}
      <p><a href="https://bankless.substack.com/p/the-eth-trade-is-back?utm_source=email&amp;token=SECRET">Read on the site</a></p>
      <p>This email was sent to ${inbox}. <a href="https://bankless.substack.com/unsubscribe?token=SECRET">Unsubscribe</a></p>
      <p>© 2026 Bankless, 123 Main Street</p>
    </body></html>`,
  });
  const confirmation = message({
    from: 'Macro Notes <hello@macronotes.test>',
    subject: 'Confirm your subscription to Macro Notes',
    id: 'confirm-1',
    html: '<p>One click and you are in.</p><p><a href="https://macronotes.test/confirm?token=ABC">Yes, subscribe me</a></p>',
    // Confirmations are often sent one-off, without an unsubscribe header; they are still kept.
    bulk: false,
  });
  const alert = message({ from: 'Google <no-reply@accounts.google.com>', subject: 'Security alert', id: 'alert-1', html: '<p>App password created</p>', bulk: false });
  const tips = message({ from: 'Google <no-reply@google.com>', subject: 'Review your account settings', id: 'tips-1', html: '<p>Tips for your new account</p>' });
  const personal = message({ from: 'A Friend <friend@mail.test>', subject: 'lunch?', id: 'personal-1', html: '<p>long lunch</p>', bulk: false });
  const spoofed = message({ from: 'Bankless <bankless@substack.com>', subject: 'Send me your keys', id: 'spoof-1', auth: 'fail', html: '<p>Long everything</p>' });

  function mailbox(messages: { uid: number; raw: string }[]) {
    const seen: { uidValidity: string | null; lastUid: number | null }[] = [];
    ctx.mailbox = async (_feed, after) => {
      seen.push({ uidValidity: after.uidValidity, lastUid: after.lastUid });
      return { uidValidity: '7', messages: messages.filter((m) => after.lastUid === null || m.uid > after.lastUid).map((m) => ({ ...m, receivedAt: clock })) };
    };
    return seen;
  }

  it('stores each issue under its newsletter, cleaned, and keeps confirmations out of the feed', async () => {
    const seen = mailbox([
      { uid: 1, raw: issue },
      { uid: 2, raw: confirmation },
      { uid: 3, raw: spoofed },
      // Not newsletters: the mailbox provider's own mail, bulk or not, and personal mail.
      { uid: 4, raw: alert },
      { uid: 5, raw: tips },
      { uid: 6, raw: personal },
    ]);
    const feed = await addFeed('email', inbox);
    expect(await runFeed(ctx, feed)).toMatchObject({ status: 'ok', added: 2 });

    const items = await db.query<{ title: string; text: string; url: string | null; extraction_status: string; raw: Record<string, unknown>; source: string; external_id: string }>(
      `select i.title, i.text, i.url, i.extraction_status, i.raw, s.name as source, s.external_id
         from items i join sources s on s.id = i.source_id where i.platform = 'email' order by i.title`,
    );
    const [confirm, eth] = items.rows;
    expect(eth).toMatchObject({ title: 'The ETH trade is back', source: 'Bankless', external_id: 'list:bankless.substack.com', extraction_status: 'pending' });
    expect(eth!.text).toContain('I am long ETH into the upgrade, target 5,000.');
    // The frame, the footer and the inbox's own address are gone; the link to the issue has no token.
    expect(eth!.text).not.toMatch(/View in browser|Unsubscribe|© 2026|letters@test\.com/);
    expect(eth!.url).toBe('https://bankless.substack.com/p/the-eth-trade-is-back');
    expect(confirm).toMatchObject({ source: 'Macro Notes', extraction_status: 'skipped' });
    expect(confirm!.raw).toMatchObject({ confirmLink: 'https://macronotes.test/confirm?token=ABC', skipped: 'confirmation' });
    // A message that failed the sender checks is not stored at all.
    expect(items.rows).toHaveLength(2);

    // The next read asks only for what came after the last message seen.
    await runFeed(ctx, await reloadFeed(feed.id));
    expect(seen.at(-1)).toEqual({ uidValidity: '7', lastUid: 6 });
    const sources = await db.query<{ name: string }>(`select name from sources where kind = 'publication' order by name`);
    expect(sources.rows.map((r) => r.name)).toEqual(['Bankless', 'Macro Notes']);
  });

  it('cleans links and text without losing the issue', () => {
    expect(cleanUrl('https://x.test/p/a?utm_source=e&token=t&e=me&id=5#top')).toBe('https://x.test/p/a?id=5');
    const text = 'Unsubscribe | View in browser\n\nThe body of the issue, long enough to matter.\n'.concat('More text.\n'.repeat(20), 'Unsubscribe\n© 2026 Co');
    const cleaned = issueText(text, null);
    expect(cleaned.startsWith('The body of the issue')).toBe(true);
    expect(cleaned).not.toContain('© 2026');
  });
});

async function reloadFeed(id: string): Promise<Feed> {
  const { rows } = await db.query<Feed>(
    'select id, kind, name, external_ref, config, cursor, poll_interval_seconds, consecutive_failures from feeds where id = $1',
    [id],
  );
  return rows[0]!;
}

describe('source pictures', () => {
  it('takes a site\'s logo and refuses addresses that are not public sites', () => {
    const base = new URL('https://bankless.substack.com/');
    const html = `<link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="apple-touch-icon" sizes="120x120" href="/small.png">
      <link rel="apple-touch-icon" sizes="180x180" href="https://cdn.test/logo.png">`;
    expect(siteIcon(html, base)).toBe('https://cdn.test/logo.png');
    expect(siteIcon('<link rel="icon" href="/favicon.ico">', base)).toBe('https://bankless.substack.com/favicon.ico');
    expect(siteIcon('<link rel="stylesheet" href="/a.css">', base)).toBeNull();
    expect(publicSite('bankless.substack.com')?.toString()).toBe('https://bankless.substack.com/');
    for (const bad of ['localhost', '127.0.0.1', 'printer.local', 'http://10.0.0.1/x', 'https://a.test:8080', 'not a host']) expect(publicSite(bad)).toBeNull();
  });
});

describe('chunkText', () => {
  it('keeps every chunk within the limit without losing text', () => {
    const text = `${'word '.repeat(3000)}\n\nshort paragraph`;
    const chunks = chunkText(text, 1000);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(1000);
    expect(chunks.join(' ').split(/\s+/).length).toBe(text.trim().split(/\s+/).length);
  });
});
