import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, getBudgetStatus, llmCost, migrate, setBudget, type Db } from '@app/core';
import { draftCasts } from '../src/extract/cast';
import { postImages, assignToPosts, dropFiller, extractPending, horizonFromLabel, type SincerityCheck } from '../src/extract/extract';
import type { LlmRequest } from '../src/extract/llm';
import type { ExtractedSignal } from '../src/extract/schema';
import { marketHint } from '../src/ingest/hyperdash';
import { pickCoin, pickTokenized } from '../src/market/coingecko';
import { upsertItem, upsertSource } from '../src/repo';
import { claimDueFeed, runFeed } from '../src/runner';
import { callReturn, firstExit, firstTouch, markSignals } from '../src/signals/mark';
import { comparable, priceSignals } from '../src/signals/price';
import type { Ctx } from '../src/types';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../supabase/migrations');
const WALLET = '0x' + 'a'.repeat(40);

let db: Db;
let clock: Date;
let ctx: Ctx;
let llmCalls: LlmRequest[];
let llmSignals: Partial<ExtractedSignal>[];
let llmSkips: number[];
let cgCalls: string[];
let solPrice: number;
let series: [number, number][] | null;
/** A stretch with no prices at all, as a thin market has. */
let gap: [number, number] | null;
let hd: { positions: Record<string, unknown>[]; completed: Record<string, unknown>[]; calls: string[] };

function signal(over: Partial<ExtractedSignal>): ExtractedSignal {
  return {
    post: 1, type: 'call', asset: 'SOL', asset_class: 'crypto', contract_address: null, direction: 'long',
    headline: 'Long SOL; expects a rally', thesis: 'Expects SOL to rally.', quote: 'long SOL', leverage: null, timeframe: null, horizon_days: null,
    pair_with: null, entry_type: 'market', entry: null, target: null, stop: null, conviction: 4, confidence: 0.9, speaker: null,
    position: 'open', size: 'unstated', reversal: false, reasoning: 'some',
    timestamp_seconds: null, ...over,
  };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(new Request(input, init).url);
  if (url.host === 'pro-api.coingecko.com') {
    cgCalls.push(url.pathname);
    if (url.pathname.endsWith('/search')) {
      const q = url.searchParams.get('query');
      if (q === 'sol') return json({ coins: [{ id: 'solana', name: 'Solana', symbol: 'SOL', market_cap_rank: 7 }, { id: 'solv', name: 'Solv', symbol: 'SOLV', market_cap_rank: 600 }] });
      if (q === 'paxg') return json({ coins: [{ id: 'pax-gold', name: 'PAX Gold', symbol: 'PAXG', market_cap_rank: 60 }] });
      if (q === 'nvda') return json({ coins: [{ id: 'nvidia-bstocks', name: 'NVIDIA (bStocks Tokenized Stock)', symbol: 'NVDAB', market_cap_rank: 151 }, { id: 'nvidia-xstock', name: 'NVIDIA xStock', symbol: 'NVDAX', market_cap_rank: 193 }] });
      return json({ coins: [] });
    }
    if (url.pathname.includes('/market_chart/range')) {
      const from = Number(url.searchParams.get('from')) * 1000;
      const to = Number(url.searchParams.get('to')) * 1000;
      const open = ([t]: [number, number]) => !gap || t < gap[0] || t > gap[1];
      if (series && to - from > 3 * 3_600_000) return json({ prices: series.filter(([t]) => t >= from && t <= to).filter(open) });
      return json({ prices: ([[from, solPrice], [Math.round((from + to) / 2), solPrice], [to, solPrice]] as [number, number][]).filter(open) });
    }
    if (url.pathname.endsWith('/simple/price')) return json({ solana: { usd: solPrice } });
    return new Response('not found', { status: 404 });
  }
  if (url.host === 'data.hyperdash.com') {
    hd.calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/positions')) return json({ data: hd.positions }, { 'x-credits-charged': '30' });
    if (url.pathname.endsWith('/completed-trades')) return json({ data: hd.completed }, { 'x-credits-charged': '302' });
  }
  return new Response('not found', { status: 404 });
}) as typeof fetch;

async function addPost(id: string, text: string, opts: { platform?: 'x' | 'youtube' | 'rss'; publishedAt?: Date } = {}) {
  const sourceId = await upsertSource(db, { kind: 'x_account', externalId: 'u1', name: 'Alice', handle: 'alice' });
  const feed = await db.query<{ id: string }>(
    `insert into feeds (kind, name, external_ref) values ('x_list', 'list', 'L') on conflict (kind, external_ref) do update set name = 'list' returning id`,
  );
  return upsertItem(
    db,
    { platform: opts.platform ?? 'x', externalId: id, feedId: feed.rows[0]!.id, sourceId, kind: 'post', text, publishedAt: opts.publishedAt ?? clock },
    clock,
  );
}

const spend = async (provider: string) =>
  (await getBudgetStatus(db, clock)).find((b) => b.provider === provider)!.spentToday;

beforeEach(async () => {
  db = await createDb('pglite://memory');
  await migrate(db, MIGRATIONS);
  clock = new Date('2026-12-02T12:00:00.000Z');
  llmCalls = [];
  llmSignals = [];
  llmSkips = [];
  cgCalls = [];
  solPrice = 100;
  series = null;
  gap = null;
  hd = { positions: [], completed: [], calls: [] };
  ctx = {
    db,
    fetch: fakeFetch,
    // The second read of posts with a signal is a model call of its own; the tests that are about it pass one in.
    env: { COINGECKO_API_KEY: 'cg', HYPERDASH_API_KEY: 'hd', X_BEARER_TOKEN: 'x', EXTRACT_CHECK_MODEL: 'off' },
    now: () => clock,
    log: () => {},
    transcribe: async () => ({ lines: null }),
    llm: async (req) => {
      llmCalls.push(req);
      const posts = (req.user.match(/^\[\d+\] /gm) ?? ['[1] ']).map((_, i) => i + 1);
      return {
        output: {
          reviewed: posts.filter((post) => !llmSkips.includes(post)).map((post) => ({ post, verdict: 'nothing' as const })),
          signals: llmSignals.map((s) => signal(s)),
        },
        stopReason: 'end_turn',
        usage: { inputTokens: 2000, outputTokens: 500 },
      };
    },
  };
});

describe('extraction', () => {
  it('does not read posts from a muted account, and reads them again once it is unmuted', async () => {
    await addPost('1', 'Adding to my SOL long here');
    await db.query(`update sources set muted = true`);
    await extractPending(ctx);
    expect(llmCalls).toHaveLength(0);
    const { rows } = await db.query<{ extraction_status: string }>(`select extraction_status from items where external_id = '1'`);
    expect(rows[0]!.extraction_status).toBe('skipped');

    await db.query(`update sources set muted = false`);
    await addPost('2', 'Adding to my ETH long here');
    llmSignals = [{ post: 1, quote: 'Adding to my ETH long here', asset: 'ETH' }];
    await extractPending(ctx);
    // Only the post made after unmuting: what was passed over while muted stays passed over.
    expect(llmCalls).toHaveLength(1);
  });

  it('batches posts into one call, attributes signals by post number and records the cost', async () => {
    await addPost('1', 'gm');
    await addPost('2', 'Adding to my SOL long here, target 150');
    await addPost('3', 'Rates are going higher for longer, be careful with duration');
    llmSignals = [
      { post: 2, target: 150, quote: 'Adding to my SOL long here' },
      { post: 3, type: 'take', asset: null, direction: 'neutral', quote: 'Rates are going higher for longer' },
    ];
    const stats = await extractPending(ctx);

    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]!.model).toBe('claude-haiku-5-5');
    expect(llmCalls[0]!.user).toContain('[2] @alice (Alice)');
    expect(stats).toMatchObject({ items: 3, signals: 2, calls: 1, failed: 0 });
    const expected = llmCost('claude-haiku-5-5', { inputTokens: 2000, outputTokens: 500 });
    expect(stats.cost).toBeCloseTo(expected);
    expect(await spend('anthropic')).toBeCloseTo(expected);

    const { rows } = await db.query<{ external_id: string; type: string; stated_target: string | null; horizon_seconds: number | null; pricing_status: string; extraction_status: string }>(
      `select i.external_id, s.type, s.stated_target, s.horizon_seconds, s.pricing_status, i.extraction_status
         from signals s join items i on i.id = s.item_id order by i.external_id`,
    );
    expect(rows[0]).toMatchObject({ external_id: '2', type: 'call', horizon_seconds: 7 * 86400, pricing_status: 'pending', extraction_status: 'done' });
    expect(Number(rows[0]!.stated_target)).toBe(150);
    expect(rows[1]).toMatchObject({ external_id: '3', type: 'take', horizon_seconds: null, pricing_status: 'none' });
    const empty = await db.query<{ status: string }>(
      `select e.status from extractions e join items i on i.id = e.item_id where i.external_id = '1'`,
    );
    expect(empty.rows[0]!.status).toBe('empty');
  });

  it('keeps one call when the same person repeats it within a week, and shows later batches what is already in the feed', async () => {
    await addPost('1', 'Long SOL here');
    llmSignals = [{ quote: 'Long SOL here' }];
    await extractPending(ctx);

    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('2', 'Still long SOL, stop at 80');
    llmSignals = [{ quote: 'Still long SOL', stop: 80 }];
    const second = await extractPending(ctx);
    expect(second).toMatchObject({ items: 1, signals: 0, calls: 0 });
    expect(llmCalls[1]!.user).toContain('<already_in_feed>\n@alice (Alice):\n- Long SOL; expects a rally');
    const { rows } = await db.query<{ stated_stop: string | null }>('select stated_stop from signals');
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.stated_stop)).toBe(80);

    // The other side is a new call, and so is the same side after the week has passed.
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('3', 'Flipped short SOL');
    llmSignals = [{ quote: 'Flipped short SOL', direction: 'short' }];
    await extractPending(ctx);
    clock = new Date(clock.getTime() + 9 * 86_400_000);
    await addPost('4', 'Long SOL again');
    llmSignals = [{ quote: 'Long SOL again' }];
    await extractPending(ctx);
    expect((await db.query('select 1 from signals')).rows).toHaveLength(3);
  });

  it('drops sentences about what the author left out, and nothing else', () => {
    expect(dropFiller('Short BTC, mostly; no levels given')).toBe('Short BTC, mostly');
    expect(dropFiller('Long ZEC after capitulation. The post gives no other reasoning.')).toBe('Long ZEC after capitulation.');
    expect(dropFiller('There is no reason to panic; stablecoins held their peg.')).toBe('There is no reason to panic; stablecoins held their peg.');
    expect(dropFiller('Long SOL with no hedge; the Fed gives no relief.')).toBe('Long SOL with no hedge; the Fed gives no relief.');
    expect(dropFiller('No price or argument is given.')).toBe('No price or argument is given.');
    // The live case: a whole sentence saying there is no reason.
    expect(dropFiller('Likes ZEC over MSTR as a pair, and has it on at decent size now. No reason given.')).toBe('Likes ZEC over MSTR as a pair, and has it on at decent size now.');
    expect(dropFiller('Long ZEC into year end. No reasoning is given. Stop is a daily close under 735.')).toBe('Long ZEC into year end. Stop is a daily close under 735.');
    expect(dropFiller('Holds it in size. Reason not stated.')).toBe('Holds it in size.');
    expect(dropFiller('Targets 150k by June. No reasoning is given for the target.')).toBe('Targets 150k by June.');
    expect(dropFiller('Short through the weekend, expects 75k. No stop or entry level is given.')).toBe('Short through the weekend, expects 75k.');
    expect(dropFiller('Bought spot this morning. No specific catalyst.')).toBe('Bought spot this morning.');
    expect(dropFiller('No explanation offered; holding through the weekend.')).toBe('holding through the weekend.');
    // The same words hung on the end of a real clause: only the tail goes.
    expect(dropFiller('Long ZEC against short MSTR in decent size, no reason given.')).toBe('Long ZEC against short MSTR in decent size.');
    expect(dropFiller('Short the retest with no stop or target given.')).toBe('Short the retest.');
    expect(dropFiller('Added to the pair - no reasons provided')).toBe('Added to the pair');
    expect(dropFiller('Stop under 105. Holds an equal-weight AI basket into Q1 and gives no reason beyond that plan.')).toBe('Stop under 105. Holds an equal-weight AI basket into Q1.');
    expect(dropFiller('Added to her ZEC long, now her biggest position. She gives no reason or level.')).toBe('Added to her ZEC long, now her biggest position.');
    // Sentences that must stay: here the words are the author's argument, not a note about the post.
    for (const kept of [
      'There is no reason given the Fed\'s stance to expect cuts before June.',
      'No reason given the size of the unlock to hold this through March.',
      'Sees no reason to sell; no reason to add either.',
      'The company gave no guidance, which he reads as a warning.',
      'Buybacks absorbed the unlock and gave no room to shorts.',
      'No stop given up on this one yet: he is still trailing it under 105.',
      'Reasons not to own it: dilution, unlocks and a founder who sells.',
      'The Fed has no reason, given the jobs data, to cut.',
      'No target was given by the company, so he uses consensus.',
    ]) expect(dropFiller(kept)).toBe(kept);
  });

  it('works importance out from the facts of each signal, and keeps the facts', async () => {
    await addPost('1', 'Flipped long SOL in size, 118 entry, stop 105. Also like ETH, BNB and AVAX here.');
    await addPost('2', 'feels heavy out there');
    llmSignals = [
      { post: 1, quote: 'Flipped long SOL in size', size: 'large', reversal: true, reasoning: 'specific', entry: 118, stop: 105 },
      { post: 1, quote: 'Also like ETH', asset: 'ETH', position: 'none', reasoning: 'none' },
      { post: 1, quote: 'BNB and AVAX here', asset: 'BNB', position: 'none', reasoning: 'none' },
      { post: 2, quote: 'feels heavy', type: 'take', asset: null, direction: 'short', position: 'none', reasoning: 'none' },
    ];
    await extractPending(ctx);
    const { rows } = await db.query<{ asset_text: string | null; importance: number; facts: Record<string, unknown> }>(
      `select asset_text, importance, asset_hint->'facts' as facts from signals order by importance desc, asset_text`,
    );
    // Three calls in one post, so each leg loses a point: the reversal still tops out, the bare legs drop to 1.
    expect(rows.map((r) => [r.asset_text, r.importance])).toEqual([['SOL', 5], ['BNB', 1], ['ETH', 1], [null, 1]]);
    expect(rows[0]!.facts).toEqual({ position: 'open', size: 'large', reversal: true, reasoning: 'specific', callsInPost: 3 });
  });

  it('saves a pair with each leg naming the other, and nothing that is not a whole pair', async () => {
    await addPost('1', 'long ZEC vs short MSTR, decent size');
    await addPost('2', 'long HYPE and long SOL as a pair, also like BTC over ETH');
    llmSignals = [
      { post: 1, quote: 'long ZEC vs short MSTR', asset: '$zec', pair_with: 'mstr' },
      { post: 1, quote: 'short MSTR', asset: 'MSTR', direction: 'short', asset_class: 'stock', pair_with: '$ZEC' },
      // Same side: not one position against another. A link to a ticker with no call in the post. A take.
      { post: 2, quote: 'long HYPE and long SOL', asset: 'HYPE', pair_with: 'SOL' },
      { post: 2, quote: 'long SOL as a pair', asset: 'SOL', pair_with: 'HYPE' },
      { post: 2, quote: 'like BTC over ETH', asset: 'BTC', pair_with: 'ETH' },
      { post: 2, quote: 'also like BTC', type: 'take', asset: 'ETH', direction: 'short', pair_with: 'BTC' },
    ];
    await extractPending(ctx);
    const { rows } = await db.query<{ asset_text: string; pair: string | null; has: boolean }>(
      `select asset_text, asset_hint->>'pairWith' as pair, asset_hint ? 'pairWith' as has from signals order by asset_text`,
    );
    expect(rows.map((r) => [r.asset_text, r.pair])).toEqual([['BTC', null], ['ETH', null], ['HYPE', null], ['MSTR', 'ZEC'], ['SOL', null], ['zec', 'MSTR']]);
    // The key is always there, so the app can tell "no pair" from "written before pairs existed".
    expect(rows.every((r) => r.has)).toBe(true);
  });

  it('treats a restated pair as a repeat only when both legs are, and keeps the legs together', async () => {
    const pair = (a: string, b: string, extra: Partial<ExtractedSignal> = {}) => [
      { quote: `long ${a}`, asset: a, pair_with: b, ...extra },
      { quote: `short ${b}`, asset: b, direction: 'short' as const, pair_with: a },
    ];
    const pairs = async () =>
      (await db.query<{ asset_text: string; direction: string; pair: string | null; stated_stop: string | null }>(
        `select asset_text, direction, asset_hint->>'pairWith' as pair, stated_stop from signals order by called_at, asset_text`,
      )).rows.map((r) => `${r.direction} ${r.asset_text}${r.pair ? ` vs ${r.pair}` : ''}${r.stated_stop ? ` stop ${Number(r.stated_stop)}` : ''}`);

    await addPost('1', 'long ZEC here');
    llmSignals = [{ quote: 'long ZEC here', asset: 'ZEC' }];
    await extractPending(ctx);

    // The outright long becomes a pair: a new position, both legs saved and linked, although ZEC long was called an hour ago.
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('2', 'long ZEC vs short MSTR now');
    llmSignals = pair('ZEC', 'MSTR');
    expect(await extractPending(ctx)).toMatchObject({ signals: 2, calls: 2 });
    expect(await pairs()).toEqual(['long ZEC', 'short MSTR vs ZEC', 'long ZEC vs MSTR']);

    // The pair said again: both legs are repeats, neither is saved, and the stop it adds goes to the leg that stands.
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('3', 'still long ZEC vs short MSTR, stop 735');
    llmSignals = pair('ZEC', 'MSTR', { stop: 735 });
    expect(await extractPending(ctx)).toMatchObject({ signals: 0, calls: 0 });
    expect(await pairs()).toEqual(['long ZEC', 'short MSTR vs ZEC', 'long ZEC vs MSTR stop 735']);

    // The same long against a different short is a different position.
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('4', 'long ZEC vs short COIN as well');
    llmSignals = pair('ZEC', 'COIN');
    expect(await extractPending(ctx)).toMatchObject({ signals: 2, calls: 2 });
    // And an outright long said after the pair is still the repeat it always was.
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('5', 'long ZEC');
    llmSignals = [{ quote: 'long ZEC', asset: 'ZEC' }];
    expect(await extractPending(ctx)).toMatchObject({ signals: 0, calls: 0 });
    expect((await pairs()).slice(3)).toEqual(['short COIN vs ZEC', 'long ZEC vs COIN']);
  });

  describe('the second read: does the author hold the view', () => {
    let checks: LlmRequest[];
    let answers: { post: number; verdict: 'yes' | 'no' | 'unsure'; said?: 'straight' | 'ironic' | 'wish' | 'gag'; tells?: string; means?: string; because?: string; lean?: 'long' | 'short' | 'neutral' }[] | null | Error;
    const usage = { inputTokens: 900, outputTokens: 700 };
    const sincerity: SincerityCheck = async (req) => {
      checks.push(req);
      if (answers instanceof Error) throw answers;
      return { output: answers && { checks: answers.map((a) => ({ tells: 'why', said: 'straight' as const, means: null, because: null, lean: null, ...a })) }, stopReason: answers ? 'end_turn' : 'max_tokens', usage };
    };
    const state = async () =>
      (await db.query<{ external_id: string; extraction_status: string; extraction_attempts: number; n: string }>(
        `select i.external_id, i.extraction_status, i.extraction_attempts, (select count(*) from signals s where s.item_id = i.id) as n from items i order by i.external_id`,
      )).rows.map((r) => `${r.external_id} ${r.extraction_status} ${Number(r.n)}`);

    beforeEach(() => {
      checks = [];
      answers = [];
      ctx.env = { ...ctx.env, EXTRACT_CHECK_MODEL: undefined };
    });

    it('keeps a post\'s signals only on a yes, shows the checker only posts with a signal, and records what it left out', async () => {
      await addPost('1', 'gm');
      await addPost('2', 'Adding to my SOL long here, target 150');
      await addPost('3', 'this is good for bitcoin');
      await addPost('4', 'bullish on mercenary capital');
      await addPost('5', 'great day to be long everything');
      await addPost('6', 'my price target is infinity');
      llmSignals = [
        { post: 6, quote: 'my price target is infinity', asset: 'PEPE', headline: 'Long PEPE with an unlimited target' },
        { post: 2, quote: 'Adding to my SOL long here', headline: 'Adding to SOL long; target 150' },
        { post: 3, quote: 'this is good for bitcoin', asset: 'BTC', type: 'take', headline: 'The news is good for bitcoin' },
        { post: 4, quote: 'bullish on mercenary capital', asset: null, type: 'take', headline: 'Bullish on mercenary capital' },
        { post: 5, quote: 'great day to be long everything', asset: null, type: 'take', headline: 'A great day to be long' },
      ];
      // Numbered as the checker sees them: 1 is post 2, 2 is post 3, 3 is post 4. Post 5 gets no answer at all,
      // and post 6 gets a yes that contradicts what the checker says of the post itself.
      answers = [{ post: 1, verdict: 'yes' }, { post: 2, verdict: 'no', said: 'ironic', tells: 'stock line under bad news' }, { post: 3, verdict: 'unsure' }, { post: 5, verdict: 'yes', said: 'gag' }];
      const stats = await extractPending(ctx, { sincerity });

      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'high' });
      expect(checks[0]!.user).toContain('[1] @alice (Alice) · Wed 2026-12-02 12:00 UTC · post\nAdding to my SOL long here, target 150\nReading to check:\n- call, long SOL: Adding to SOL long; target 150');
      expect(checks[0]!.user).toContain('[2] @alice (Alice)');
      expect(checks[0]!.user).not.toContain('gm');
      expect(await state()).toEqual(['1 done 0', '2 done 1', '3 done 0', '4 done 0', '5 done 0', '6 done 0']);
      expect(stats).toMatchObject({ items: 6, signals: 1, calls: 1, failed: 0 });

      // Both calls are in the budget and in the per-item cost.
      const cost = llmCost('claude-haiku-5-5', { inputTokens: 2000, outputTokens: 500 }) + llmCost('claude-haiku-5-5', usage);
      expect(stats.cost).toBeCloseTo(cost);
      expect(await spend('anthropic')).toBeCloseTo(cost);
      const { rows } = await db.query<{ external_id: string; status: string; cost_usd: string; output: { signals: unknown[]; unmeant?: { headline: string }[]; sincerity?: { verdict: string; tells: string; model: string } } }>(
        `select i.external_id, e.status, e.cost_usd, e.output from extractions e join items i on i.id = e.item_id order by i.external_id`,
      );
      expect(rows.reduce((sum, r) => sum + Number(r.cost_usd), 0)).toBeCloseTo(cost);
      expect(rows.map((r) => [r.status, r.output.signals.length, r.output.sincerity?.verdict ?? null, r.output.unmeant?.length ?? 0])).toEqual([
        ['empty', 0, null, 0], ['ok', 1, 'yes', 0], ['empty', 0, 'no', 1], ['empty', 0, 'unsure', 1], ['empty', 0, 'missing', 1], ['empty', 0, 'conflict', 1],
      ]);
      expect(rows[2]!.output.sincerity).toMatchObject({ tells: 'stock line under bad news', model: 'claude-haiku-5-5', version: 's2', action: 'drop' });
      expect(rows[2]!.output.unmeant![0]!.headline).toBe('The news is good for bitcoin');
    });

    it('replaces a rejected reading with what the author means when the checker says it, as one take', async () => {
      await addPost('1', 'ultrasound money btw');
      await addPost('2', 'long ETH and long SOL, obviously, what could go wrong');
      await addPost('3', 'this is good for bitcoin');
      llmSignals = [
        { post: 1, quote: 'ultrasound money btw', asset: 'ETH', target: 5000, position: 'open', size: 'large', reversal: true, reasoning: 'specific', headline: 'Long ETH: ultrasound money', thesis: 'ETH supply is shrinking.' },
        { post: 2, quote: 'long ETH and long SOL', asset: 'ETH', headline: 'Long ETH' },
        { post: 2, quote: 'long SOL', asset: 'SOL', headline: 'Long SOL' },
        { post: 3, quote: 'this is good for bitcoin', asset: 'BTC', type: 'take', headline: 'The news is good for bitcoin' },
      ];
      answers = [
        { post: 1, verdict: 'no', tells: 'slogan thrown back at the supply data', means: 'ETH supply is growing; the ultrasound money story has failed', because: 'Issuance is back above the burn.', lean: 'short' },
        { post: 2, verdict: 'no', means: 'Being long majors here is asking for trouble', lean: 'short' },
        // A lean with no line is not a correction, and neither is a line offered with an unsure.
        { post: 3, verdict: 'unsure', means: 'Bad for bitcoin', lean: 'short' },
      ];
      const stats = await extractPending(ctx, { sincerity });
      expect(stats).toMatchObject({ items: 3, signals: 2, calls: 0, failed: 0 });
      expect(await state()).toEqual(['1 done 1', '2 done 1', '3 done 0']);

      const { rows } = await db.query<{ external_id: string; type: string; asset_text: string | null; direction: string; headline: string; thesis: string; quote: string; stated_target: string | null; pricing_status: string; importance: number; facts: Record<string, unknown> }>(
        `select i.external_id, s.type, s.asset_text, s.direction, s.headline, s.thesis, s.quote, s.stated_target, s.pricing_status, s.importance, s.asset_hint->'facts' as facts
           from signals s join items i on i.id = s.item_id order by i.external_id`,
      );
      // The call became a take on the same asset with the checker's line, reasoning and lean; the levels and the position went with the reading.
      expect(rows[0]).toMatchObject({
        external_id: '1', type: 'take', asset_text: 'ETH', direction: 'short', headline: 'ETH supply is growing; the ultrasound money story has failed', thesis: 'Issuance is back above the burn.',
        quote: 'ultrasound money btw', stated_target: null,
      });
      expect(rows[0]!.facts).toMatchObject({ position: 'none', size: 'unstated', reversal: false, reasoning: 'some' });
      // Two calls on different assets collapse into one take with no asset.
      expect(rows[1]).toMatchObject({ external_id: '2', type: 'take', asset_text: null, direction: 'short', headline: 'Being long majors here is asking for trouble', thesis: 'Being long majors here is asking for trouble', pricing_status: 'none' });
      expect(rows[1]!.facts).toMatchObject({ reasoning: 'none', callsInPost: 0 });

      // The record keeps what was rejected next to what was saved.
      const out = await db.query<{ status: string; output: { signals: { headline: string }[]; unmeant?: { headline: string }[]; sincerity: { verdict: string; action: string } } }>(
        `select e.status, e.output from extractions e join items i on i.id = e.item_id order by i.external_id`,
      );
      expect(out.rows.map((r) => [r.status, r.output.sincerity.verdict, r.output.sincerity.action, r.output.signals.length, r.output.unmeant?.length ?? 0])).toEqual([
        ['ok', 'no', 'replace', 1, 1], ['ok', 'no', 'replace', 1, 2], ['empty', 'unsure', 'drop', 0, 1],
      ]);
      expect(out.rows[0]!.output.unmeant![0]!.headline).toBe('Long ETH: ultrasound money');
    });

    it('is not called for a batch with no signals, nor for a show, an article or a news item', async () => {
      await addPost('1', 'gm');
      await extractPending(ctx, { sincerity });
      await addPost('2', 'A long transcript. I am long SOL here.', { platform: 'youtube' });
      llmSignals = [{ quote: 'I am long SOL here' }];
      const stats = await extractPending(ctx, { sincerity });
      expect(checks).toHaveLength(0);
      expect(stats).toMatchObject({ signals: 1, calls: 1 });

      // A short news item shares a batch with posts from X: only the X post is checked, and the report is saved as it is.
      clock = new Date(clock.getTime() + 3_600_000);
      await addPost('3', 'Fed holds rates; dollar funding costs rise', { platform: 'rss' });
      await addPost('4', 'this is good for bitcoin');
      llmSignals = [
        { post: 1, quote: 'Fed holds rates', type: 'take', asset: null, direction: 'short', headline: 'Fed holds; funding costs rise' },
        { post: 2, quote: 'this is good for bitcoin', type: 'take', asset: 'BTC', headline: 'Good for bitcoin' },
      ];
      answers = [{ post: 1, verdict: 'no' }];
      await extractPending(ctx, { sincerity });
      expect(checks).toHaveLength(1);
      expect(checks[0]!.user).toContain('Say whether the author of this post holds the view in the reading written under it.');
      expect(checks[0]!.user).not.toContain('Fed holds rates');
      expect((await state()).slice(2)).toEqual(['3 done 1', '4 done 0']);
    });

    it('saves nothing unchecked: a failed or cut-off check sends the batch back, and so does a missing key', async () => {
      const extraction = llmCost('claude-haiku-5-5', { inputTokens: 2000, outputTokens: 500 });
      await addPost('1', 'Adding to my SOL long here');
      llmSignals = [{ quote: 'Adding to my SOL long here' }];
      // The request fails. The post goes back to the queue each time, like a failed extraction, until its attempts run out.
      answers = new Error('overloaded');
      expect(await extractPending(ctx, { sincerity })).toMatchObject({ items: 0, signals: 0, failed: 1 });
      expect(checks).toHaveLength(3);
      expect(await state()).toEqual(['1 failed 0']);
      expect(await spend('anthropic')).toBeCloseTo(3 * extraction);

      // The reply is cut off: billed, and still not a yes.
      await addPost('2', 'Adding to my SOL long again');
      llmSignals = [{ quote: 'Adding to my SOL long again' }];
      answers = null;
      expect(await extractPending(ctx, { sincerity, postBatches: 1 })).toMatchObject({ items: 0, signals: 0, failed: 0 });
      expect(await state()).toEqual(['1 failed 0', '2 pending 0']);
      expect(await spend('anthropic')).toBeCloseTo(4 * extraction + llmCost('claude-haiku-5-5', usage));

      // With no checker passed in, the worker builds its own from the API key; without a key the call fails, closed.
      expect(await extractPending(ctx, { postBatches: 1 })).toMatchObject({ signals: 0 });
      expect(await state()).toEqual(['1 failed 0', '2 pending 0']);
      const { rows } = await db.query<{ error: string; status: string }>('select error, status from extractions');
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.status === 'error' && r.error === 'sincerity check failed')).toBe(true);
    });

    it('stops without using up an attempt when the budget cannot cover the check', async () => {
      await addPost('1', 'Adding to my SOL long here');
      llmSignals = [{ quote: 'Adding to my SOL long here' }];
      // The limit drops while the extraction call is in flight: enough for what that call costs, not for the check after it.
      const extraction = llmCost('claude-haiku-5-5', { inputTokens: 2000, outputTokens: 500 });
      let reserved = 0;
      const original = ctx.llm;
      ctx.llm = async (req) => {
        await setBudget(db, 'anthropic', { dailyLimit: extraction + 0.001 }, clock);
        reserved++;
        return original(req);
      };
      const stats = await extractPending(ctx, { sincerity });
      expect(reserved).toBe(1);
      expect(stats.blocked?.reason).toBe('daily');
      expect(checks).toHaveLength(0);
      expect(await state()).toEqual(['1 pending 0']);
      expect(await spend('anthropic')).toBeCloseTo(extraction);
      const { rows } = await db.query<{ extraction_attempts: number }>('select extraction_attempts from items');
      expect(rows[0]!.extraction_attempts).toBe(0);
    });
  });

  it('reads posts in parallel lanes without losing or repeating any, and attaches each picture to its post', async () => {
    for (let i = 1; i <= 30; i++) await addPost(String(i), `post number ${i}`);
    llmSignals = [];
    const stats = await extractPending(ctx, { postBatches: 5, lanes: 4 });
    expect(stats).toMatchObject({ items: 30, failed: 0 });
    const done = await db.query<{ n: number }>(`select count(*)::int as n from items where extraction_status = 'done'`);
    expect(done.rows[0]!.n).toBe(30);
    expect((await db.query('select 1 from extractions')).rows).toHaveLength(30);

    const item = { platform: 'x', kind: 'post', source_name: 'A', handle: 'a', title: null, text: 'zec.', published_at: clock };
    const images = postImages([
      { ...item, raw: null },
      { ...item, raw: { media: [{ type: 'photo', url: 'https://pbs.twimg.com/media/abc.jpg', alt: 'ZEC daily chart' }] } },
      { ...item, raw: { media: [{ type: 'video', url: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg' }] } },
      { ...item, raw: { media: [{ type: 'photo', url: 'https://example.com/not-x.jpg' }] } },
    ]);
    expect(images).toEqual([
      { label: 'Image attached to post [2] (described by the author as: ZEC daily chart):', url: 'https://pbs.twimg.com/media/abc.jpg?name=small' },
      { label: 'Still from the video attached to post [3]:', url: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg' },
    ]);
  });

  it('demotes a call with no asset or side to a take, so it is never scored', async () => {
    await addPost('1', 'I am bullish');
    llmSignals = [{ asset: null }];
    await extractPending(ctx);
    const { rows } = await db.query<{ type: string }>('select type from signals');
    expect(rows[0]!.type).toBe('take');
  });

  it('keeps a trade the model reports as closed as a take, and lets a later live call through', async () => {
    await addPost('1', 'Long SOL vs short BTC hit take profit last week, great trade');
    llmSignals = [{ quote: 'Long SOL vs short BTC hit take profit', position: 'closed' }];
    const first = await extractPending(ctx);
    expect(first).toMatchObject({ signals: 1, calls: 0 });
    clock = new Date(clock.getTime() + 3_600_000);
    await addPost('2', 'Back in: long SOL here');
    llmSignals = [{ quote: 'long SOL here' }];
    const second = await extractPending(ctx);
    // The closed trade was never a call, so it does not make the live one a repeat.
    expect(second).toMatchObject({ signals: 1, calls: 1 });
    const { rows } = await db.query<{ type: string; entry_type: string }>('select type, entry_type from signals order by called_at');
    expect(rows.map((r) => r.type)).toEqual(['take', 'call']);
  });

  it('saves the headline as one line next to the thesis and tells the model the weekday', async () => {
    await addPost('1', 'Long SOL into Friday');
    llmSignals = [{ headline: '  Long SOL into Friday;\n expects 150 ', thesis: 'ETF decision is due Friday.' }];
    await extractPending(ctx);
    // 2026-12-02 is a Wednesday; "by Friday" can only be converted to days if the model knows that.
    expect(llmCalls[0]!.user).toContain('· Wed 2026-12-02 12:00 UTC · post');
    const { rows } = await db.query<{ headline: string; thesis: string }>('select headline, thesis from signals');
    expect(rows[0]).toEqual({ headline: 'Long SOL into Friday; expects 150', thesis: 'ETF decision is due Friday.' });
  });

  it('moves a signal to the post its quote is in when the model names the neighbouring post', async () => {
    await addPost('1', 'gm, coffee first');
    await addPost('2', 'Adding to my SOL long here, target 150');
    llmSignals = [{ post: 1, quote: 'adding to my  SOL long here' }];
    await extractPending(ctx);
    const { rows } = await db.query<{ external_id: string }>(
      'select i.external_id from signals s join items i on i.id = s.item_id',
    );
    expect(rows).toEqual([{ external_id: '2' }]);
    // A quote found nowhere, or in several posts, proves nothing and leaves the model's answer alone.
    expect(assignToPosts(['long SOL here today', 'long SOL here today'], [{ post: 2, quote: 'long SOL here today' }])[1]).toHaveLength(1);
    expect(assignToPosts(['aaa', 'bbb'], [{ post: 1, quote: 'not in either post' }])[0]).toHaveLength(1);
  });

  it('queues a post again when the model stopped before reviewing it, and drops empty placeholder signals', async () => {
    await addPost('1', 'gm');
    await addPost('2', 'Oh sure, long ETH, what could go wrong');
    await addPost('3', 'Shorted NVDA at 212 this morning');
    llmSkips = [3];
    llmSignals = [{ post: 2, headline: '', thesis: '', confidence: 0.1 }];
    const stats = await extractPending(ctx, { postBatches: 1 });
    expect(stats).toMatchObject({ items: 2, signals: 0, failed: 0 });
    const { rows } = await db.query<{ external_id: string; extraction_status: string; extraction_attempts: number }>(
      'select external_id, extraction_status, extraction_attempts from items order by external_id',
    );
    expect(rows).toEqual([
      { external_id: '1', extraction_status: 'done', extraction_attempts: 1 },
      { external_id: '2', extraction_status: 'done', extraction_attempts: 1 },
      { external_id: '3', extraction_status: 'pending', extraction_attempts: 1 },
    ]);
  });

  it('judges a call over the author\'s timeframe, and over a week when they gave none', async () => {
    await addPost('1', 'SOL is my core holding');
    await addPost('2', 'Long SOL by Friday');
    await addPost('3', 'Long SOL');
    await addPost('4', 'Long SOL, swing');
    await addPost('5', 'Long SOL, my long-term bag');
    llmSignals = [
      { post: 1, timeframe: 'core holding', horizon_days: 365 },
      { post: 2, asset: 'ETH', timeframe: 'by Friday', horizon_days: 2 },
      { post: 3, asset: 'BTC', timeframe: null, horizon_days: null },
      // A number with no timeframe of the author's is a guess, and is not used.
      { post: 4, asset: 'HYPE', timeframe: null, horizon_days: 30, position: 'open', size: 'large' },
      { post: 5, asset: 'ZEC', timeframe: 'long-term bag', horizon_days: null },
    ];
    await extractPending(ctx);
    const { rows } = await db.query<{ days: number }>(
      `select s.horizon_seconds / 86400 as days from signals s join items i on i.id = s.item_id order by i.external_id`,
    );
    expect(rows.map((r) => Number(r.days))).toEqual([365, 2, 7, 7, 365]);
  });

  it('makes no LLM call while the database is missing the headline column', async () => {
    await addPost('1', 'long SOL');
    await db.query('alter table signals drop column headline');
    const stats = await extractPending(ctx);
    expect(llmCalls).toHaveLength(0);
    expect(stats.items).toBe(0);
    const { rows } = await db.query<{ extraction_status: string; extraction_attempts: number }>(
      'select extraction_status, extraction_attempts from items',
    );
    expect(rows[0]).toEqual({ extraction_status: 'pending', extraction_attempts: 0 });
  });

  it('sends transcripts to the long model one at a time with timestamps', async () => {
    const item = await addPost('vid', 'transcript', { platform: 'youtube' });
    await db.query(`insert into item_segments (item_id, idx, start_seconds, text) values ($1, 0, 3725, 'I am long SOL.')`, [item.id]);
    llmSignals = [{ timestamp_seconds: 3725 }];
    await extractPending(ctx);
    expect(llmCalls[0]!.model).toBe('claude-sonnet-5-5');
    expect(llmCalls[0]!.user).toContain('[1:02:05] I am long SOL.');
  });

  it('makes no LLM call over budget and leaves items queued without using up an attempt', async () => {
    await addPost('1', 'long SOL');
    await setBudget(db, 'anthropic', { dailyLimit: 0 }, clock);
    const stats = await extractPending(ctx);
    expect(llmCalls).toHaveLength(0);
    expect(stats.blocked?.reason).toBe('daily');
    const { rows } = await db.query<{ extraction_status: string; extraction_attempts: number }>(
      'select extraction_status, extraction_attempts from items',
    );
    expect(rows[0]).toEqual({ extraction_status: 'pending', extraction_attempts: 0 });
  });

  it('retries a refused or cut-off call, still counts its cost, then gives up', async () => {
    await addPost('1', 'long SOL');
    ctx.llm = async () => ({ output: null, stopReason: 'refusal', usage: { inputTokens: 1000, outputTokens: 0 } });
    for (let i = 0; i < 3; i++) await extractPending(ctx);
    const { rows } = await db.query<{ extraction_status: string }>('select extraction_status from items');
    expect(rows[0]!.extraction_status).toBe('failed');
    expect(await spend('anthropic')).toBeCloseTo(3 * llmCost('claude-haiku-5-5', { inputTokens: 1000, outputTokens: 0 }));
  });
});

describe('pricing and marking', () => {
  it('resolves the asset once, prices the call at its time and opens it', async () => {
    await addPost('1', 'long SOL');
    await addPost('2', 'still long SOL');
    // Opposite sides, so they are two calls and not one call repeated.
    llmSignals = [{ post: 1 }, { post: 2, direction: 'short' }];
    await extractPending(ctx);
    const stats = await priceSignals(ctx);

    expect(stats).toMatchObject({ priced: 2, unresolved: 0 });
    expect(cgCalls.filter((p) => p.endsWith('/search'))).toHaveLength(1);
    const { rows } = await db.query<{ entry_price: string; entry_granularity: string; outcome: string; symbol: string }>(
      `select s.entry_price, s.entry_granularity, s.outcome, a.symbol from signals s join assets a on a.id = s.asset_id`,
    );
    expect(rows[0]).toMatchObject({ entry_granularity: '5m', outcome: 'open', symbol: 'SOL' });
    expect(Number(rows[0]!.entry_price)).toBe(100);
    // one search + two price lookups, one credit each
    expect(await spend('coingecko')).toBe(3);
  });

  it('prices stocks through a Solana tokenized stock and marks unknown tickers unresolved', async () => {
    await addPost('1', 'long NVDA and long ZZZQ');
    llmSignals = [{ asset: 'NVDA', asset_class: 'stock' }, { asset: 'ZZZQ' }];
    await extractPending(ctx);
    expect(await priceSignals(ctx)).toMatchObject({ priced: 1, unresolved: 1 });
    const { rows } = await db.query<{ coingecko_id: string; asset_class: string }>('select coingecko_id, asset_class from assets');
    expect(rows).toEqual([{ coingecko_id: 'nvidia-xstock', asset_class: 'stock' }]);
  });

  it('marks calls at each horizon and resolves hit or miss at their own horizon', async () => {
    await addPost('1', 'long SOL', { publishedAt: clock });
    await addPost('2', 'short SOL', { publishedAt: clock });
    llmSignals = [{ post: 1, direction: 'long', timeframe: 'by tomorrow', horizon_days: 1 }, { post: 2, direction: 'short', timeframe: 'by tomorrow', horizon_days: 1 }];
    await extractPending(ctx);
    await priceSignals(ctx);

    clock = new Date('2026-12-02T13:30:00.000Z');
    solPrice = 110;
    expect(await markSignals(ctx)).toMatchObject({ marks: 2, resolved: 0, latest: 2 });

    clock = new Date('2026-12-03T12:30:00.000Z');
    solPrice = 120;
    const stats = await markSignals(ctx);
    expect(stats.resolved).toBe(2);
    const { rows } = await db.query<{ direction: string; outcome: string; return_pct: string }>(
      'select direction, outcome, return_pct from signals order by direction',
    );
    expect(rows[0]).toMatchObject({ direction: 'long', outcome: 'hit' });
    expect(Number(rows[0]!.return_pct)).toBeCloseTo(20);
    expect(rows[1]).toMatchObject({ direction: 'short', outcome: 'miss' });
    expect(Number(rows[1]!.return_pct)).toBeCloseTo(-20);
    const marks = await db.query<{ horizon: string }>(
      `select distinct horizon from signal_marks order by horizon`,
    );
    expect(marks.rows.map((r) => r.horizon)).toEqual(['1h', '24h', 'horizon', 'latest']);
  });

  it('marks across a stretch with no prices at the first price after it, and waits an hour between tries', async () => {
    await addPost('1', 'long SOL', { publishedAt: clock });
    llmSignals = [{ timeframe: 'by tomorrow', horizon_days: 1 }];
    await extractPending(ctx);
    await priceSignals(ctx);
    const H = 3_600_000;
    const called = clock.getTime();
    gap = [called + 1.75 * H, called + 42 * H];

    // A day on, the market has had no price since shortly after the call.
    clock = new Date(called + 24.5 * H);
    expect(await markSignals(ctx)).toMatchObject({ marks: 1, resolved: 0 });
    const asked = cgCalls.length;
    clock = new Date(clock.getTime() + 60_000);
    await markSignals(ctx);
    expect(cgCalls.filter((p) => p.includes('/market_chart/range'))).toHaveLength(
      cgCalls.slice(0, asked).filter((p) => p.includes('/market_chart/range')).length,
    );

    // Prices are back: the day's mark and the horizon take the first price after the gap.
    clock = new Date(called + 48 * H);
    series = Array.from({ length: 72 }, (_, i) => [called + i * H, 120] as [number, number]);
    expect(await markSignals(ctx)).toMatchObject({ marks: 2, resolved: 1 });
    const marks = await db.query<{ horizon: string; marked_at: Date; price: string }>(
      `select horizon, marked_at, price from signal_marks where horizon in ('24h', 'horizon') order by horizon`,
    );
    expect(marks.rows.map((m) => [m.horizon, new Date(m.marked_at).getTime(), Number(m.price)])).toEqual([
      ['24h', called + 43 * H, 120],
      ['horizon', called + 43 * H, 120],
    ]);
    expect((await db.query<{ outcome: string }>('select outcome from signals')).rows[0]!.outcome).toBe('hit');
  });

  it('holds a conditional entry until price reaches the level, then scores it from that level', async () => {
    await addPost('1', 'I would buy SOL at 80');
    llmSignals = [{ entry_type: 'conditional', entry: 80, timeframe: 'two days', horizon_days: 2 }];
    await extractPending(ctx);
    await priceSignals(ctx);
    let row = (await db.query<Record<string, unknown>>('select outcome, entry_price from signals')).rows[0]!;
    expect(row).toEqual({ outcome: 'waiting', entry_price: null });

    const t0 = clock.getTime();
    const day = 86_400_000;
    series = [[t0 + day, 95], [t0 + 2 * day, 79], [t0 + 3 * day, 90]];
    clock = new Date(t0 + 1.5 * day);
    expect(await markSignals(ctx)).toMatchObject({ entered: 0, marks: 0 });
    clock = new Date(t0 + 2.5 * day);
    expect(await markSignals(ctx)).toMatchObject({ entered: 1 });
    row = (await db.query<Record<string, unknown>>(
      `select outcome, entry_price::float8 as entry_price, entry_granularity, entry_price_at from signals`,
    )).rows[0]!;
    expect(row).toMatchObject({ outcome: 'open', entry_price: 80, entry_granularity: 'stated' });
    expect(new Date(row.entry_price_at as string).getTime()).toBe(t0 + 2 * day);

    // Horizon is counted from the entry, not from when it was said.
    series = null;
    solPrice = 88;
    clock = new Date(t0 + 4.1 * day);
    expect((await markSignals(ctx)).resolved).toBe(1);
    row = (await db.query<Record<string, unknown>>('select outcome, round(return_pct, 1)::float8 as ret from signals')).rows[0]!;
    expect(row).toEqual({ outcome: 'hit', ret: 10 });
  });

  it('drops a conditional entry that never triggers, and one whose level is not comparable', async () => {
    await addPost('1', 'buy SOL at 50');
    await addPost('2', 'buy SOL at 5');
    llmSignals = [{ post: 1, entry_type: 'conditional', entry: 50 }, { post: 2, entry_type: 'conditional', entry: 5, direction: 'short' }];
    await extractPending(ctx);
    await priceSignals(ctx);
    series = [[clock.getTime() + 86_400_000, 99]];
    clock = new Date(clock.getTime() + 31 * 86_400_000);
    expect(await markSignals(ctx)).toMatchObject({ expired: 1, entered: 0 });
    const { rows } = await db.query<Record<string, unknown>>(
      `select outcome, asset_hint->>'unscoredReason' as reason from signals order by stated_entry desc`,
    );
    expect(rows).toEqual([
      { outcome: 'unscored', reason: 'entry level never reached' },
      { outcome: 'unscored', reason: 'stated level not comparable to tracked price' },
    ]);
  });

  it('lets a stated stop or target decide the call when price reached it first', async () => {
    await addPost('1', 'long SOL, stop 90, target 130');
    llmSignals = [{ stop: 90, target: 130, timeframe: 'two days', horizon_days: 2 }];
    await extractPending(ctx);
    await priceSignals(ctx);
    const t0 = clock.getTime();
    series = [[t0 + 3_600_000 * 10, 89], [t0 + 3_600_000 * 20, 140]];
    solPrice = 140;
    clock = new Date(t0 + 2.1 * 86_400_000);
    await markSignals(ctx);
    const { rows } = await db.query<Record<string, unknown>>(
      `select outcome, round(return_pct, 1)::float8 as ret, asset_hint->>'decidedBy' as by from signals`,
    );
    expect(rows[0]).toEqual({ outcome: 'miss', ret: -10, by: 'stop' });
    expect(firstExit([[1, 105], [2, 131]], 'long', 130, 90)).toMatchObject({ outcome: 'hit', price: 130 });
    expect(firstExit([[1, 105]], 'long', 130, 90)).toBeNull();
    expect(firstTouch([[1, 95], [2, 101]], 'short', 100)).toBe(2);
  });

  it('prices gold through a 1:1 gold token so stated levels compare', async () => {
    await addPost('1', 'gold to 3000');
    llmSignals = [{ asset: 'GOLD', asset_class: 'commodity', direction: 'short' }];
    await extractPending(ctx);
    await priceSignals(ctx);
    const { rows } = await db.query<Record<string, unknown>>('select coingecko_id, asset_class from assets');
    expect(rows).toEqual([{ coingecko_id: 'pax-gold', asset_class: 'commodity' }]);
    expect(comparable(3000, 4000)).toBe(true);
    expect(comparable(3000, 355)).toBe(false);
  });

  it('scores a guest on a show as their own source and leaves the host alone', async () => {
    const show = await upsertSource(db, { kind: 'show', externalId: 'UCshow', name: 'Taiki Maeda' });
    await upsertSource(db, { kind: 'x_account', externalId: 'u9', name: 'Arthur', handle: 'Arthur_0x' });
    const feed = await db.query<{ id: string }>(`insert into feeds (kind, name, external_ref) values ('youtube', 'show', 'UCshow') returning id`);
    await upsertItem(db, { platform: 'youtube', externalId: 'v1', feedId: feed.rows[0]!.id, sourceId: show, kind: 'episode', text: 'transcript', publishedAt: clock }, clock);
    llmSignals = [{ speaker: 'Arthur0x' }, { speaker: 'Taiki', asset: 'BTC' }, { speaker: 'Arthur 0x', asset: 'ETH' }];
    await extractPending(ctx);
    const { rows } = await db.query<Record<string, unknown>>(
      `select s.asset_text, s.speaker, p.name as person, p.kind, (p.meta->>'sameAsSourceId') is not null as linked
         from signals s left join sources p on p.id = s.speaker_source_id order by s.asset_text`,
    );
    expect(rows).toEqual([
      { asset_text: 'BTC', speaker: 'Taiki', person: null, kind: null, linked: false },
      { asset_text: 'ETH', speaker: 'Arthur 0x', person: 'Arthur0x', kind: 'person', linked: true },
      { asset_text: 'SOL', speaker: 'Arthur0x', person: 'Arthur0x', kind: 'person', linked: true },
    ]);
  });

  it('settles show speakers against the cast and the description, not the captions', async () => {
    const show = await upsertSource(db, { kind: 'show', externalId: 'UCeasy', name: 'Easy | Not So Easy Money' });
    await db.query(`update sources set meta = $2::jsonb where id = $1`, [
      show,
      JSON.stringify({ cast: [{ name: 'Easy', role: 'show', aliases: [], handle: null }, { name: 'Kix', role: 'host', aliases: [], handle: null }] }),
    ]);
    const feed = await db.query<{ id: string }>(`insert into feeds (kind, name, external_ref) values ('youtube', 'show', 'UCeasy') returning id`);
    await upsertItem(
      db,
      {
        platform: 'youtube',
        externalId: 'v2',
        feedId: feed.rows[0]!.id,
        sourceId: show,
        kind: 'episode',
        title: 'Markets with a guest',
        text: 'transcript',
        publishedAt: clock,
        raw: { description: 'My full interview with Kyle Soska!' },
      },
      clock,
    );
    llmSignals = [
      { speaker: 'Kicks', asset: 'BTC' },
      { speaker: 'Easy', asset: 'ETH' },
      { speaker: 'Kyle Saska', asset: 'HYPE' },
      { speaker: 'Somebody Heard', asset: 'SOL' },
    ];
    await extractPending(ctx);
    const { rows } = await db.query<Record<string, unknown>>(
      `select s.asset_text, p.name as person from signals s left join sources p on p.id = s.speaker_source_id order by s.asset_text`,
    );
    expect(rows).toEqual([
      { asset_text: 'BTC', person: 'Kix' },
      { asset_text: 'ETH', person: null },
      { asset_text: 'HYPE', person: 'Kyle Soska' },
      { asset_text: 'SOL', person: null },
    ]);
  });

  it('drafts a show\'s cast once, from its episodes, and keeps one "show" voice', async () => {
    const show = await upsertSource(db, { kind: 'show', externalId: 'UC1000x', name: '1000x' });
    await upsertSource(db, { kind: 'show', externalId: 'UCempty', name: 'No episodes yet' });
    const feed = await db.query<{ id: string }>(`insert into feeds (kind, name, external_ref) values ('youtube', 'show', 'UC1000x') returning id`);
    await upsertItem(
      db,
      { platform: 'youtube', externalId: 'v3', feedId: feed.rows[0]!.id, sourceId: show, kind: 'episode', title: 'Fed Raises Rates', text: '', publishedAt: clock, raw: { description: 'Follow Avi: https://x.com/AviFelman' } },
      clock,
    );
    const seen: string[] = [];
    const call = async (req: LlmRequest) => {
      seen.push(req.user);
      return {
        output: {
          cast: [
            { name: 'Avi Felman', role: 'show' as const, aliases: ['Avi', 'avi felman'], handle: '@AviFelman', evidence: 'follow line' },
            { name: 'Jonah Van Bourg', role: 'show' as const, aliases: ['Jonah'], handle: null, evidence: 'description' },
            { name: 'Avi Felman', role: 'host' as const, aliases: [], handle: null, evidence: 'repeat' },
          ],
        },
        stopReason: 'end_turn',
        usage: { inputTokens: 3000, outputTokens: 300 },
      };
    };
    expect(await draftCasts(ctx, { limit: 5, call })).toMatchObject({ drafted: 1 });
    expect(seen[0]).toContain('Follow Avi: x.com/AviFelman');
    const { rows } = await db.query<{ cast: unknown; status: string }>(`select meta->'cast' as cast, meta->>'castStatus' as status from sources where id = $1`, [show]);
    expect(rows[0]).toEqual({
      status: 'draft',
      cast: [
        { name: 'Avi Felman', role: 'show', aliases: ['Avi'], handle: 'AviFelman' },
        { name: 'Jonah Van Bourg', role: 'host', aliases: ['Jonah'], handle: null },
      ],
    });
    // Drafted once: the next pass leaves it alone until a new draft is asked for.
    expect(await draftCasts(ctx, { limit: 5, call })).toMatchObject({ drafted: 0 });
    await db.query(`update sources set meta = meta || '{"castRedraft": true}'::jsonb where id = $1`, [show]);
    expect(await draftCasts(ctx, { limit: 5, call })).toMatchObject({ drafted: 1 });
  });

  it('keeps a show\'s cast when its feed is read again', async () => {
    const show = await upsertSource(db, { kind: 'show', externalId: 'UCkeep', name: 'Easy' });
    await db.query(`update sources set meta = meta || '{"cast":[{"name":"Easy","role":"show","aliases":[],"handle":null}],"castStatus":"confirmed"}'::jsonb where id = $1`, [show]);
    await upsertSource(db, { kind: 'show', externalId: 'UCkeep', name: 'Easy | Not So Easy Money' });
    const { rows } = await db.query<{ status: string; name: string }>(`select meta->>'castStatus' as status, name from sources where id = $1`, [show]);
    expect(rows[0]).toEqual({ status: 'confirmed', name: 'Easy | Not So Easy Money' });
    // A placeholder account loses its mark once its profile arrives.
    await upsertSource(db, { kind: 'x_account', externalId: '77', name: '77' }, { placeholder: true });
    await upsertSource(db, { kind: 'x_account', externalId: '77', name: 'Real', handle: 'real', meta: { verified: false } });
    const acct = await db.query<{ meta: Record<string, unknown> }>(`select meta from sources where external_id = '77'`);
    expect(acct.rows[0]!.meta).toEqual({ verified: false });
  });

  it('converts labelled timeframes the model did not convert', async () => {
    expect(horizonFromLabel('1 to 2 years')).toBeCloseTo(547.5);
    expect(horizonFromLabel('next few months')).toBe(30);
    expect(horizonFromLabel('this cycle')).toBe(365);
    expect(horizonFromLabel('soon')).toBeNull();
    expect(horizonFromLabel('core holding')).toBe(365);
    expect(horizonFromLabel('a quick scalp')).toBe(1);
    expect(horizonFromLabel('hold until Friday')).toBe(1);
    await addPost('1', 'long SOL for 1 to 2 years');
    llmSignals = [{ timeframe: '1 to 2 years', horizon_days: null }];
    await extractPending(ctx);
    const { rows } = await db.query<{ days: number }>('select (horizon_seconds / 86400)::int as days from signals');
    expect(rows[0]!.days).toBe(547);
  });

  it('stops pricing when CoinGecko credits run out and resumes later', async () => {
    await addPost('1', 'long SOL');
    llmSignals = [{}];
    await extractPending(ctx);
    await setBudget(db, 'coingecko', { dailyLimit: 0 }, clock);
    expect((await priceSignals(ctx)).blocked?.reason).toBe('daily');
    await setBudget(db, 'coingecko', { dailyLimit: 100 }, clock);
    expect((await priceSignals(ctx)).priced).toBe(1);
  });

  it('computes direction-adjusted returns and picks assets conservatively', () => {
    expect(callReturn('long', 100, 110)).toBeCloseTo(10);
    expect(callReturn('short', 100, 110)).toBeCloseTo(-10);
    const coins = [
      { id: 'a', name: 'Alpha', symbol: 'ABC', market_cap_rank: null },
      { id: 'b', name: 'Beta', symbol: 'ABC', market_cap_rank: null },
    ];
    expect(pickCoin(coins, 'ABC')).toBeNull();
    expect(pickCoin([{ ...coins[0]!, market_cap_rank: 900 }, coins[1]!], '$abc')?.id).toBe('a');
    expect(pickCoin([{ id: 'h', name: 'Hyperliquid', symbol: 'HYPE', market_cap_rank: 20 }], 'hyperliquid')?.id).toBe('h');
    expect(pickTokenized([{ id: 'x', name: 'Tesla xStock', symbol: 'TSLAX', market_cap_rank: 300 }], 'TSLA')?.id).toBe('x');
    expect(pickTokenized([{ id: 'c', name: 'TeslaCoin', symbol: 'TSLA', market_cap_rank: 5 }], 'TSLA')).toBeNull();
    expect(pickTokenized([{ id: 'abbv', name: 'AbbVie xStock', symbol: 'ABBVX', market_cap_rank: 300 }], 'BB')).toBeNull();
    expect(marketHint('xyz:TSLA')).toEqual({ ticker: 'TSLA', assetClass: 'stock' });
    expect(marketHint('kPEPE')).toEqual({ ticker: 'PEPE', assetClass: 'crypto' });
  });
});

describe('Hyperdash trader import', () => {
  const position = (over: Record<string, unknown> = {}) => ({
    coin: 'SOL', size: '100', entry_px: '100', position_value: '10000', unrealized_pnl: '0',
    leverage_value: 5, leverage_type: 'cross', liquidation_px: null, ...over,
  });

  async function poll() {
    await db.query(`update feeds set next_poll_at = $1, locked_until = null where kind = 'hyperdash'`, [clock.toISOString()]);
    return runFeed(ctx, (await claimDueFeed(ctx))!);
  }

  beforeEach(async () => {
    await db.query(
      `insert into feeds (kind, name, external_ref, config) values ('hyperdash', 'traders', 'traders', $1::jsonb)`,
      [JSON.stringify({ wallets: [{ name: 'Whale', address: WALLET }] })],
    );
  });

  it('turns a position into an open call, tracks it, and resolves it with the real exit', async () => {
    hd.positions = [position()];
    expect(await poll()).toMatchObject({ status: 'ok', fetched: 1, added: 1, cost: 30 });
    let rows = (await db.query<Record<string, unknown>>(
      `select s.origin, s.type, s.direction, s.outcome, s.leverage::float8 as leverage, s.size_usd::float8 as size_usd,
              s.entry_price::float8 as entry_price, s.asset_hint->>'preexisting' as preexisting, a.symbol
         from signals s left join assets a on a.id = s.asset_id`,
    )).rows;
    expect(rows[0]).toEqual({ origin: 'trade', type: 'call', direction: 'long', outcome: 'open', leverage: 5, size_usd: 10000, entry_price: 100, preexisting: 'true', symbol: 'SOL' });

    // Price moves and the trader adds: same call, refreshed.
    clock = new Date('2026-12-02T13:00:00.000Z');
    hd.positions = [position({ size: '200', entry_px: '105', position_value: '24000' })];
    expect(await poll()).toMatchObject({ added: 0 });
    rows = (await db.query<Record<string, unknown>>(
      `select entry_price::float8 as entry_price, round(return_pct, 2)::float8 as ret from signals`,
    )).rows;
    expect(rows).toEqual([{ entry_price: 105, ret: 14.29 }]);

    // Position gone: resolved from the completed trade.
    clock = new Date('2026-12-02T14:00:00.000Z');
    hd.positions = [];
    hd.completed = [{ coin: 'SOL', side: 'long', open_time: 1, close_time: clock.getTime() - 1000, entry_px: '105', exit_px: '126', net_pnl: '4100' }];
    expect(await poll()).toMatchObject({ status: 'ok', cost: 332 });
    rows = (await db.query<Record<string, unknown>>(
      `select outcome, exit_price::float8 as exit_price, realized_pnl_usd::float8 as pnl, round(return_pct, 2)::float8 as ret from signals`,
    )).rows;
    expect(rows).toEqual([{ outcome: 'hit', exit_price: 126, pnl: 4100, ret: 20 }]);
    expect(await spend('hyperdash')).toBe(30 + 30 + 332);
  });

  it('treats a flip as a close and a new call, and flags only first-sync positions as pre-existing', async () => {
    hd.positions = [position()];
    await poll();
    clock = new Date('2026-12-02T13:00:00.000Z');
    hd.positions = [position({ size: '-50', position_value: '5000' }), position({ coin: 'xyz:TSLA', entry_px: '400', position_value: '4000', size: '10' })];
    expect(await poll()).toMatchObject({ added: 2 });
    const { rows } = await db.query<Record<string, unknown>>(
      `select asset_text, direction, outcome, asset_hint->>'preexisting' as preexisting from signals order by created_at, asset_text`,
    );
    expect(rows).toEqual([
      { asset_text: 'SOL', direction: 'long', outcome: 'miss', preexisting: 'true' },
      { asset_text: 'SOL', direction: 'short', outcome: 'open', preexisting: 'false' },
      { asset_text: 'xyz:TSLA', direction: 'long', outcome: 'open', preexisting: 'false' },
    ]);
  });

  it('makes no request when Hyperdash credits are exhausted', async () => {
    await setBudget(db, 'hyperdash', { dailyLimit: 10 }, clock);
    hd.positions = [position()];
    expect(await poll()).toMatchObject({ status: 'budget_blocked', cost: 0 });
    expect(hd.calls).toEqual([]);
  });
});
