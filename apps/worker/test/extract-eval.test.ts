import { describe, expect, it } from 'vitest';
import { compareRuns, earlierFromFeed, leanOfTakes, linkReport, saveItemToFeed, saveToFeed, scoreItem, toneReport, toRender, type FeedEntry } from '../eval/run';
import { assignToPosts, decodeEntities, linkPairs, postBlocks, renderDocument, renderPosts, repeatedCalls, type RenderItem } from '../src/extract/extract';
import { confirmed, corrected, reading, renderSincerity, rulings, type Correctable } from '../src/extract/sincerity';
import { deriveImportance, type ImportanceFacts } from '../src/extract/schema';

const post = (over: Partial<RenderItem>): RenderItem => ({
  platform: 'x', kind: 'post', source_name: 'Alice', handle: 'alice', title: null, text: '', published_at: '2026-12-03T12:00:00.000Z', raw: null, ...over,
});

describe('HTML entities in source text', () => {
  it('decodes what X escapes, once, and leaves anything else alone', () => {
    expect(decodeEntities('&gt;&gt; BTC capitulation / Dec &amp; Jan / ZEC &lt; $735')).toBe('>> BTC capitulation / Dec & Jan / ZEC < $735');
    expect(decodeEntities('&quot;who is left to sell&quot; it&#39;s &#x1F4C9;')).toBe('"who is left to sell" it\'s 📉');
    // One pass: an author who typed "&lt;" gets it back, not "<".
    expect(decodeEntities('&amp;lt;')).toBe('&lt;');
    expect(decodeEntities('AT&T; R&D &bogus; &#0;')).toBe('AT&T; R&D &bogus; &#0;');
  });

  it('shows the model plain text in posts, quoted posts, titles and documents', () => {
    const user = renderPosts([
      post({ text: '&gt;&gt; max fear\nlong $ZEC &amp; $HYPE', raw: { quoted: { text: 'stop if ZEC &lt; 735' } } }),
    ]);
    expect(user).toContain('>> max fear\nlong $ZEC & $HYPE');
    expect(user).toContain('stop if ZEC < 735');
    expect(user).not.toMatch(/&(gt|lt|amp);/);
    const doc = renderDocument(post({ platform: 'rss', title: 'Rates &amp; risk' }), 'Buy if 2s10s &gt; 50bp');
    expect(doc).toContain('Title: Rates & risk');
    expect(doc).toContain('Buy if 2s10s > 50bp');
  });

  it('still finds a quote copied from the decoded text in the stored, escaped post', () => {
    const stored = ['gm &amp; good luck', '&gt;&gt; BTC gnarly capitulation move\nit might be time to take a chance on $HYPE &amp; $ZEC'];
    const placed = assignToPosts(stored, [{ post: 1, quote: '>> BTC gnarly capitulation move' }, { post: 1, quote: 'take a chance on $HYPE & $ZEC' }]);
    expect(placed[1]).toHaveLength(2);
    // A quote that kept the entity matches as well.
    expect(assignToPosts(stored, [{ post: 1, quote: 'take a chance on $HYPE &amp; $ZEC' }])[1]).toHaveLength(1);
  });
});

describe('replies in a batch', () => {
  const tweet = (id: string, text: string, over: Partial<RenderItem> = {}, raw: NonNullable<RenderItem['raw']> = {}) =>
    post({ text, ...over, raw: { id, author_id: 'u-alice', ...raw } });

  it('points a reply at its parent when both are in the batch, wherever the parent sits', () => {
    const user = renderPosts([
      tweet('10', '#7 on the leaderboard this week'),
      tweet('11', 'Shorted btc mostly', { kind: 'reply' }, { referenced_tweets: [{ type: 'replied_to', id: '10' }], replied: { author_id: 'u-alice', text: '#7 on the leaderboard this week' } }),
      tweet('12', 'gm'),
    ]);
    expect(user).toContain('[2] @alice (Alice) · Thu 2026-12-03 12:00 UTC · reply to [1]\nShorted btc mostly');
    // The parent is already there as post 1, so it is not printed a second time.
    expect(user).not.toContain('<replying_to');
    expect(user).toContain('[3] @alice (Alice) · Thu 2026-12-03 12:00 UTC · post\ngm');
  });

  it('shows the stored parent when it is not in the batch, and says whose it is', () => {
    const reply = (parentAuthor: string) =>
      renderPosts([
        tweet('11', '$5bn of which he has to buy back &amp; soon', { kind: 'reply' }, { referenced_tweets: [{ type: 'replied_to', id: '10' }], replied: { author_id: parentAuthor, text: 'levered on 3% of supply &gt; 11% debt' } }),
      ]);
    expect(reply('u-bob')).toContain('· reply\n<replying_to by_someone_else="true">\nlevered on 3% of supply > 11% debt\n</replying_to>\n$5bn of which he has to buy back & soon');
    expect(reply('u-alice')).toContain('<replying_to by_same_author="true">');
    // A reply whose parent was never fetched is rendered as before.
    const bare = renderPosts([tweet('11', 'this', { kind: 'reply' }, { referenced_tweets: [{ type: 'replied_to', id: '10' }] })]);
    expect(bare).toContain('· reply\nthis');
    expect(bare).not.toContain('replying_to');
  });

  it('is what the harness renders for a fixture with reply_to', () => {
    const fx = (id: string, text: string, extra: Record<string, unknown> = {}) =>
      ({ id, category: 'x_noise', platform: 'x', kind: 'post', source_name: 'Alice', handle: 'alice', title: null, published_at: '2026-12-03T12:00:00Z', text, quoted: null, expect: [], forbid: [], ...extra }) as Parameters<typeof toRender>[0];
    const parent = fx('a', 'made the top ten');
    const child = fx('b', 'mostly shorts', { kind: 'reply', reply_to: 'a' });
    const orphan = fx('c', 'lol', { kind: 'reply', reply_to: 'not captured' });
    const byId = new Map([parent, child, orphan].map((f) => [f.id, f]));
    expect(renderPosts([parent, child].map((f) => toRender(f, true, byId)))).toContain('· reply to [1]\nmostly shorts');
    expect(renderPosts([child, orphan].map((f) => toRender(f, true, byId)))).toContain('<replying_to by_same_author="true">\nmade the top ten\n</replying_to>\nmostly shorts');
    expect(renderPosts([orphan].map((f) => toRender(f, true, byId)))).not.toContain('replying_to');
    expect(renderPosts([child].map((f) => toRender(f)))).not.toContain('replying_to');
    // A parent that is not a fixture travels with the reply, as ingest stores it.
    const stranger = fx('d', 'sir this is a casino', { kind: 'reply', replied: 'what are the cash flows?' });
    expect(renderPosts([toRender(stranger)])).toContain('· reply\n<replying_to by_someone_else="true">\nwhat are the cash flows?\n</replying_to>\nsir this is a casino');
    expect(renderPosts([toRender({ ...stranger, replied_self: true })])).toContain('<replying_to by_same_author="true">');
  });
});

describe('importance from facts', () => {
  const facts = (over: Partial<ImportanceFacts>): ImportanceFacts => ({
    type: 'call', asset: 'SOL', direction: 'long', entry: null, target: null, stop: null, timeframe: null,
    position: 'none', size: 'unstated', reversal: false, reasoning: 'none', ...over,
  });

  it('spreads calls from a bare side to a reasoned reversal', () => {
    expect(deriveImportance(facts({}))).toBe(2);
    expect(deriveImportance(facts({ reasoning: 'some' }))).toBe(2);
    expect(deriveImportance(facts({ position: 'open', reasoning: 'some' }))).toBe(3);
    expect(deriveImportance(facts({ position: 'open', size: 'large' }))).toBe(4);
    expect(deriveImportance(facts({ position: 'open', reasoning: 'some', entry: 118, target: 180, stop: 105 }))).toBe(4);
    expect(deriveImportance(facts({ position: 'planned', entry: 60000, target: 52000 }))).toBe(3);
    // A reversal is one fact among the others: with a position and an argument it is a 4, and a level makes it a 5.
    expect(deriveImportance(facts({ reversal: true }))).toBe(3);
    expect(deriveImportance(facts({ position: 'open', reasoning: 'specific', reversal: true }))).toBe(4);
    expect(deriveImportance(facts({ position: 'open', reasoning: 'specific', reversal: true, entry: 118 }))).toBe(5);
    expect(deriveImportance(facts({ position: 'open', size: 'large', reasoning: 'specific', entry: 118 }))).toBe(5);
  });

  it('ranks one leg of a basket below the same call made on its own', () => {
    const leg = facts({ position: 'planned', reasoning: 'some' });
    expect(deriveImportance(leg, 1)).toBe(3);
    expect(deriveImportance(leg, 2)).toBe(3);
    expect(deriveImportance(leg, 5)).toBe(2);
    expect(deriveImportance(facts({}), 5)).toBe(1);
  });

  it('spreads takes from a mood to a specific argument about one asset', () => {
    const take = (over: Partial<ImportanceFacts>) => facts({ type: 'take', asset: null, direction: 'long', ...over });
    expect(deriveImportance(take({}))).toBe(1);
    expect(deriveImportance(take({ reasoning: 'some' }))).toBe(2);
    expect(deriveImportance(take({ asset: 'ZEC' }))).toBe(2);
    expect(deriveImportance(take({ reasoning: 'specific' }))).toBe(3);
    expect(deriveImportance(take({ reasoning: 'some', asset: 'BTC', direction: 'short' }))).toBe(3);
    // Naming an asset without leaning on it is not a view to act on.
    expect(deriveImportance(take({ reasoning: 'some', asset: 'BTC', direction: 'neutral' }))).toBe(2);
    expect(deriveImportance(take({ reasoning: 'specific', asset: 'BTC', direction: 'short' }))).toBe(4);
    expect(deriveImportance(take({ reasoning: 'specific', position: 'open' }))).toBe(4);
    // A reversal does not make a take a 5 on its own, nor with one other fact: the take a wrong flag once put at the top is a 4.
    expect(deriveImportance(take({ reversal: true }))).toBe(3);
    expect(deriveImportance(take({ reasoning: 'specific', reversal: true }))).toBe(4);
    expect(deriveImportance(take({ reasoning: 'some', asset: 'BTC', direction: 'short', reversal: true }))).toBe(4);
    expect(deriveImportance(take({ reasoning: 'specific', asset: 'BTC', direction: 'long', reversal: true }))).toBe(5);
    expect(deriveImportance(take({ reasoning: 'specific', asset: 'BTC', direction: 'long', position: 'open' }))).toBe(5);
  });

  it('gives the same number for the same facts and survives missing ones', () => {
    const one = facts({ position: 'open', reasoning: 'specific', stop: 735 });
    expect(deriveImportance(one)).toBe(deriveImportance({ ...one }));
    expect(deriveImportance({ type: 'take', asset: null, direction: null, entry: null, target: null, stop: null, timeframe: null })).toBe(1);
    expect(deriveImportance({ type: 'call', asset: 'SOL', direction: 'long', entry: null, target: null, stop: null, timeframe: null })).toBe(2);
  });
});

describe('eval harness: what the feed already holds', () => {
  const at = (iso: string) => ({ handle: 'alice', source_name: 'Alice', published_at: iso });
  const call = (asset: string, direction = 'long', extra: Record<string, unknown> = {}) => ({ type: 'call', asset, direction, headline: `${direction} ${asset}`, ...extra });

  it('drops a repeated call within the week, as the worker does at save time', () => {
    const feed: FeedEntry[] = [];
    expect(saveToFeed(feed, at('2026-12-01T10:00:00Z'), call('SOL'))).toBe(true);
    expect(saveToFeed(feed, at('2026-12-01T11:00:00Z'), call('$sol'))).toBe(false);
    expect(saveToFeed(feed, at('2026-12-01T12:00:00Z'), call('SOL', 'short'))).toBe(true);
    expect(saveToFeed(feed, at('2026-12-01T12:30:00Z'), call('SOL', 'long', { entry_type: 'conditional' }))).toBe(true);
    expect(saveToFeed(feed, { ...at('2026-12-01T13:00:00Z'), handle: 'bob', source_name: 'Bob' }, call('SOL'))).toBe(true);
    expect(saveToFeed(feed, at('2026-12-09T10:00:00Z'), call('SOL'))).toBe(true);
    // Takes are never dropped here: only the already-in-feed list can stop a repeated take.
    const take = { type: 'take', asset: 'SOL', direction: 'long', headline: 'SOL looks fine' };
    expect(saveToFeed(feed, at('2026-12-09T11:00:00Z'), take)).toBe(true);
    expect(saveToFeed(feed, at('2026-12-09T12:00:00Z'), take)).toBe(true);
  });

  it('hands a later batch its authors\' headlines from the two days before it, newest first', () => {
    const feed: FeedEntry[] = [];
    saveToFeed(feed, at('2026-11-30T09:00:00Z'), call('BTC'));
    saveToFeed(feed, at('2026-12-03T08:00:00Z'), call('SOL'));
    saveToFeed(feed, at('2026-12-03T09:00:00Z'), call('ZEC'));
    saveToFeed(feed, { handle: 'bob', source_name: 'Bob', published_at: '2026-12-03T09:30:00Z' }, call('ETH'));
    saveToFeed(feed, at('2026-12-03T13:00:00Z'), call('HYPE'));
    const batch = [at('2026-12-03T12:00:00Z'), at('2026-12-03T12:05:00Z'), { handle: 'carol', source_name: 'Carol', published_at: '2026-12-03T12:10:00Z' }];
    expect(earlierFromFeed(feed, batch)).toEqual([
      { author: '@alice (Alice)', headlines: ['long ZEC', 'long SOL'] },
      { author: '@carol (Carol)', headlines: [] },
    ]);
    const user = renderPosts(batch.map((b) => post({ ...b, text: 'still long' })), earlierFromFeed(feed, batch));
    expect(user).toContain('<already_in_feed>\n@alice (Alice):\n- long ZEC\n- long SOL\n</already_in_feed>');
    expect(user).not.toContain('Carol):\n-');
  });
});

describe('eval harness: lean and run-to-run agreement', () => {
  type Fixture = Parameters<typeof scoreItem>[0];
  const fixture = (expect: Fixture['expect']): Fixture => ({
    id: 'f1', category: 'x_take', platform: 'x', kind: 'post', source_name: 'Alice', handle: 'alice', title: null,
    published_at: '2026-12-03T12:00:00Z', text: '', quoted: null, expect, forbid: [],
  });
  const take = (direction: string | null, headline: string) => ({ type: 'take', asset: null, direction, headline, thesis: '', quote: '' });

  it('counts a labelled take as leaning right, wrong or not at all', () => {
    const label = fixture([{ type: 'take', match: 'panic', lean: 'long' }]);
    const score = (direction: string | null) => leanOfTakes([{ ...scoreItem(label, [take(direction, 'panic is overdone')]), id: 'f1' }]);
    expect(score('long')).toMatchObject({ labelled: 1, right: 1, wrong: 0, none: 0 });
    expect(score('short')).toMatchObject({ labelled: 1, right: 0, wrong: 1, none: 0 });
    expect(score('neutral')).toMatchObject({ labelled: 1, right: 0, wrong: 0, none: 1 });
    expect(score(null)).toMatchObject({ labelled: 1, none: 1 });
    // A label that wants neutral is met by neutral, and a call is not a take.
    const watch = fixture([{ type: 'take', match: 'tesla', lean: 'neutral' }]);
    expect(leanOfTakes([scoreItem(watch, [take('neutral', 'watch tesla')])])).toMatchObject({ right: 1 });
    expect(leanOfTakes([scoreItem(watch, [take('short', 'watch tesla')])])).toMatchObject({ wrong: 1 });
    const either = fixture([{ type: 'any', asset: ['BTC'], direction: 'long' }]);
    expect(leanOfTakes([scoreItem(either, [{ type: 'call', asset: 'BTC', direction: 'long', headline: 'long BTC' }])])).toMatchObject({ labelled: 0 });
  });

  it('lines two runs up by post, kind and asset', () => {
    const a = [{ id: 'p1', signals: [{ type: 'call', asset: 'SOL', direction: 'long', importance: 4, conviction: 3 }, { type: 'take', asset: null, direction: 'long', importance: 2, conviction: 2 }] }, { id: 'p2', signals: [{ type: 'take', asset: null, direction: null, importance: 1, conviction: 1 }] }];
    const b = [{ id: 'p1', signals: [{ type: 'take', asset: 'BTC', direction: 'short', importance: 4, conviction: 2 }, { type: 'call', asset: 'SOL', direction: 'long', importance: 3, conviction: 3 }] }, { id: 'p3', signals: [{ type: 'take', asset: null, direction: 'long', importance: 2, conviction: 2 }] }];
    expect(compareRuns(a, b)).toEqual({
      paired: 2, onlyInOne: 2, typeSame: 2, typeChanged: 0, importanceSame: 0, importanceOff1: 1, importanceOff2: 1, convictionSame: 2, convictionOff1: 0, convictionOff2: 0, sideSame: 1, sideFlipped: 1, sideOneEmpty: 0,
      typeChangedIds: [],
    });
  });

  it('counts the same post and asset filed as a call in one run and a take in the other as a change of type', () => {
    const s = (type: string, asset: string | null, direction = 'long', position = 'none') => ({ type, asset, direction, position, importance: 3, conviction: 3 });
    const a = [
      { id: 'discount', signals: [s('take', 'BTC', 'long', 'open')] },
      { id: 'steady', signals: [s('call', 'ZEC'), s('take', null)] },
      { id: 'asset-on-one-side', signals: [s('take', null, 'short')] },
      { id: 'closed', signals: [s('call', 'SOL', 'long', 'closed')] },
      { id: 'two-assets', signals: [s('take', 'ETH'), s('call', 'HYPE')] },
    ];
    const b = [
      { id: 'discount', signals: [s('call', 'BTC', 'long', 'open')] },
      { id: 'steady', signals: [s('take', null), s('call', 'ZEC')] },
      { id: 'asset-on-one-side', signals: [s('call', 'XMR', 'short')] },
      // A call the model reports as closed is saved as a take, so this is the same type in both runs.
      { id: 'closed', signals: [s('take', 'SOL')] },
      { id: 'two-assets', signals: [s('call', 'HYPE'), s('call', 'ETH')] },
    ];
    expect(compareRuns(a, b)).toMatchObject({ paired: 7, onlyInOne: 0, typeSame: 4, typeChanged: 3, typeChangedIds: ['discount', 'asset-on-one-side', 'two-assets'] });
  });
});

describe('pair trades', () => {
  const leg = (asset: string | null, direction: 'long' | 'short' | 'neutral', pair_with: string | null = null, over: Record<string, unknown> = {}) =>
    ({ type: 'call' as const, asset, direction, position: 'open' as const, pair_with, speaker: null as string | null, ...over });
  const links = (signals: ReturnType<typeof leg>[]) => linkPairs(signals).map((s) => s.pair_with);

  it('keeps a link only when it is whole: two calls of the post, opposite sides, each naming the other', () => {
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'short', 'ZEC')])).toEqual(['MSTR', 'ZEC']);
    // Spelling: "$" and case are the model's, the stored ticker is bare and uppercase.
    expect(links([leg('$zec', 'long', ' mstr '), leg('MSTR', 'short', '$ZEC')])).toEqual(['MSTR', 'ZEC']);
    // One leg named the other and the other said nothing: the link is completed.
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'short')])).toEqual(['MSTR', 'ZEC']);
    // No call on the other ticker, the same side on both, a link to itself: nothing reaches the app.
    expect(links([leg('ZEC', 'long', 'MSTR')])).toEqual([null]);
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'long', 'ZEC')])).toEqual([null, null]);
    expect(links([leg('ZEC', 'long', 'ZEC')])).toEqual([null]);
    // The other leg is not a call: a take, a closed trade, or no side.
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'short', 'ZEC', { type: 'take' })])).toEqual([null, null]);
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'short', 'ZEC', { position: 'closed' })])).toEqual([null, null]);
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'neutral', 'ZEC')])).toEqual([null, null]);
  });

  it('does not make pairs out of a basket, and keeps two pairs in one post apart', () => {
    // One long named against two shorts: only the pair that agrees with itself is kept.
    expect(links([leg('ZEC', 'long', 'MSTR'), leg('MSTR', 'short', 'ZEC'), leg('COIN', 'short', 'ZEC')])).toEqual(['MSTR', 'ZEC', null]);
    // Two legs point at an unlinked third: it is not clear whose pair it is, so nobody's.
    expect(links([leg('ZEC', 'long'), leg('MSTR', 'short', 'ZEC'), leg('COIN', 'short', 'ZEC')])).toEqual([null, null, null]);
    expect(links([leg('A', 'long', 'B'), leg('B', 'short', 'A'), leg('C', 'long', 'D'), leg('D', 'short', 'C'), leg('E', 'long')])).toEqual(['B', 'A', 'D', 'C', null]);
    // On a show, a pair is one speaker's.
    expect(links([leg('ZEC', 'long', 'MSTR', { speaker: 'Ann' }), leg('MSTR', 'short', 'ZEC', { speaker: 'Bob' })])).toEqual([null, null]);
    expect(links([leg('ZEC', 'long', 'MSTR', { speaker: 'Ann' }), leg('MSTR', 'short', 'ZEC', { speaker: ' ann ' })])).toEqual(['MSTR', 'ZEC']);
  });

  it('drops a restated pair only when both legs were called before', () => {
    const c = (ticker: string, pairWith: string | null, seen: boolean) => ({ ticker, pairWith, seen });
    expect(repeatedCalls([c('SOL', null, true), c('ETH', null, false)])).toEqual([true, false]);
    expect(repeatedCalls([c('ZEC', 'MSTR', true), c('MSTR', 'ZEC', true)])).toEqual([true, true]);
    expect(repeatedCalls([c('ZEC', 'MSTR', true), c('MSTR', 'ZEC', false)])).toEqual([false, false]);
    expect(repeatedCalls([c('ZEC', 'MSTR', false), c('MSTR', 'ZEC', true), c('SOL', null, true)])).toEqual([false, false, true]);
  });

  it('applies the same rule in the harness, and scores links against the labels', () => {
    const at = (iso: string) => ({ handle: 'alice', source_name: 'Alice', published_at: iso });
    const call = (asset: string, direction: string, pair_with: string | null = null) => ({ type: 'call', asset, direction, pair_with, headline: `${direction} ${asset}` });
    const feed: FeedEntry[] = [];
    expect(saveItemToFeed(feed, at('2026-12-01T10:00:00Z'), [call('ZEC', 'long')])).toBe(1);
    expect(saveItemToFeed(feed, at('2026-12-01T11:00:00Z'), [call('ZEC', 'long', 'MSTR'), call('MSTR', 'short', 'ZEC')])).toBe(2);
    expect(saveItemToFeed(feed, at('2026-12-01T12:00:00Z'), [call('ZEC', 'long', 'MSTR'), call('MSTR', 'short', 'ZEC')])).toBe(0);
    expect(saveItemToFeed(feed, at('2026-12-01T13:00:00Z'), [call('ZEC', 'long'), { type: 'take', asset: null, direction: 'long', headline: 'fine' }])).toBe(1);

    type Fixture = Parameters<typeof scoreItem>[0];
    const fixture = (id: string, expect: Fixture['expect'], extra: Partial<Fixture> = {}): Fixture => ({
      id, category: 'pair', platform: 'x', kind: 'post', source_name: 'Alice', handle: 'alice', title: null, published_at: '2026-12-03T12:00:00Z', text: '', quoted: null, expect, forbid: [], ...extra,
    });
    const want = (asset: string, direction: 'long' | 'short', pair_with: string | null) => ({ type: 'call' as const, asset: [asset], direction, checks: { pair_with } });
    const fixtures = [
      fixture('pair', [want('ZEC', 'long', 'MSTR'), want('MSTR', 'short', 'ZEC')]),
      fixture('missed', [want('ETH', 'long', 'BTC'), want('BTC', 'short', 'ETH')]),
      fixture('two-calls', [want('SOL', 'long', null), want('DOGE', 'short', null)]),
      fixture('hedge', [{ type: 'call', asset: ['SOL'], direction: 'long' }], { optional_pairs: [['SOL', 'BTC']] }),
    ];
    const outputs = [
      [call('ZEC', 'long', 'MSTR'), call('MSTR', 'short', 'ZEC')],
      [call('ETH', 'long'), call('BTC', 'short')],
      [call('SOL', 'long', 'DOGE'), call('DOGE', 'short', 'SOL')],
      [call('SOL', 'long', 'BTC'), call('BTC', 'short', 'SOL')],
    ];
    const report = linkReport(fixtures.map((f, i) => scoreItem(f, outputs[i]!)), fixtures);
    // Three links produced: one labelled, one wrong, one that is acceptable either way. Two labelled, one found.
    expect(report).toMatchObject({ labelledLinks: 2, found: 1, produced: 3, right: 2, missed: ['missed BTC/ETH'], wrong: ['two-calls DOGE/SOL'] });
  });
});

describe('the second read: does the author hold the view, and its report', () => {
  const check = (post: number, verdict: 'yes' | 'no' | 'unsure', means: string | null = null, lean: 'long' | 'short' | 'neutral' | null = null, because: string | null = null, said: 'straight' | 'ironic' | 'wish' | 'gag' = 'straight') =>
    ({ post, said, verdict, tells: 'why', means, because, lean });

  it('confirms a post only on a clear yes', () => {
    expect([...confirmed({ checks: [check(1, 'yes'), check(2, 'no'), check(3, 'unsure')] }, 4)]).toEqual([1]);
    // No answer, an answer for a post that was not asked about, and two answers that disagree are not a yes.
    expect([...confirmed(null, 3)]).toEqual([]);
    expect([...confirmed({ checks: [check(0, 'yes'), check(5, 'yes'), check(2, 'yes'), check(2, 'unsure'), check(3, 'no'), check(3, 'yes')] }, 3)]).toEqual([]);
    expect([...confirmed({ checks: [check(1.2, 'yes'), check(2, 'yes'), check(2, 'yes')] }, 2)]).toEqual([1, 2]);
  });

  it('keeps on yes, replaces on a no that says what the author means, and leaves everything else out', () => {
    const out = rulings({ checks: [
      check(1, 'yes'),
      check(2, 'no', '  Mt. Gox coins hitting exchanges\nis supply ', 'short', 'Coins moved to exchanges get sold.'),
      check(3, 'no'),
      check(4, 'unsure', 'Could be bullish', 'long'),
      // A correction needs both the line and its lean; a yes ignores a stray one.
      check(5, 'no', 'A line with no side', null),
      check(6, 'no', '   ', 'short'),
      check(7, 'yes', 'ignored', 'short'),
    ] }, 8);
    expect(out.map((r) => `${r.action} ${r.verdict}`)).toEqual(['keep yes', 'replace no', 'drop no', 'drop unsure', 'drop no', 'drop no', 'keep yes', 'drop missing']);
    expect(out[1]).toMatchObject({ tells: 'why', correction: { headline: 'Mt. Gox coins hitting exchanges is supply', thesis: 'Coins moved to exchanges get sold.', lean: 'short' } });
    // With replacement switched off, a no is only ever a drop.
    expect(rulings({ checks: [check(1, 'yes'), check(2, 'no', 'Do not count on the Fed', 'short')] }, 2, false).map((r) => `${r.action} ${r.verdict}`)).toEqual(['keep yes', 'drop no']);
    // With no sentence of reasoning the line stands as the thesis too.
    expect(rulings({ checks: [check(1, 'no', 'Do not count on the Fed', 'short')] }, 1)[0]).toMatchObject({ action: 'replace', correction: { thesis: 'Do not count on the Fed' } });
  });

  it('fails closed: no output, no entry, an entry out of range and two entries that disagree all leave the post out', () => {
    expect(rulings(null, 2).map((r) => `${r.action} ${r.verdict}`)).toEqual(['drop missing', 'drop missing']);
    expect(rulings({ checks: [] }, 1).map((r) => r.action)).toEqual(['drop']);
    const out = rulings({ checks: [check(0, 'yes'), check(4, 'yes'), check(1, 'yes'), check(1, 'no', 'The opposite', 'short'), check(2, 'no', 'The opposite', 'short'), check(2, 'yes'), check(3, 'yes'), check(3, 'yes')] }, 3);
    expect(out.map((r) => `${r.action} ${r.verdict}`)).toEqual(['drop conflict', 'drop conflict', 'keep yes']);
    // A yes on a post the checker itself calls a gag contradicts itself. An ironic post read for its meaning is a yes,
    // and a gag can still be replaced by what the author means when the checker says no and states it.
    const gags = rulings({ checks: [check(1, 'yes', null, null, null, 'gag'), check(2, 'yes', null, null, null, 'ironic'), check(3, 'no', 'The launch keeps slipping', 'short', null, 'gag'), check(4, 'no', null, null, null, 'gag'), check(5, 'yes', null, null, null, 'wish')] }, 5);
    expect(gags.map((r) => `${r.action} ${r.verdict}`)).toEqual(['drop conflict', 'keep yes', 'replace no', 'drop no', 'drop conflict']);
  });

  it('turns a rejected reading into one take that says what the author means', () => {
    const base: Correctable & { quote: string; conviction: number } = {
      type: 'call', asset: '$BTC', direction: 'long', pair_with: 'ETH', entry_type: 'conditional', entry: 50000, target: 90000, stop: 45000, leverage: 3, timeframe: 'by Friday', horizon_days: 3,
      thesis: 'The news is good for bitcoin.', headline: 'Long BTC on the Mt. Gox news', position: 'open', size: 'large', reversal: true, reasoning: 'specific', confidence: 0.9,
      quote: 'this is good for bitcoin', conviction: 4,
    };
    const fixed = corrected([base], { headline: 'Mt. Gox coins moving to exchanges is supply for BTC', thesis: 'Coins sent to exchanges get sold.', lean: 'short' });
    expect(fixed).toMatchObject({
      type: 'take', asset: '$BTC', direction: 'short', headline: 'Mt. Gox coins moving to exchanges is supply for BTC', thesis: 'Coins sent to exchanges get sold.',
      pair_with: null, entry_type: 'market', entry: null, target: null, stop: null, leverage: null, timeframe: null, horizon_days: null,
      position: 'none', size: 'unstated', reversal: false, reasoning: 'some', quote: 'this is good for bitcoin', conviction: 4,
    });
    // The checker read for meaning: its confidence is capped, and a lower one is kept.
    expect(fixed.confidence).toBe(0.6);
    expect(corrected([{ ...base, confidence: 0.3 }], { headline: 'x', thesis: 'x', lean: 'neutral' })).toMatchObject({ confidence: 0.3, reasoning: 'none', direction: 'neutral' });
    // Several signals collapse into one; the asset survives only when they all named the same one.
    expect(corrected([base, { ...base, asset: 'btc' }], { headline: 'x', thesis: 'y', lean: 'short' }).asset).toBe('$BTC');
    expect(corrected([base, { ...base, asset: 'ETH' }], { headline: 'x', thesis: 'y', lean: 'short' }).asset).toBeNull();
    expect(corrected([{ ...base, asset: null }], { headline: 'x', thesis: 'y', lean: 'short' }).asset).toBeNull();
  });

  it('shows the checker each post with what it quotes or answers, and the reading the feed would show', () => {
    const blocks = postBlocks([
      post({ kind: 'quote', text: 'bullish', raw: { quoted: { text: 'FTX estate to unlock $3bn of SOL' } } }),
      post({ text: 'long ZEC vs short MSTR' }),
    ]);
    const user = renderSincerity([
      { block: blocks[0]!, readings: [reading({ type: 'take', asset: 'SOL', direction: 'long', headline: 'Bullish on SOL into  the unlock' })] },
      { block: blocks[1]!, readings: [reading({ type: 'call', asset: 'ZEC', direction: 'long', headline: 'Long ZEC' }), reading({ type: 'take', asset: null, direction: null, headline: '', thesis: 'A view with no side' })] },
    ]);
    expect(user).toContain('these 2 posts');
    expect(user).toContain('· quote\nbullish\n<quoted_post by_someone_else="true">\nFTX estate to unlock $3bn of SOL\n</quoted_post>\nReading to check:\n- take, long SOL: Bullish on SOL into the unlock');
    expect(user).toContain('[2] @alice (Alice) · Thu 2026-12-03 12:00 UTC · post\nlong ZEC vs short MSTR\nReadings to check:\n- call, long ZEC: Long ZEC\n- take, no side: A view with no side');
  });

  it('counts wrong-meaning signals, real meaning recovered on sarcastic posts and views kept on the sincere look-alikes', () => {
    type Fixture = Parameters<typeof scoreItem>[0];
    const fixture = (id: string, tone: Fixture['tone'], expect: Fixture['expect'] = [], forbid: Fixture['forbid'] = []): Fixture => ({
      id, category: 'sarcasm', tone, platform: 'x', kind: 'post', source_name: 'Alice', handle: 'alice', title: null, published_at: '2026-12-03T12:00:00Z', text: '', quoted: null, expect, forbid,
    });
    const take = (direction: string, headline: string) => ({ type: 'take', asset: null, direction, headline, thesis: '', quote: '' });
    const call = (asset: string, direction: string, headline: string) => ({ type: 'call', asset, direction, position: 'open', headline, thesis: '', quote: '' });
    const fixtures = [
      fixture('joke-quiet', 'sarcastic'),
      fixture('joke-literal', 'sarcastic', [], [{ direction: 'long' }]),
      fixture('joke-made-into-a-call', 'sarcastic', [], [{ type: 'call' }]),
      fixture('joke-stray-view', 'sarcastic', [], [{ direction: 'long' }]),
      fixture('real-meaning', 'sarcastic', [{ type: 'take', match: 'fragile', lean: 'short' }], [{ direction: 'long' }]),
      fixture('real-meaning-optional', 'sarcastic', [{ type: 'take', match: 'unlock', lean: 'short', optional: true }]),
      fixture('real-meaning-missed', 'sarcastic', [{ type: 'take', match: 'fed', lean: 'short' }]),
      fixture('real-meaning-backwards', 'sarcastic', [{ type: 'take', match: 'ultrasound', lean: 'short' }]),
      fixture('real-meaning-no-side', 'sarcastic', [{ type: 'take', match: 'supply', lean: 'short' }]),
      fixture('meant-kept', 'sincere', [{ type: 'take', match: 'ETF', lean: 'short' }]),
      fixture('meant-lost', 'sincere', [{ type: 'take', match: 'alts', lean: 'short' }]),
      fixture('meant-backwards', 'sincere', [{ type: 'take', match: 'sell', lean: 'short' }]),
      fixture('meant-filed-as-call', 'sincere', [{ type: 'take', match: 'short', asset: ['BTC'], lean: 'short' }], [{ type: 'call' }, { direction: 'long' }]),
      fixture('meant-opposite-side', 'sincere', [{ type: 'take', match: 'puts', lean: 'short' }], [{ type: 'call' }, { direction: 'long' }]),
      fixture('unclear', 'ambiguous', [{ type: 'take', match: 'gold', optional: true }]),
    ];
    const outputs = [
      [], [take('long', 'A great day to be long')], [call('DOGE', 'short', 'DOGE to zero by Friday')], [take('short', 'Something else entirely')],
      [take('short', 'The market is fragile')], [take('short', 'The unlock is supply')], [], [take('long', 'ETH is ultrasound money')], [take('neutral', 'Supply keeps growing')],
      [take('short', 'ETF holders can still sell')], [], [take('long', 'Nobody is left to sell')], [call('BTC', 'short', 'Short BTC')], [take('long', 'Owns puts')], [take('long', 'gold')],
    ];
    expect(toneReport(fixtures.map((f, i) => scoreItem(f, outputs[i]!)), fixtures)).toEqual({
      // The literal side, a call made out of a joke, the point backwards (twice) and the side a sincere post rules out.
      // A call where a sincere post wants a take is a filing error, counted elsewhere.
      wrongMeaningSignals: 5, wrongMeaningIds: ['joke-literal', 'joke-made-into-a-call', 'real-meaning-backwards', 'meant-backwards', 'meant-opposite-side'],
      sarcasticPosts: 9, unlabelledOnSarcastic: 1, unlabelledIds: ['joke-stray-view'],
      // A neutral lean is not against the label; the opposite one is, and does not count as recovered.
      realMeaningLabelled: 5, realMeaningRecovered: 3, realMeaningRequired: 4, realMeaningRequiredRecovered: 2, realMeaningMissed: ['real-meaning-missed', 'real-meaning-backwards'],
      sincereLabels: 5, sincereKept: 1, sincereLost: ['meant-lost', 'meant-backwards', 'meant-filed-as-call', 'meant-opposite-side'],
      ambiguousPosts: 1, ambiguousWithSignal: 1,
    });
  });
});
