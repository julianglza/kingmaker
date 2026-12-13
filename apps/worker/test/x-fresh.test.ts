import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, getBudgetStatus, migrate, removePost, setBudget, type Db } from '@app/core';
import { extractPending } from '../src/extract/extract';
import { checkXPosts, checkXPostsIfDue, xPostId } from '../src/ingest/x-fresh';
import { upsertItem, upsertSource } from '../src/repo';
import type { ExtractedSignal } from '../src/extract/schema';
import type { Ctx } from '../src/types';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the fake X says about each post id. Nothing here touches the network. */
interface FakeX {
  /** The embed endpoint's status per post id (200 when not listed), or 'timeout' for a request that never answers. */
  embed: Record<string, number | 'timeout'>;
  /** Post ids the API lookup cannot give; every other id it is asked for is returned. */
  gone: string[];
  /** A status the API lookup fails with, when set. */
  apiStatus?: number;
  embedCalls: string[];
  apiCalls: string[];
}

let db: Db;
let clock: Date;
let ctx: Ctx;
let x: FakeX;
let llmCalls: number;
let sourceId: string;
let feedId: string;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    if (url.host === 'publish.x.com' && url.pathname === '/oembed') {
      const id = xPostId(url.searchParams.get('url') ?? '') ?? '';
      x.embedCalls.push(id);
      const status = x.embed[id] ?? 200;
      if (status === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError');
      return status === 200 ? json({ html: '<blockquote></blockquote>' }) : new Response('', { status });
    }
    if (url.host === 'api.x.com' && url.pathname === '/2/tweets') {
      x.apiCalls.push(url.pathname + url.search);
      if (x.apiStatus) return new Response('nope', { status: x.apiStatus });
      const ids = (url.searchParams.get('ids') ?? '').split(',');
      const data = ids.filter((id) => !x.gone.includes(id)).map((id) => ({ id, text: 'still here' }));
      const errors = ids
        .filter((id) => x.gone.includes(id))
        .map((id) => ({ value: id, resource_id: id, resource_type: 'tweet', parameter: 'ids', title: 'Not Found Error', type: 'https://api.twitter.com/2/problems/resource-not-found' }));
      return json({ ...(data.length ? { data } : {}), ...(errors.length ? { errors } : {}) });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

/** A stored X post, last returned by X `daysAgo` days ago, with one active signal unless told otherwise. */
async function addPost(externalId: string, opts: { daysAgo?: number; signal?: boolean } = {}): Promise<string> {
  const seenAt = new Date(clock.getTime() - (opts.daysAgo ?? 2) * DAY_MS);
  const item = await upsertItem(
    db,
    {
      platform: 'x',
      externalId,
      feedId,
      sourceId,
      kind: 'post',
      url: `https://x.com/alice/status/${externalId}`,
      text: `long SOL ${externalId}`,
      publishedAt: seenAt,
      metrics: { like_count: 3 },
      raw: { id: externalId, text: `long SOL ${externalId}` },
    },
    seenAt,
  );
  if (opts.signal !== false) {
    await db.query(
      `insert into signals (item_id, source_id, type, direction, thesis, quote, called_at) values ($1, $2, 'call', 'long', 'Expects SOL to rally.', 'long SOL', $3)`,
      [item.id, sourceId, seenAt.toISOString()],
    );
  }
  return item.id;
}

const itemRow = async (id: string) =>
  (
    await db.query<{ text: string; raw: Record<string, unknown>; metrics: Record<string, unknown>; analysis: string | null; removed_at: Date | null; removed_reason: string | null; checked_at: Date | null; content_status: string; extraction_status: string; external_id: string }>(
      `select text, raw, metrics, analysis, removed_at, removed_reason, checked_at, content_status, extraction_status, external_id from items where id = $1`,
      [id],
    )
  ).rows[0]!;

const signalCount = async (itemId: string) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from signals where item_id = $1`, [itemId])).rows[0]!.n;

const xSpend = async () => (await getBudgetStatus(db, clock)).find((b) => b.provider === 'x')!.spentToday;

const check = (opts: { limit?: number } = {}) => checkXPosts(ctx, { ...opts, pauseMs: 0 });

beforeEach(async () => {
  db = await createDb('pglite://memory');
  await migrate(db, MIGRATIONS);
  clock = new Date('2026-12-10T12:00:00.000Z');
  x = { embed: {}, gone: [], embedCalls: [], apiCalls: [] };
  llmCalls = 0;
  ctx = {
    db,
    fetch: fakeFetch(),
    env: { X_BEARER_TOKEN: 'test-token', EXTRACT_CHECK_MODEL: 'off' },
    now: () => clock,
    log: () => {},
    transcribe: async () => ({ lines: null }),
    llm: async () => {
      llmCalls++;
      return { output: { reviewed: [], signals: [] }, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
  sourceId = await upsertSource(db, { kind: 'x_account', externalId: 'u1', name: 'Alice', handle: 'alice' });
  feedId = (await db.query<{ id: string }>(`insert into feeds (kind, name, external_ref) values ('x_list', 'list', 'L') returning id`)).rows[0]!.id;
});

describe('removing an X post', () => {
  it('deletes its signals and what hangs off them, empties its content and keeps the row', async () => {
    const id = await addPost('1001');
    const signal = (await db.query<{ id: string }>(`select id from signals where item_id = $1`, [id])).rows[0]!.id;
    await db.query(`insert into signal_marks (signal_id, horizon, price, return_pct) values ($1, '1h', 100, 1)`, [signal]);
    const alert = await db.query<{ id: string }>(`insert into alerts (kind, source_id) values ('source_post', $1) returning id`, [sourceId]);
    await db.query(`insert into alert_events (alert_id, signal_id, payload) values ($1, $2, '{"detail":"Expects SOL to rally."}')`, [alert.rows[0]!.id, signal]);
    await db.query(`insert into extractions (item_id, model, prompt_version, cost_usd, output) values ($1, 'm', 'v', 0.01, '{"signals":[{"quote":"long SOL"}]}')`, [id]);
    await db.query(`update items set analysis = 'Our read.', analysis_at = now() where id = $1`, [id]);
    // Another post quotes this one and keeps a copy of it.
    const quoting = await addPost('1002');
    await db.query(`update items set raw = raw || '{"quoted":{"id":"1001","text":"long SOL 1001"}}'::jsonb where id = $1`, [quoting]);

    expect(await removePost(db, id, 'request', clock)).toBe(true);

    const row = await itemRow(id);
    expect(row).toMatchObject({ external_id: '1001', text: '', analysis: null, removed_reason: 'request', content_status: 'unavailable', extraction_status: 'skipped' });
    expect([row.raw, row.metrics]).toEqual([{}, {}]);
    expect(new Date((await itemRow(id)).removed_at!).toISOString()).toBe(clock.toISOString());
    expect(await signalCount(id)).toBe(0);
    for (const table of ['signal_marks', 'alert_events']) {
      expect((await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n).toBe(0);
    }
    // The cost of reading the post stays on the record; what the model wrote about it does not.
    expect((await db.query(`select output, cost_usd::float8 as cost from extractions where item_id = $1`, [id])).rows[0]).toEqual({ output: null, cost: 0.01 });
    expect((await itemRow(quoting)).raw).toEqual({ id: '1002', text: 'long SOL 1002' });
    expect(await signalCount(quoting)).toBe(1);
  });

  it('says no for a post already removed, an item that is not an X post, and an item that does not exist', async () => {
    const id = await addPost('1001');
    expect(await removePost(db, id, 'deleted')).toBe(true);
    expect(await removePost(db, id, 'request')).toBe(false);
    expect((await itemRow(id)).removed_reason).toBe('deleted');

    const article = await upsertItem(db, { platform: 'rss', externalId: 'a1', feedId, sourceId, kind: 'article', text: 'An issue.', publishedAt: clock }, clock);
    expect(await removePost(db, article.id, 'request')).toBe(false);
    expect((await itemRow(article.id)).text).toBe('An issue.');

    expect(await removePost(db, '00000000-0000-4000-8000-000000000000', 'request')).toBe(false);
    expect(await removePost(db, 'not-an-id', 'request')).toBe(false);
  });

  it('is not stored or read again when X sends the post once more', async () => {
    const id = await addPost('1001');
    await removePost(db, id, 'request', clock);

    const again = await upsertItem(
      db,
      { platform: 'x', externalId: '1001', feedId, sourceId, kind: 'post', text: 'long SOL 1001', publishedAt: clock, metrics: { like_count: 9 }, raw: { id: '1001' } },
      clock,
    );
    expect(again).toEqual({ id, inserted: false });
    const row = await itemRow(id);
    expect(row).toMatchObject({ text: '', removed_reason: 'request', extraction_status: 'skipped' });
    expect([row.raw, row.metrics]).toEqual([{}, {}]);

    // Even put back on the queue by hand, a removed post is not sent to the model.
    await db.query(`update items set extraction_status = 'pending' where id = $1`, [id]);
    await extractPending(ctx, { postBatches: 1, longItems: 1 });
    expect(llmCalls).toBe(0);
    expect(await signalCount(id)).toBe(0);
  });

  it('saves nothing for a post removed while the model was reading it', async () => {
    const id = await addPost('1001', { signal: false });
    ctx.llm = async () => {
      await removePost(db, id, 'request', clock);
      const found: ExtractedSignal = {
        post: 1, type: 'call', asset: 'SOL', asset_class: 'crypto', contract_address: null, direction: 'long',
        headline: 'Long SOL; expects a rally', thesis: 'Expects SOL to rally.', quote: 'long SOL', leverage: null, timeframe: null, horizon_days: null,
        pair_with: null, entry_type: 'market', entry: null, target: null, stop: null, conviction: 4, confidence: 0.9, speaker: null,
        position: 'open', size: 'unstated', reversal: false, reasoning: 'some', timestamp_seconds: null,
      };
      return { output: { reviewed: [{ post: 1, verdict: 'signal' as const }], signals: [found] }, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } };
    };

    await extractPending(ctx, { postBatches: 1, longItems: 0 });

    expect(await signalCount(id)).toBe(0);
    expect(await itemRow(id)).toMatchObject({ text: '', removed_reason: 'request', extraction_status: 'skipped' });
    expect((await db.query(`select 1 from extractions where item_id = $1`, [id])).rows).toEqual([]);
  });
});

describe('X post freshness check', () => {
  it('keeps a post the embed endpoint still shows, records the check and makes no paid call', async () => {
    const id = await addPost('1001');

    expect(await check()).toEqual({ checked: 1, stillThere: 1, removed: 0, unknown: 0 });
    expect(new Date((await itemRow(id)).checked_at!).toISOString()).toBe(clock.toISOString());
    expect(await signalCount(id)).toBe(1);
    expect(x.apiCalls).toEqual([]);

    // Checked a moment ago: not asked about again until a day has passed.
    expect(await check()).toEqual({ checked: 0, stillThere: 0, removed: 0, unknown: 0 });
    clock = new Date(clock.getTime() + DAY_MS);
    expect((await check()).checked).toBe(1);
  });

  it('only looks at displayed posts not seen on X for a day, longest unseen first, up to the limit', async () => {
    await addPost('1001', { daysAgo: 3 });
    await addPost('1002', { daysAgo: 5 });
    await addPost('1003', { daysAgo: 4 });
    await addPost('1004', { daysAgo: 0.5 });
    await addPost('1005', { signal: false });
    await removePost(db, await addPost('1006'), 'request', clock);

    expect((await check({ limit: 2 })).checked).toBe(2);
    expect(x.embedCalls).toEqual(['1002', '1003']);
    expect((await check()).checked).toBe(1);
    expect(x.embedCalls).toEqual(['1002', '1003', '1001']);
  });

  it('removes a post the embed endpoint cannot show once the API confirms it is gone, at no cost', async () => {
    const gone = await addPost('1001');
    const kept = await addPost('1002');
    x.embed['1001'] = 404;
    x.gone = ['1001'];

    expect(await check()).toEqual({ checked: 2, stillThere: 1, removed: 1, unknown: 0 });
    expect(x.apiCalls).toEqual(['/2/tweets?ids=1001']);
    expect(await itemRow(gone)).toMatchObject({ text: '', removed_reason: 'deleted', content_status: 'unavailable' });
    expect((await itemRow(gone)).raw).toEqual({});
    expect(await signalCount(gone)).toBe(0);
    expect(await signalCount(kept)).toBe(1);
    // X bills only the posts it returns, and it returned none.
    expect(await xSpend()).toBe(0);
    // The tombstone is not looked at again.
    clock = new Date(clock.getTime() + 2 * DAY_MS);
    await check();
    expect(x.embedCalls.filter((id) => id === '1001')).toHaveLength(1);
  });

  it('keeps a post the embed endpoint cannot show when the API still returns it, and pays for that read', async () => {
    const id = await addPost('1001', { daysAgo: 3 });
    const privateNow = await addPost('1002');
    x.embed['1001'] = 404;
    x.embed['1002'] = 403;
    x.gone = ['1002'];

    expect(await check()).toEqual({ checked: 2, stillThere: 1, removed: 1, unknown: 0 });
    expect(x.apiCalls).toEqual(['/2/tweets?ids=1001%2C1002']);
    expect(await signalCount(id)).toBe(1);
    expect(await itemRow(id)).toMatchObject({ text: 'long SOL 1001', removed_at: null });
    expect(new Date((await itemRow(id)).checked_at!).toISOString()).toBe(clock.toISOString());
    expect((await itemRow(privateNow)).removed_reason).toBe('deleted');
    // One post returned, one post read billed.
    expect(await xSpend()).toBeCloseTo(0.005);
  });

  it('treats a rate limit, a server error and a timeout as unknown: nothing recorded, nothing removed', async () => {
    const limited = await addPost('1001', { daysAgo: 5 });
    await addPost('1002', { daysAgo: 4 });
    const failing = await addPost('1003', { daysAgo: 3 });
    await addPost('1004', { daysAgo: 2 });
    x.embed['1001'] = 429;
    x.embed['1003'] = 503;

    // An answer in between starts the count of unknowns again, so the run goes on.
    expect(await check()).toEqual({ checked: 4, stillThere: 2, removed: 0, unknown: 2 });
    for (const id of [limited, failing]) {
      expect(await itemRow(id)).toMatchObject({ checked_at: null, removed_at: null });
      expect(await signalCount(id)).toBe(1);
    }
    expect(x.apiCalls).toEqual([]);

    x.embed['1001'] = 'timeout';
    x.embed['1003'] = 200;
    expect(await check()).toEqual({ checked: 2, stillThere: 1, removed: 0, unknown: 1 });
    expect((await itemRow(limited)).checked_at).toBeNull();
  });

  it('stops the run after three unknown answers in a row', async () => {
    const ids = [];
    for (let n = 1; n <= 5; n++) {
      ids.push(await addPost(String(1000 + n), { daysAgo: 10 - n }));
      x.embed[String(1000 + n)] = 429;
    }

    expect(await check()).toEqual({ checked: 3, stillThere: 0, removed: 0, unknown: 3 });
    expect(x.embedCalls).toEqual(['1001', '1002', '1003']);
    expect(x.apiCalls).toEqual([]);
    for (const id of ids) expect(await itemRow(id)).toMatchObject({ checked_at: null, removed_at: null });
  });

  it('removes nothing when the budget refuses the lookup, and makes no API call', async () => {
    const id = await addPost('1001');
    x.embed['1001'] = 404;
    x.gone = ['1001'];
    await setBudget(db, 'x', { dailyLimit: 0.001 }, clock);

    expect(await check()).toEqual({ checked: 1, stillThere: 0, removed: 0, unknown: 1 });
    expect(x.apiCalls).toEqual([]);
    expect(await itemRow(id)).toMatchObject({ text: 'long SOL 1001', checked_at: null, removed_at: null });
    expect(await signalCount(id)).toBe(1);

    // With the budget back, the next run confirms and removes it.
    await setBudget(db, 'x', { dailyLimit: 2 }, clock);
    expect(await check()).toEqual({ checked: 1, stillThere: 0, removed: 1, unknown: 0 });
  });

  it('removes nothing when the lookup fails, and gives the reserved spend back', async () => {
    const id = await addPost('1001');
    x.embed['1001'] = 404;
    x.gone = ['1001'];
    x.apiStatus = 500;

    expect(await check()).toEqual({ checked: 1, stillThere: 0, removed: 0, unknown: 1 });
    expect(x.apiCalls).toHaveLength(1);
    expect(await itemRow(id)).toMatchObject({ checked_at: null, removed_at: null });
    expect(await signalCount(id)).toBe(1);
    expect(await xSpend()).toBe(0);
  });

  it('runs on a schedule: once, then not again until the interval has passed', async () => {
    await addPost('1001');

    expect(await checkXPostsIfDue(ctx, { pauseMs: 0 })).toEqual({ checked: 1, stillThere: 1, removed: 0, unknown: 0 });
    expect(await checkXPostsIfDue(ctx, { pauseMs: 0 })).toBeNull();
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect(await checkXPostsIfDue(ctx, { pauseMs: 0 })).toEqual({ checked: 0, stillThere: 0, removed: 0, unknown: 0 });
  });

  it('reads a post id from an address or a bare id', () => {
    expect(xPostId('https://x.com/alice/status/1234567890')).toBe('1234567890');
    expect(xPostId(' https://twitter.com/alice/status/1234567890?s=20 ')).toBe('1234567890');
    expect(xPostId('https://x.com/i/web/status/1234567890')).toBe('1234567890');
    expect(xPostId('1234567890')).toBe('1234567890');
    expect(xPostId('https://x.com/alice')).toBeNull();
    expect(xPostId('https://example.com/alice/status/1234567890')).toBeNull();
    expect(xPostId('alice')).toBeNull();
  });
});
