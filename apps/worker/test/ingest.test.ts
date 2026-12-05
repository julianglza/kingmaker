import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { chunkText, createDb, getBudgetStatus, migrate, periodBounds, release, reserve, setBudget, settle, type Db } from '@app/core';
import { groupSegments, parseCaptions, processTranscripts } from '../src/ingest/transcripts';
import { expectedNewPosts } from '../src/ingest/x-list';
import { claimDueFeed, runFeed, tick } from '../src/runner';
import type { Ctx, Feed } from '../src/types';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');
const LIST_ID = '111';

interface FakeX {
  posts: { id: string; author_id: string; text: string; created_at: string; referenced_tweets?: unknown[] }[];
  members: { id: string; username: string; name: string }[];
  calls: string[];
  failNext?: number;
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
    transcribe: async () => null,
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

  it('holds a video back from extraction until its transcript arrives', async () => {
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`, () => new Response(atom));
    const feed = await addFeed('youtube', channel);
    expect(await runFeed(ctx, feed)).toMatchObject({ status: 'ok', added: 1 });

    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 0, retrying: 1, unavailable: 0 });
    // Not retried before its backoff elapses.
    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 0, retrying: 0, unavailable: 0 });

    clock = new Date(clock.getTime() + 31 * 60_000);
    ctx.transcribe = async (id) => {
      expect(id).toBe('vid1');
      return [
        { startSeconds: 0, endSeconds: 2, text: 'Welcome back.' },
        { startSeconds: 2, endSeconds: 5, text: 'I am long SOL here.' },
      ];
    };
    expect(await processTranscripts(ctx)).toEqual({ ready: 1, skipped: 0, retrying: 0, unavailable: 0 });
    const { rows } = await db.query<{ text: string; content_status: string; segments: number }>(
      `select text, content_status, (select count(*)::int from item_segments s where s.item_id = items.id) as segments from items`,
    );
    expect(rows[0]).toEqual({ text: 'Welcome back. I am long SOL here.', content_status: 'ready', segments: 1 });
  });

  it('drops clips shorter than the feed minimum and filters by title', async () => {
    pages.set(`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`, () => new Response(atom));
    const feed = await addFeed('youtube', channel, { minDurationSeconds: 600 });
    await runFeed(ctx, feed);
    ctx.transcribe = async () => [{ startSeconds: 0, endSeconds: 45, text: 'A short clip.' }];
    expect(await processTranscripts(ctx)).toEqual({ ready: 0, skipped: 1, retrying: 0, unavailable: 0 });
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
    for (let i = 0; i < 6; i++) {
      await processTranscripts(ctx);
      clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    }
    const { rows } = await db.query<{ content_status: string; extraction_status: string }>(
      'select content_status, extraction_status from items',
    );
    expect(rows[0]).toEqual({ content_status: 'unavailable', extraction_status: 'skipped' });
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

describe('chunkText', () => {
  it('keeps every chunk within the limit without losing text', () => {
    const text = `${'word '.repeat(3000)}\n\nshort paragraph`;
    const chunks = chunkText(text, 1000);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(1000);
    expect(chunks.join(' ').split(/\s+/).length).toBe(text.trim().split(/\s+/).length);
  });
});
