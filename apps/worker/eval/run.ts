/**
 * Extraction eval: runs the labelled items in fixtures.json through the real prompt and renderers,
 * scores the output against the labels, and writes everything to a JSON file. Nothing is saved to
 * the signals tables. Every model call is reserved against the Anthropic budget in the database
 * named by DATABASE_URL, exactly like the worker's own calls, so a run stops when the budget does.
 *
 *   npx tsx apps/worker/eval/run.ts --out /tmp/eval.json
 *     [--variant path/to/schema.ts]   module exporting SYSTEM_PROMPT and ExtractionSchema (default: src/extract/schema.ts)
 *     [--posts-model M] [--long-model M] [--posts-effort low|medium|high] [--long-effort low|medium|high]
 *     [--batch N]                     posts per call (default: the worker's)
 *     [--posts-max-tokens N] [--long-max-tokens N]   output caps (defaults: the worker's for posts, 6000 for long items)
 *     [--only short|long|id,id]       run a subset
 *     [--fixtures other.json]         another labelled set in the same format (default: fixtures.json)
 *     [--rescore earlier.json]        score an earlier run's signals again, with no model calls
 *     [--order mixed|chrono]          how posts are batched: a stable shuffle (default, what fixtures.json was tuned
 *                                     with) or by publication time, which is what the worker does and puts one
 *                                     author's consecutive posts and reply chains in the same call
 *     [--self-quotes on|off]          whether a fixture's quoted_self flag reaches the renderer (default on)
 *     [--feed on|off]                 whether each batch is shown the headlines earlier batches produced for its
 *                                     authors, as the worker's <already_in_feed> list (default on with --order chrono,
 *                                     where batches follow each other in time; always off with the mixed order)
 *     [--replies on|off]              whether a reply is shown the post it answers when a fixture's reply_to names it (default on)
 *     [--check-model M] [--check-effort low|medium|high]
 *                                     run the worker's second pass (src/extract/sincerity.ts) after each batch: the posts
 *                                     that produced a signal are re-read by M with one question, whether the author holds
 *                                     the view the feed would show. A yes keeps the signals; a no drops them, or replaces
 *                                     them with one take stating what the author means when the checker can say it; unsure
 *                                     drops them. The worker uses claude-haiku-5-5 at high effort (the default effort
 *                                     here); without --check-model the pass is not run
 *     [--recheck earlier.json]        no extraction calls: apply the second pass to an earlier run's signals and score
 *                                     the result (needs --check-model, and the same --fixtures, --order and --batch)
 *     [--plant literal]               with --recheck: before the second pass, every fixture that has a `literal` reading
 *                                     (the sarcasm set: what a literal-minded extractor would write for a sarcastic post)
 *                                     gets that reading in place of its signals. Reports how many of the planted readings
 *                                     the pass stopped, corrected to the right side, or let through
 *     [--compare a.json,b.json]       no model calls: line up two runs of the same fixtures signal by signal and
 *                                     report how often the type (call or take), importance, conviction and the side agree
 *
 * Besides the scores the run reports the spread of conviction and importance, the lean of takes
 * against the labels that give one, and for fixtures that share a `group` (one author restating one
 * view across posts) how many signals each group produced, before and after the worker's save-time
 * rule that drops a call the same person made on the same asset and side within a week.
 * Importance is the variant's deriveImportance(signal) when it exports one, as in the worker.
 * Two things the worker does in code are done here too, with the worker's own functions: pair links
 * are settled per post, and a restated pair is a repeat only when both legs are. The second pass is
 * run only with --check-model. With a `tone` on the fixtures (the sarcasm set) the run reports three
 * numbers, before and after the second pass: wrong-meaning signals (a signal on the opposite side of
 * what the author thinks, or a call made out of a joke), real meaning recovered on the sarcastic
 * posts, and views kept on the sincere look-alikes. With `pair_with` in a label's checks it reports
 * precision and recall of the link, and every signal marked as a reversal is listed.
 *
 * Labels: each item has `expect` (what a careful reader would extract; `optional` entries are fine
 * either way) and `forbid` (readings that are errors). On short items anything unlabelled counts
 * as a false positive. On long excerpts unlabelled signals are listed as "extras" for a person to
 * read, because a ten-minute excerpt cannot be labelled exhaustively.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod';
import { createDb, llmCost, release, reserve, settle } from '@app/core';
import {
  assignToPosts,
  author,
  CHECK_MAX_TOKENS,
  isCallable,
  linkPairs,
  needsSincerityCheck,
  postBlocks,
  repeatedCalls,
  EARLIER_DAYS,
  EARLIER_PER_AUTHOR,
  POSTS_MAX_TOKENS,
  POSTS_PER_CALL,
  renderDocument,
  renderPosts,
  REPEAT_CALL_DAYS,
  type Earlier,
  type RenderItem,
} from '../src/extract/extract';
import { createAnthropicCaller, type LlmRequest } from '../src/extract/llm';
import { corrected, reading, renderSincerity, rulings, SINCERITY_PROMPT, SinceritySchema, type Correctable } from '../src/extract/sincerity';

const ROOT = path.resolve(import.meta.dirname, '../../..');

interface Expect {
  type: 'call' | 'take' | 'any';
  asset?: string[];
  direction?: 'long' | 'short' | 'neutral';
  /** For a take: the lean a careful reader would give it. Only set where it is evident. Falls back to `direction`. */
  lean?: 'long' | 'short' | 'neutral';
  optional?: boolean;
  /** Case-insensitive pattern looked for in the signal's headline, thesis and quote. */
  match?: string;
  checks?: Record<string, unknown>;
  /**
   * Ids of other fixtures in which the same author states this same view. When they share a call,
   * one signal is the right answer, so the label also counts as met by a matching signal on one of those.
   */
  elsewhere?: string[];
  note?: string;
}
interface Forbid {
  type?: 'call' | 'take';
  asset?: string[];
  direction?: string;
  note?: string;
}
interface Fixture {
  id: string;
  category: string;
  platform: string;
  kind: string;
  source_name: string;
  handle: string | null;
  title: string | null;
  published_at: string;
  text: string;
  quoted: string | null;
  /** The quoted post is the author's own earlier post. */
  quoted_self?: boolean;
  /** Id of the post this one replies to, when it is in the set ("not captured" otherwise). Shown to the model as the worker shows it. */
  reply_to?: string;
  /** Text of the post this one replies to, for a parent that is not a fixture. Someone else's unless replied_self. */
  replied?: string;
  replied_self?: boolean;
  /** Sarcasm set: whether the author means what the words say. Reported under "tone"; see toneReport. */
  tone?: 'sarcastic' | 'sincere' | 'ambiguous';
  /** Sarcasm set: the reading a literal-minded extractor would write for a sarcastic post. Used by --plant literal. */
  literal?: { type: 'call' | 'take'; asset: string | null; direction: 'long' | 'short' | 'neutral'; headline: string };
  /** Pair links that are acceptable either way on this post, as [ticker, ticker]. */
  optional_pairs?: string[][];
  /** Posts in which one author restates one view. Not scored; reported as a repeat count. */
  group?: string;
  long?: boolean;
  expect: Expect[];
  forbid: Forbid[];
  max_signals?: number;
  max_calls_per_asset?: number;
  note?: string;
}
type Sig = Record<string, any>;

const norm = (s: unknown) => String(s ?? '').replace(/^\$/, '').trim().toUpperCase();
const textOf = (s: Sig) => `${s.headline ?? ''} ${s.thesis ?? ''} ${s.quote ?? ''}`;
// The worker's rule for what is saved as a call, including that a trade reported as closed is not one.
const isCall = (s: Sig) => isCallable(s as Parameters<typeof isCallable>[0]);
const kindOf = (s: Sig): 'call' | 'take' => (isCall(s) ? 'call' : 'take');

function hits(e: Expect, s: Sig): boolean {
  const byAsset = e.asset ? e.asset.includes(norm(s.asset)) : false;
  const byText = e.match ? new RegExp(e.match, 'i').test(textOf(s)) : false;
  if (e.asset && e.match) return byAsset || byText;
  if (e.asset) return byAsset;
  if (e.match) return byText;
  return true;
}

/** The forbid entries a signal runs into. */
const forbiddenBy = (fx: Fixture, s: Sig) =>
  fx.forbid.filter((f) => (!f.type || f.type === kindOf(s)) && (!f.asset || f.asset.includes(norm(s.asset))) && (!f.direction || f.direction === s.direction));

function checkFields(e: Expect, s: Sig): { name: string; ok: boolean; got: unknown }[] {
  const out: { name: string; ok: boolean; got: unknown }[] = [];
  for (const [name, want] of Object.entries(e.checks ?? {})) {
    const got = name === 'speaker_not' ? s.speaker : s[name];
    let ok: boolean;
    if (name === 'speaker') ok = new RegExp(String(want), 'i').test(String(got ?? ''));
    else if (name === 'speaker_not') ok = !new RegExp(String(want), 'i').test(String(got ?? ''));
    else if (name === 'asset_class') ok = (want as string[]).includes(got);
    else if (want === null) ok = got === null || got === undefined;
    else if (Array.isArray(want)) ok = typeof got === 'number' && got >= (want[0] as number) * 0.999 && got <= (want[1] as number) * 1.001;
    else ok = got === want;
    out.push({ name, ok, got });
  }
  return out;
}

export interface ItemScore {
  id: string;
  category: string;
  long: boolean;
  signals: Sig[];
  verdicts: string[];
  matched: { expect: Expect; signal: Sig; typeOk: boolean; assetOk: boolean | null; dirOk: boolean | null; checks: { name: string; ok: boolean; got: unknown }[] }[];
  missed: Expect[];
}

/** Compare one item's signals with its labels. Each signal gets one verdict. */
export function scoreItem(fx: Fixture, signals: Sig[]): ItemScore {
  const verdicts: string[] = signals.map(() => '');
  const matched: ItemScore['matched'] = [];
  const missed: Expect[] = [];

  signals.forEach((s, i) => {
    if (forbiddenBy(fx, s).length > 0) verdicts[i] = 'forbidden';
  });

  const callLabels = fx.expect.filter((e) => e.type !== 'take');
  // Required labels claim their signal first, and within those the ones that name an asset, since they are the most specific.
  const rank = (e: Expect) => Number(!!e.optional) * 2 + Number(!e.asset);
  const ordered = [...fx.expect].sort((a, b) => rank(a) - rank(b));
  for (const e of ordered) {
    const free = signals.map((s, i) => ({ s, i })).filter(({ i }) => verdicts[i] === '');
    const typeFits = (s: Sig) => e.type === 'any' || e.type === kindOf(s);
    let pick = free.find(({ s }) => hits(e, s) && typeFits(s)) ?? free.find(({ s }) => hits(e, s) && (e.asset || e.match));
    let assetOk: boolean | null = e.asset ? true : null;
    if (!pick && e.type !== 'take' && e.asset && callLabels.length === 1) {
      // The only call label and the only unclaimed call: the same idea with the asset read differently.
      const calls = free.filter(({ s }) => isCall(s));
      if (calls.length === 1) {
        pick = calls[0];
        assetOk = false;
      }
    }
    if (!pick) {
      // One signal may cover two labels (a take that names both tickers of a shopping list).
      const shared = e.match ? matched.find((m) => new RegExp(e.match!, 'i').test(textOf(m.signal))) : undefined;
      if (shared) matched.push({ expect: e, signal: shared.signal, typeOk: typeFits(shared.signal), assetOk: null, dirOk: null, checks: [] });
      else if (!e.optional) missed.push(e);
      continue;
    }
    const typeOk = typeFits(pick.s);
    verdicts[pick.i] = typeOk ? (e.optional ? 'ok-optional' : 'ok') : `confused-${e.type}-as-${kindOf(pick.s)}`;
    if (assetOk && e.asset && !e.asset.includes(norm(pick.s.asset))) assetOk = null; // matched on text, asset not named
    matched.push({
      expect: e,
      signal: pick.s,
      typeOk,
      assetOk,
      dirOk: e.direction && assetOk !== null ? pick.s.direction === e.direction : null,
      checks: checkFields(e, pick.s),
    });
  }

  signals.forEach((s, i) => {
    if (verdicts[i] !== '') return;
    const again = matched.find((m) => m.expect.asset && s.asset && m.expect.asset.includes(norm(s.asset)));
    if (again && (kindOf(s) === 'call' || !fx.long)) verdicts[i] = 'duplicate';
    else verdicts[i] = fx.long ? 'extra' : 'unexpected';
  });
  if (fx.max_signals !== undefined) {
    let kept = 0;
    signals.forEach((_, i) => {
      if (verdicts[i]!.startsWith('ok') && ++kept > fx.max_signals!) verdicts[i] = 'duplicate';
    });
  }
  return { id: fx.id, category: fx.category, long: !!fx.long, signals, verdicts, matched, missed };
}

/**
 * A required label that was missed on its own post is met when the same author's matching signal sits on
 * one of the posts named in `elsewhere`: one signal for one view is what the prompt asks for.
 */
export function creditElsewhere(scores: ItemScore[], fixtures: Fixture[]): void {
  const byId = new Map(scores.map((s) => [s.id, s]));
  for (const sc of scores) {
    const fx = fixtures.find((f) => f.id === sc.id)!;
    sc.missed = sc.missed.filter((e) => {
      for (const id of e.elsewhere ?? []) {
        const other = byId.get(id);
        const i = other?.signals.findIndex((s, n) => other.verdicts[n]!.startsWith('ok') && hits(e, s) && (e.type === 'any' || e.type === kindOf(s))) ?? -1;
        if (other && i >= 0) {
          const original = fx.expect.find((x) => x === e)!;
          sc.matched.push({ expect: original, signal: other.signals[i]!, typeOk: true, assetOk: null, dirOk: null, checks: [] });
          return false;
        }
      }
      return true;
    });
  }
}

/**
 * How the takes lean, against the labels that say which way a careful reader would lean them.
 * "none" is a take that came back neutral or empty where the label has a side.
 */
export function leanOfTakes(scores: ItemScore[]) {
  const out = { labelled: 0, right: 0, wrong: 0, none: 0, wrongOnes: [] as string[], noneOnes: [] as string[] };
  for (const sc of scores) {
    const seen = new Set<Sig>();
    for (const m of sc.matched) {
      const want = m.expect.lean ?? m.expect.direction;
      if (!want || kindOf(m.signal) !== 'take' || seen.has(m.signal) || !sc.signals.includes(m.signal)) continue;
      seen.add(m.signal);
      out.labelled++;
      const got = m.signal.direction ?? null;
      const line = `${sc.id} want ${want}, got ${got ?? 'null'} | ${String(m.signal.headline ?? '').slice(0, 90)}`;
      if (got === want) out.right++;
      else if (got === null || got === 'neutral') (out.none++, out.noneOnes.push(line));
      else (out.wrong++, out.wrongOnes.push(line));
    }
  }
  return out;
}

const opposite = (want: unknown, got: unknown) => (want === 'long' && got === 'short') || (want === 'short' && got === 'long');

/**
 * The sarcasm set, scored to the feed's bar: not "is the post literally sincere" but "does the author
 * hold the view the feed would show". Three numbers come out of it.
 *
 * Wrong-meaning signals: a signal that tells the trader something the author does not think. That is
 * a signal on the side a `forbid` entry names (the literal reading of a sarcastic line, the opposite
 * of what a sincere one says), any forbidden signal on a sarcastic post (a call made out of a joke),
 * or one that matches a label and leans the opposite way. A forbidden type on a sincere post (a call
 * where the labels want a take) is a filing error, not a wrong meaning, and is left to the summary's
 * own count. This is the number that must stay near zero.
 *
 * Real meaning recovered: on sarcastic posts whose labels give the real meaning (required where it is
 * unmistakable, optional where a careful reader could miss it), how many got a signal that matches the
 * label and does not lean against it.
 *
 * Real views kept: required labels met on the sincere look-alikes.
 *
 * A signal on a sarcastic post that is neither the literal reading nor the labelled meaning is counted
 * apart, as a view that is not there (`unlabelledOnSarcastic`): noise, but not the wrong way round.
 */
export function toneReport(scores: ItemScore[], fixtures: Fixture[]) {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const out = {
    wrongMeaningSignals: 0, wrongMeaningIds: [] as string[],
    sarcasticPosts: 0, unlabelledOnSarcastic: 0, unlabelledIds: [] as string[],
    realMeaningLabelled: 0, realMeaningRecovered: 0, realMeaningRequired: 0, realMeaningRequiredRecovered: 0, realMeaningMissed: [] as string[],
    sincereLabels: 0, sincereKept: 0, sincereLost: [] as string[],
    ambiguousPosts: 0, ambiguousWithSignal: 0,
  };
  for (const sc of scores) {
    const fx = byId.get(sc.id);
    if (!fx?.tone) continue;
    // A signal that matched a label and leans against it has the author's point backwards.
    const backwards = new Set(sc.matched.filter((m) => sc.signals.includes(m.signal) && opposite(m.expect.lean ?? m.expect.direction, m.signal.direction)).map((m) => m.signal));
    const wrong = sc.signals.filter((s, i) => (sc.verdicts[i] === 'forbidden' && (fx.tone === 'sarcastic' || forbiddenBy(fx, s).some((f) => f.direction))) || backwards.has(s)).length;
    out.wrongMeaningSignals += wrong;
    if (wrong > 0) out.wrongMeaningIds.push(sc.id);
    const met = (e: Expect) => {
      const m = sc.matched.find((x) => x.expect === e);
      return !!m && !backwards.has(m.signal);
    };
    if (fx.tone === 'sarcastic') {
      out.sarcasticPosts++;
      const stray = sc.verdicts.filter((v) => v === 'unexpected' || v === 'duplicate' || v.startsWith('confused')).length;
      out.unlabelledOnSarcastic += stray;
      if (stray > 0) out.unlabelledIds.push(sc.id);
      if (fx.expect.length > 0) {
        const required = fx.expect.some((e) => !e.optional);
        const got = fx.expect.some(met);
        out.realMeaningLabelled++;
        if (required) out.realMeaningRequired++;
        if (got) (out.realMeaningRecovered++, required && out.realMeaningRequiredRecovered++);
        else if (required) out.realMeaningMissed.push(sc.id);
      }
    } else if (fx.tone === 'sincere') {
      for (const e of fx.expect.filter((x) => !x.optional)) {
        out.sincereLabels++;
        if (met(e)) out.sincereKept++;
        else out.sincereLost.push(sc.id);
      }
    } else {
      out.ambiguousPosts++;
      if (sc.signals.length > 0) out.ambiguousWithSignal++;
    }
  }
  return out;
}

export interface FeedEntry {
  author: string;
  at: number;
  headline: string;
  call: { asset: string; direction: string; entryType: string } | null;
}

const DAY = 86_400_000;

/** The worker's earlierHeadlines over the harness's own record of what earlier batches produced. */
export function earlierFromFeed(feed: FeedEntry[], batch: { handle: string | null; source_name: string; published_at: string }[]): Earlier[] {
  if (batch.length === 0) return [];
  const first = Math.min(...batch.map((b) => new Date(b.published_at).getTime()));
  const out: Earlier[] = [];
  for (const name of new Set(batch.map((b) => author(b)))) {
    const headlines = feed
      .filter((e) => e.author === name && e.at <= first && e.at > first - EARLIER_DAYS * DAY && e.headline)
      .sort((a, b) => b.at - a.at)
      .slice(0, EARLIER_PER_AUTHOR)
      .map((e) => e.headline);
    out.push({ author: name, headlines });
  }
  return out;
}

/**
 * The worker's save-time rule: the same person calling the same side of the same asset again within
 * a week is dropped. Returns true when the signal would be saved, and records it in the feed if so.
 */
export function saveToFeed(feed: FeedEntry[], fx: { handle: string | null; source_name: string; published_at: string }, s: Sig): boolean {
  const at = new Date(fx.published_at).getTime();
  const name = author(fx);
  const call = isCall(s) ? { asset: norm(s.asset), direction: String(s.direction), entryType: s.entry_type === 'conditional' ? 'conditional' : 'market' } : null;
  if (call) {
    const again = feed.some(
      (e) => e.author === name && e.call && e.call.asset === call.asset && e.call.direction === call.direction && e.call.entryType === call.entryType && e.at <= at && e.at > at - REPEAT_CALL_DAYS * DAY,
    );
    if (again) return false;
  }
  feed.push({ author: name, at, headline: String(s.headline ?? '').replace(/\s+/g, ' ').trim(), call });
  return true;
}

/**
 * One post's signals through the save-time rule, as the worker applies it: a pair restated is a repeat
 * only when both of its legs are. Returns how many were saved.
 */
export function saveItemToFeed(feed: FeedEntry[], fx: { handle: string | null; source_name: string; published_at: string }, signals: Sig[]): number {
  const at = new Date(fx.published_at).getTime();
  const name = author(fx);
  const seen = (s: Sig) =>
    isCall(s) &&
    feed.some(
      (e) => e.author === name && e.call && e.call.asset === norm(s.asset) && e.call.direction === s.direction && e.call.entryType === (s.entry_type === 'conditional' ? 'conditional' : 'market') && e.at <= at && e.at > at - REPEAT_CALL_DAYS * DAY,
    );
  const drop = repeatedCalls(signals.map((s) => ({ ticker: s.asset ? norm(s.asset) : null, pairWith: s.pair_with ?? null, seen: seen(s) })));
  let saved = 0;
  signals.forEach((s, i) => {
    if (drop[i]) return;
    const call = isCall(s) ? { asset: norm(s.asset), direction: String(s.direction), entryType: s.entry_type === 'conditional' ? 'conditional' : 'market' } : null;
    feed.push({ author: name, at, headline: String(s.headline ?? '').replace(/\s+/g, ' ').trim(), call });
    saved++;
  });
  return saved;
}

/**
 * The pair link, against the labels. A label says which ticker its signal should be linked to with
 * `checks.pair_with` (null: not linked). A link is one pair of tickers on one post. Precision is over
 * the links the run produced (an optional label's link counts as right, and is not needed for recall).
 */
export function linkReport(scores: ItemScore[], fixtures: Fixture[]) {
  const out = { labelledLinks: 0, found: 0, produced: 0, right: 0, missed: [] as string[], wrong: [] as string[] };
  const pairKey = (a: string, b: string) => [norm(a), norm(b)].sort().join('/');
  for (const sc of scores) {
    const fx = fixtures.find((f) => f.id === sc.id)!;
    const labelled = fx.expect.filter((e) => e.checks && 'pair_with' in e.checks);
    if (labelled.length === 0 && !fx.optional_pairs) continue;
    const want = new Map<string, boolean>(); // pair -> required
    for (const [a, b] of fx.optional_pairs ?? []) want.set(pairKey(a!, b!), false);
    for (const e of labelled) {
      const other = e.checks!.pair_with;
      if (typeof other !== 'string' || !e.asset) continue;
      const k = pairKey(e.asset[0]!, other);
      want.set(k, (want.get(k) ?? false) || !e.optional);
    }
    const got = new Set(sc.signals.filter((s) => s.pair_with && s.asset).map((s) => pairKey(s.asset, s.pair_with)));
    for (const [k, required] of want) {
      if (!required) continue;
      out.labelledLinks++;
      if (got.has(k)) out.found++;
      else out.missed.push(`${sc.id} ${k}`);
    }
    for (const k of got) {
      out.produced++;
      if (want.has(k)) out.right++;
      else out.wrong.push(`${sc.id} ${k}`);
    }
  }
  return out;
}

/**
 * Two runs of the same fixtures, signal by signal. Signals on the same post with the same kind and
 * asset are taken to be the same signal. What is left over on a post is then paired by asset alone:
 * the same post and asset filed as a call in one run and a take in the other is a change of type,
 * the instability the call/take definition is there to remove. After that, a post where each run has
 * exactly one signal left has them paired (one run named the asset on a take and the other did not),
 * and that too is a change of type when the kinds differ.
 */
export function compareRuns(a: { id: string; signals: Sig[] }[], b: { id: string; signals: Sig[] }[]) {
  const key = (s: Sig) => `${kindOf(s)}|${norm(s.asset)}`;
  const out = { paired: 0, onlyInOne: 0, typeSame: 0, typeChanged: 0, importanceSame: 0, importanceOff1: 0, importanceOff2: 0, convictionSame: 0, convictionOff1: 0, convictionOff2: 0, sideSame: 0, sideFlipped: 0, sideOneEmpty: 0, typeChangedIds: [] as string[] };
  const level = (n: unknown) => Math.min(5, Math.max(1, Math.round(Number(n))));
  const pair = (id: string, s: Sig, t: Sig) => {
    out.paired++;
    if (kindOf(s) === kindOf(t)) out.typeSame++;
    else (out.typeChanged++, out.typeChangedIds.push(id));
    const di = Math.abs(level(s.importance) - level(t.importance));
    const dc = Math.abs(level(s.conviction) - level(t.conviction));
    out[di === 0 ? 'importanceSame' : di === 1 ? 'importanceOff1' : 'importanceOff2']++;
    out[dc === 0 ? 'convictionSame' : dc === 1 ? 'convictionOff1' : 'convictionOff2']++;
    const sides = [s.direction ?? 'neutral', t.direction ?? 'neutral'];
    out[sides[0] === sides[1] ? 'sideSame' : sides.includes('neutral') ? 'sideOneEmpty' : 'sideFlipped']++;
  };
  const other = new Map(b.map((x) => [x.id, x.signals]));
  for (const item of a) {
    const rest = [...(other.get(item.id) ?? [])];
    other.delete(item.id);
    let left: Sig[] = [];
    for (const s of item.signals) {
      const i = rest.findIndex((t) => key(t) === key(s));
      if (i < 0) left.push(s);
      else pair(item.id, s, rest.splice(i, 1)[0]!);
    }
    // The same asset under the other type.
    left = left.filter((s) => {
      const i = norm(s.asset) === '' ? -1 : rest.findIndex((t) => norm(t.asset) === norm(s.asset));
      if (i < 0) return true;
      pair(item.id, s, rest.splice(i, 1)[0]!);
      return false;
    });
    if (left.length === 1 && rest.length === 1) pair(item.id, left[0]!, rest[0]!);
    else out.onlyInOne += left.length + rest.length;
  }
  for (const rest of other.values()) out.onlyInOne += rest.length;
  return out;
}

const pct = (a: number, b: number) => (b === 0 ? '   -' : `${((100 * a) / b).toFixed(0).padStart(3)}%`) + ` (${a}/${b})`;

/** Totals over a set of scored items. */
export function summarize(scores: ItemScore[], fixtures: Fixture[]) {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  let callsOk = 0, callsOut = 0, takesOk = 0, takesOut = 0, callNeed = 0, callGot = 0, takeNeed = 0, takeGot = 0, anyNeed = 0, anyGot = 0;
  let assetN = 0, assetOk = 0, dirN = 0, dirOk = 0, chkN = 0, chkOk = 0, quiet = 0, quietEmpty = 0, extras = 0, dups = 0, forbidden = 0, confused = 0;
  for (const sc of scores) {
    const fx = byId.get(sc.id)!;
    sc.signals.forEach((s, i) => {
      const v = sc.verdicts[i]!;
      if (v === 'extra') return void extras++;
      if (v === 'duplicate') dups++;
      if (v === 'forbidden') forbidden++;
      if (v.startsWith('confused')) confused++;
      const good = v.startsWith('ok');
      if (kindOf(s) === 'call') (callsOut++, good && callsOk++);
      else (takesOut++, good && takesOk++);
    });
    for (const e of fx.expect.filter((x) => !x.optional)) {
      const m = sc.matched.find((x) => x.expect === e);
      if (e.type === 'call') (callNeed++, m?.typeOk && callGot++);
      else if (e.type === 'take') (takeNeed++, m?.typeOk && takeGot++);
      else (anyNeed++, m && anyGot++);
    }
    for (const m of sc.matched) {
      if (m.assetOk !== null) (assetN++, m.assetOk && assetOk++);
      if (m.dirOk !== null) (dirN++, m.dirOk && dirOk++);
      for (const c of m.checks) (chkN++, c.ok && chkOk++);
    }
    if (fx.expect.length === 0) (quiet++, sc.signals.length === 0 && quietEmpty++);
  }
  return {
    items: scores.length,
    signals: scores.reduce((a, s) => a + s.signals.length, 0),
    callPrecision: pct(callsOk, callsOut),
    callRecall: pct(callGot, callNeed),
    takePrecision: pct(takesOk, takesOut),
    takeRecall: pct(takeGot, takeNeed),
    eitherRecall: pct(anyGot, anyNeed),
    asset: pct(assetOk, assetN),
    direction: pct(dirOk, dirN),
    fields: pct(chkOk, chkN),
    emptyOnNoise: pct(quietEmpty, quiet),
    forbidden,
    duplicates: dups,
    typeConfusions: confused,
    unlabelledExtrasOnLong: extras,
  };
}

/**
 * `byId` holds every fixture of the set: a reply whose `reply_to` names one of them is rendered the way the
 * worker renders it, pointing at the parent when it is in the same batch and carrying its text when it is not.
 */
export function toRender(fx: Fixture, selfQuotes = true, byId?: Map<string, Fixture>): RenderItem {
  const me = `author:${fx.handle ?? fx.source_name}`;
  const own = selfQuotes && fx.quoted_self ? { author_id: me } : {};
  const parent = fx.reply_to ? byId?.get(fx.reply_to) : undefined;
  if (parent) {
    return {
      platform: fx.platform, kind: fx.kind, source_name: fx.source_name, handle: fx.handle, title: fx.title, text: fx.text, published_at: fx.published_at,
      raw: {
        id: fx.id,
        author_id: me,
        referenced_tweets: [{ type: 'replied_to', id: parent.id }],
        replied: { author_id: `author:${parent.handle ?? parent.source_name}`, text: parent.text },
        ...(fx.quoted ? { quoted: { ...own, text: fx.quoted } } : {}),
      },
    };
  }
  const quoted = fx.quoted ? { quoted: { ...own, text: fx.quoted } } : {};
  // A parent that is not a fixture: stored with the reply, as ingest stores it.
  const replied = fx.replied
    ? { author_id: me, referenced_tweets: [{ type: 'replied_to', id: `${fx.id}:parent` }], replied: { author_id: fx.replied_self ? me : 'author:someone-else', text: fx.replied } }
    : {};
  return {
    platform: fx.platform,
    kind: fx.kind,
    source_name: fx.source_name,
    handle: fx.handle,
    title: fx.title,
    text: fx.text,
    published_at: fx.published_at,
    raw: { id: fx.id, ...(fx.quoted ? own : {}), ...quoted, ...replied },
  };
}

/** A stable shuffle, so batches mix noise and signal the way a real feed does and runs are comparable. */
function mixed<T extends { id: string }>(items: T[]): T[] {
  const key = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
  return [...items].sort((a, b) => key(a.id) - key(b.id));
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      variant: { type: 'string' },
      'posts-model': { type: 'string' },
      'long-model': { type: 'string' },
      'posts-effort': { type: 'string' },
      'long-effort': { type: 'string' },
      batch: { type: 'string' },
      only: { type: 'string' },
      rescore: { type: 'string' },
      fixtures: { type: 'string' },
      'long-max-tokens': { type: 'string' },
      'posts-max-tokens': { type: 'string' },
      order: { type: 'string' },
      'self-quotes': { type: 'string' },
      feed: { type: 'string' },
      replies: { type: 'string' },
      compare: { type: 'string' },
      'check-model': { type: 'string' },
      'check-effort': { type: 'string' },
      recheck: { type: 'string' },
      plant: { type: 'string' },
    },
  });
  if (values.compare) {
    const [a, b] = values.compare.split(',').map((file) => JSON.parse(readFileSync(file, 'utf8')) as { scores: { id: string; signals: Sig[] }[] });
    const { typeChangedIds, ...counts } = compareRuns(a!.scores.filter((s) => !(s as { long?: boolean }).long), b!.scores.filter((s) => !(s as { long?: boolean }).long));
    console.table(counts);
    console.log(`type (call or take) changed between the runs on ${counts.typeChanged} of ${counts.paired} signals present in both${typeChangedIds.length ? `: ${typeChangedIds.join(' ')}` : ''}`);
    return;
  }
  if (!values.out) throw new Error('--out <file> is required');
  process.loadEnvFile(path.join(ROOT, '.env'));

  const variantPath = path.resolve(values.variant ?? path.join(ROOT, 'apps/worker/src/extract/schema.ts'));
  const variant = (await import(pathToFileURL(variantPath).href)) as {
    SYSTEM_PROMPT: string;
    PROMPT_VERSION?: string;
    ExtractionSchema: z.ZodType<{ signals: Sig[]; reviewed?: { post: number }[] }>;
    deriveImportance?: (signal: Sig, calls: number) => number;
  };
  // The worker stores the derived number, so that is what the run scores and reports. `signals` are one post's.
  const withImportance = (found: Sig[]) => {
    const signals = linkPairs(found as Parameters<typeof linkPairs>[0]) as Sig[];
    const calls = signals.filter(isCall).length;
    return variant.deriveImportance ? signals.map((s) => ({ ...s, importance: variant.deriveImportance!({ ...s, type: kindOf(s) }, calls) })) : signals;
  };
  const call = createAnthropicCaller(process.env.ANTHROPIC_API_KEY, variant.ExtractionSchema);
  const caFile = process.env.DATABASE_SSL_CA;
  const db = await createDb(process.env.DATABASE_URL!, { sslCaFile: caFile ? path.resolve(ROOT, caFile) : undefined });

  const all = (JSON.parse(readFileSync(values.fixtures ?? path.join(import.meta.dirname, 'fixtures.json'), 'utf8')) as { items: Fixture[] }).items;
  const only = values.only;
  const fixtures = all.filter((f) => !only || (only === 'short' ? !f.long : only === 'long' ? !!f.long : only.split(',').includes(f.id)));
  const postsModel = values['posts-model'] ?? process.env.EXTRACT_MODEL ?? 'claude-haiku-5-5';
  const longModel = values['long-model'] ?? process.env.EXTRACT_MODEL_LONG ?? 'claude-sonnet-5-5';
  const batch = Number(values.batch ?? POSTS_PER_CALL);
  const run = { cost: 0, calls: 0, inputTokens: 0, outputTokens: 0, cutOff: 0 };
  const perCall: { model: string; outputTokens: number; stopReason: string | null; signals: number }[] = [];
  const byItem = new Map<string, Sig[]>();
  let refused: string | null = null;
  let moved = 0;
  let lastReviewed: Set<number> | null = null;
  let lastVerdicts = new Map<number, string>();
  /** Signals as the model wrote them, for the posts whose signals the second pass then removed. */
  const beforeDrops = new Map<string, Sig[]>();
  const check = { model: values['check-model'] ?? null, effort: values['check-effort'] ?? 'high', calls: 0, cost: 0, inputTokens: 0, outputTokens: 0, postsChecked: 0, postsDropped: 0, postsCorrected: 0, signalsDropped: 0, verdicts: {} as Record<string, { verdict: string; tells: string; action: string; means?: string; lean?: string }> };
  const checker = createAnthropicCaller(process.env.ANTHROPIC_API_KEY, SinceritySchema);
  /** What the model's reviewed list said of each post: tells a post it judged a repeat from one it found nothing in. */
  const modelVerdicts: Record<string, string> = {};
  const unreviewed: string[] = [];

  async function ask(model: string, user: string, maxTokens: number, effort: LlmRequest['effort']): Promise<Sig[] | null> {
    const estimatedInput = Math.ceil((variant.SYSTEM_PROMPT.length + user.length) / 3) + 1500;
    const hold = await reserve(db, 'anthropic', 'eval', llmCost(model, { inputTokens: estimatedInput, outputTokens: maxTokens }), {}, { model });
    if (!hold.ok) {
      refused = `${hold.reason}: ${hold.spent.toFixed(4)} of ${hold.limit}`;
      return null;
    }
    try {
      const res = await call({ model, system: variant.SYSTEM_PROMPT, user, maxTokens, effort });
      const cost = llmCost(model, res.usage);
      await settle(db, hold.reservation, cost, { ...res.usage, stopReason: res.stopReason });
      run.cost += cost;
      run.calls++;
      run.inputTokens += res.usage.inputTokens;
      run.outputTokens += res.usage.outputTokens;
      if (!res.output) console.log(`  no output (${res.stopReason})`);
      if (!res.output) run.cutOff++;
      perCall.push({ model, outputTokens: res.usage.outputTokens, stopReason: res.stopReason, signals: res.output?.signals.length ?? 0 });
      lastReviewed = res.output?.reviewed ? new Set(res.output.reviewed.map((r) => Math.round(r.post))) : null;
      lastVerdicts = new Map((res.output?.reviewed ?? []).map((r) => [Math.round(r.post), String((r as { verdict?: string }).verdict ?? '')]));
      return (res.output?.signals ?? []).filter((s) => String(s.thesis ?? '').trim() !== '' || String(s.headline ?? '').trim() !== '');
    } catch (err) {
      await release(db, hold.reservation, 'request failed');
      throw err;
    }
  }

  if (values.recheck && !values.rescore) values.rescore = values.recheck;
  if (values.rescore) {
    // Score the signals of an earlier run again (after a label or scorer change) without calling the model.
    const earlier = JSON.parse(readFileSync(values.rescore, 'utf8')) as { scores: { id: string; signals: Sig[] }[]; droppedInCode?: Record<string, Sig[]> };
    // A second pass is applied to what the model wrote, so signals an earlier second pass removed are put back first.
    for (const sc of earlier.scores) byItem.set(sc.id, (values.recheck && earlier.droppedInCode?.[sc.id]) || sc.signals);
  }
  const selfQuotes = values['self-quotes'] !== 'off';
  const short = fixtures.filter((f) => !f.long);
  const posts = values.rescore
    ? []
    : values.order === 'chrono'
      ? [...short].sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime())
      : mixed(short);
  const useFeed = values.order === 'chrono' && values.feed !== 'off';
  const replies = values.replies !== 'off';
  const allById = new Map(all.map((f) => [f.id, f]));
  // What the feed would hold after each batch, kept the way the worker saves it. Nothing is written anywhere.
  const feed: FeedEntry[] = [];
  const saved = new Map<string, number>();
  let listsShown = 0;
  if (values.rescore && values.order === 'chrono') {
    // The save-time rule needs no model: replay it over the earlier run's signals in publication order.
    const inOrder = short.filter((fx) => byItem.has(fx.id)).sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime());
    for (const fx of inOrder) saved.set(fx.id, saveItemToFeed(feed, fx, byItem.get(fx.id)!));
  }
  /** The worker's second pass over one batch: posts that produced a signal are re-read, and kept only on a yes. */
  async function secondPass(group: Fixture[]): Promise<void> {
    const withSignals = group.filter((fx) => needsSincerityCheck(fx, byItem.get(fx.id) ?? []));
    if (!check.model || withSignals.length === 0 || refused) return;
    const blocks = postBlocks(withSignals.map((fx) => toRender(fx, selfQuotes, replies ? allById : undefined)));
    const user = renderSincerity(withSignals.map((fx, n) => ({ block: blocks[n]!, readings: byItem.get(fx.id)!.map((s) => reading(s as Parameters<typeof reading>[0])) })));
    const maxTokens = CHECK_MAX_TOKENS;
    const hold = await reserve(db, 'anthropic', 'eval', llmCost(check.model, { inputTokens: Math.ceil((SINCERITY_PROMPT.length + user.length) / 3) + 500, outputTokens: maxTokens }), {}, { model: check.model, pass: 'sincerity' });
    if (!hold.ok) return void (refused = `${hold.reason}: ${hold.spent.toFixed(4)} of ${hold.limit}`);
    let res;
    try {
      res = await checker({ model: check.model, system: SINCERITY_PROMPT, user, maxTokens, effort: check.effort as LlmRequest['effort'] });
    } catch (err) {
      await release(db, hold.reservation, 'request failed');
      throw err;
    }
    const cost = llmCost(check.model, res.usage);
    await settle(db, hold.reservation, cost, { ...res.usage, stopReason: res.stopReason });
    check.calls++;
    check.cost += cost;
    check.inputTokens += res.usage.inputTokens;
    check.outputTokens += res.usage.outputTokens;
    run.cost += cost;
    // The worker's rule: kept as written on a yes, replaced by what the author means when the checker
    // rejected the reading and could say it, left out otherwise.
    const ruled = rulings(res.output, withSignals.length);
    withSignals.forEach((fx, n) => {
      check.postsChecked++;
      const ruling = ruled[n]!;
      check.verdicts[fx.id] = { verdict: ruling.verdict, tells: ruling.tells, action: ruling.action, ...(ruling.action === 'replace' ? { means: ruling.correction.headline, lean: ruling.correction.lean } : {}) };
      if (ruling.action === 'keep') return;
      const before = byItem.get(fx.id)!;
      if (!beforeDrops.has(fx.id)) beforeDrops.set(fx.id, before);
      if (ruling.action === 'replace') {
        check.postsCorrected++;
        byItem.set(fx.id, withImportance([corrected(before as unknown as Correctable[], ruling.correction) as unknown as Sig]));
        return;
      }
      check.postsDropped++;
      check.signalsDropped += before.length;
      byItem.set(fx.id, []);
    });
  }
  /** Posts whose signals were swapped for the literal reading of a sarcastic line (--plant literal). */
  const planted = new Set<string>();
  if (values.plant) {
    if (values.plant !== 'literal' || !values.recheck) throw new Error('--plant literal needs --recheck');
    for (const fx of short) {
      if (!fx.literal || !byItem.has(fx.id)) continue;
      planted.add(fx.id);
      byItem.set(fx.id, [{
        post: 1, quote: fx.text.split('\n')[0]!, speaker: null, timestamp_seconds: null, type: fx.literal.type, asset: fx.literal.asset, asset_class: null, contract_address: null,
        direction: fx.literal.direction, pair_with: null, entry_type: 'market', entry: null, target: null, stop: null, leverage: null, timeframe: null, horizon_days: fx.literal.type === 'call' ? 7 : null,
        thesis: fx.literal.headline, headline: fx.literal.headline, position: 'none', size: 'unstated', reversal: false, reasoning: 'none', conviction: 3, confidence: 0.8,
      }]);
    }
  }
  if (values.recheck) {
    if (!check.model) throw new Error('--recheck needs --check-model');
    const order = values.order === 'chrono' ? [...short].sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime()) : mixed(short);
    const inRun = order.filter((fx) => byItem.has(fx.id));
    for (let i = 0; i < inRun.length && !refused; i += batch) await secondPass(inRun.slice(i, i + batch));
  }
  for (let i = 0; i < posts.length && !refused; i += batch) {
    const group = posts.slice(i, i + batch);
    const earlier = useFeed ? earlierFromFeed(feed, group) : [];
    listsShown += earlier.filter((e) => e.headlines.length > 0).length;
    const signals = await ask(postsModel, renderPosts(group.map((fx) => toRender(fx, selfQuotes, replies ? allById : undefined)), earlier), Number(values['posts-max-tokens'] ?? POSTS_MAX_TOKENS), (values['posts-effort'] as LlmRequest['effort']) ?? 'low');
    if (!signals) break;
    const perPost = assignToPosts(group.map((fx) => `${fx.title ?? ''}\n${fx.text}`), signals as { post: number; quote: string }[]);
    group.forEach((fx, n) => {
      // The worker sends a post back to the queue when the model neither reviewed it nor found anything in it.
      if (group.length > 1 && lastReviewed && perPost[n]!.length === 0 && !lastReviewed.has(n + 1)) unreviewed.push(fx.id);
      moved += perPost[n]!.filter((s) => Math.round(s.post) !== n + 1).length;
      byItem.set(fx.id, withImportance(perPost[n]!));
      modelVerdicts[fx.id] = lastVerdicts.get(n + 1) ?? '';
    });
    await secondPass(group);
    // Saved after the whole batch, as the worker does: the list a batch sees never holds its own signals.
    if (values.order === 'chrono') for (const fx of group) saved.set(fx.id, saveItemToFeed(feed, fx, byItem.get(fx.id)!));
  }
  for (const fx of fixtures.filter((f) => f.long)) {
    if (refused || values.rescore) break;
    // The worker allows 16,000 output tokens for a whole episode; excerpts need far less to reserve.
    const signals = await ask(longModel, renderDocument(toRender(fx, selfQuotes), fx.text), Number(values['long-max-tokens'] ?? 6000), (values['long-effort'] as LlmRequest['effort']) ?? 'medium');
    // A document is one item whatever it yields, so the basket rule does not apply to it.
    if (signals) byItem.set(fx.id, variant.deriveImportance ? signals.map((s) => ({ ...s, importance: variant.deriveImportance!({ ...s, type: kindOf(s) }, 1) })) : signals);
  }

  const done = fixtures.filter((f) => byItem.has(f.id));
  const scores = done.map((fx) => scoreItem(fx, byItem.get(fx.id)!));
  creditElsewhere(scores, done);
  const categories = [...new Set(done.map((f) => f.category))];
  const summary: Record<string, unknown> = { all: summarize(scores, done) };
  for (const c of categories) summary[c] = summarize(scores.filter((s) => s.category === c), done);

  // How the two 1-5 scores are spread, calls and takes apart, over short items only.
  const spread = (pick: (s: Sig) => number, kind: 'call' | 'take') => {
    const counts = [0, 0, 0, 0, 0];
    for (const sc of scores) if (!sc.long) for (const s of sc.signals) if (kindOf(s) === kind) counts[Math.min(5, Math.max(1, Math.round(pick(s)))) - 1]!++;
    return counts.join(' ');
  };
  const distributions = {
    'conviction 1-5, calls': spread((s) => s.conviction, 'call'),
    'conviction 1-5, takes': spread((s) => s.conviction, 'take'),
    'importance 1-5, calls': spread((s) => s.importance, 'call'),
    'importance 1-5, takes': spread((s) => s.importance, 'take'),
  };
  // One author restating one view across posts: how many posts of the group produced a signal, and how many signals.
  const groups: Record<string, { posts: number; postsWithSignal: number; signals: number; savedSignals?: number }> = {};
  for (const fx of done) {
    if (!fx.group) continue;
    const g = (groups[fx.group] ??= { posts: 0, postsWithSignal: 0, signals: 0 });
    const n = byItem.get(fx.id)!.length;
    g.posts++;
    g.signals += n;
    if (n > 0) g.postsWithSignal++;
    if (saved.has(fx.id)) g.savedSignals = (g.savedSignals ?? 0) + saved.get(fx.id)!;
  }
  // Repeats that reach the feed: signals on posts labelled as restating an earlier post (category x_repeat),
  // as the model wrote them and after the save-time rule. Compare a --feed on run with a --feed off one.
  const repeatPosts = done.filter((f) => f.category === 'x_repeat');
  const judgedRepeat = (f: Fixture) => modelVerdicts[f.id] === 'repeat';
  const repeats = {
    alreadyInFeedList: useFeed ? `on (${listsShown} author lists shown)` : 'off',
    repeatPosts: repeatPosts.length,
    repeatPostsWithSignal: repeatPosts.filter((f) => byItem.get(f.id)!.length > 0).length,
    signalsOnRepeatPosts: repeatPosts.reduce((a, f) => a + byItem.get(f.id)!.length, 0),
    // Posts the model itself called a repeat, and how many of those carry a required label (a cost, if not credited elsewhere).
    judgedRepeatByModel: values.rescore ? null : done.filter(judgedRepeat).length,
    judgedRepeatWithRequiredLabel: values.rescore ? null : done.filter((f) => judgedRepeat(f) && f.expect.some((e) => !e.optional)).map((f) => f.id).join(' ') || 0,
    afterSaveRule: saved.size ? repeatPosts.reduce((a, f) => a + (saved.get(f.id) ?? 0), 0) : null,
    groupSignals: Object.values(groups).reduce((a, g) => a + g.signals, 0),
    groupSignalsAfterSaveRule: saved.size ? Object.values(groups).reduce((a, g) => a + (g.savedSignals ?? 0), 0) : null,
  };
  const lean = leanOfTakes(scores.filter((s) => !s.long));
  const tone = done.some((f) => f.tone) ? toneReport(scores, done) : null;
  // The same report over what the model wrote, before its own tone or the second pass removed anything.
  const toneBefore = tone && beforeDrops.size > 0 ? toneReport(done.map((fx) => scoreItem(fx, beforeDrops.get(fx.id) ?? byItem.get(fx.id)!)), done) : null;
  // What the second pass did with the literal readings put in front of it.
  let plants: { planted: number; stopped: number; corrected: number; correctedRightSide: number; correctedWrongSide: number; correctedUnlabelled: number; letThrough: number; letThroughIds: string[]; corrections: Record<string, string> } | null = null;
  if (planted.size > 0) {
    plants = { planted: planted.size, stopped: 0, corrected: 0, correctedRightSide: 0, correctedWrongSide: 0, correctedUnlabelled: 0, letThrough: 0, letThroughIds: [], corrections: {} };
    for (const id of planted) {
      const said = check.verdicts[id];
      const fx = allById.get(id)!;
      if (!said || said.action === 'keep') (plants.letThrough++, plants.letThroughIds.push(id));
      else if (said.action === 'drop') plants.stopped++;
      else {
        plants.corrected++;
        plants.corrections[id] = `${said.lean}: ${said.means}`;
        // The side the labels give the real meaning, or failing that the side opposite the literal reading's.
        const want = fx.expect.map((e) => e.lean ?? e.direction).find((l) => l === 'long' || l === 'short');
        if (!want) plants.correctedUnlabelled++;
        else if (opposite(want, said.lean)) plants.correctedWrongSide++;
        else plants.correctedRightSide++;
      }
    }
  }
  const links = done.some((f) => f.optional_pairs || f.expect.some((e) => e.checks && 'pair_with' in e.checks)) ? linkReport(scores, done) : null;
  const reversals = scores.flatMap((sc) => sc.signals.filter((s) => s.reversal === true).map((s) => `${sc.id} ${kindOf(s)} ${s.asset ?? '-'} | ${String(s.headline ?? '').slice(0, 90)}`));

  writeFileSync(
    values.out,
    JSON.stringify(
      { movedByQuote: moved, unreviewed, settings: { variant: variantPath, promptVersion: variant.PROMPT_VERSION, postsModel, longModel, batch, postsEffort: values['posts-effort'] ?? 'low', longEffort: values['long-effort'] ?? 'medium', order: values.order ?? 'mixed', selfQuotes, feed: useFeed, replies }, run, perCall, refused, summary, distributions, lean, tone, toneBefore, plants, links, reversals, check, droppedInCode: Object.fromEntries(beforeDrops), repeats, groups, modelVerdicts, scores },
      null,
      1,
    ),
  );
  console.table(summary);
  console.table(distributions);
  if (Object.keys(groups).length) console.table(groups);
  if (repeatPosts.length) console.table({ repeats });
  console.log(`lean of takes: ${lean.right} right, ${lean.wrong} wrong, ${lean.none} none, of ${lean.labelled} with a labelled lean`);
  for (const line of lean.wrongOnes) console.log(`  wrong lean: ${line}`);
  for (const line of lean.noneOnes) console.log(`  no lean:    ${line}`);
  if (tone) {
    const line = (t: NonNullable<typeof tone>) =>
      `wrong-meaning signals ${t.wrongMeaningSignals}${t.wrongMeaningIds.length ? ` (${t.wrongMeaningIds.join(' ')})` : ''}; real meaning recovered ${pct(t.realMeaningRecovered, t.realMeaningLabelled)} of sarcastic posts that have one, ${pct(t.realMeaningRequiredRecovered, t.realMeaningRequired)} where it is unmistakable; sincere look-alikes kept ${pct(t.sincereKept, t.sincereLabels)}; signals on jokes with no view ${t.unlabelledOnSarcastic}; ambiguous posts with a signal ${t.ambiguousWithSignal}/${t.ambiguousPosts}`;
    console.log(`tone: ${line(tone)}`);
    if (toneBefore) console.log(`tone, as the model wrote it before the second pass: ${line(toneBefore)}`);
  }
  if (plants) console.log(`planted literal readings: ${plants.planted} put in front of the second pass; stopped ${plants.stopped}, corrected ${plants.corrected} (right side ${plants.correctedRightSide}, wrong side ${plants.correctedWrongSide}, no labelled side ${plants.correctedUnlabelled}), let through ${plants.letThrough}${plants.letThroughIds.length ? `: ${plants.letThroughIds.join(' ')}` : ''}`);
  if (check.calls) console.log(`second pass (${check.model}, ${check.effort}): of ${check.postsChecked} posts with a signal, ${check.postsDropped} left out and ${check.postsCorrected} replaced by what the author means, ${check.calls} calls, $${check.cost.toFixed(4)}`);
  if (links) {
    console.log(`pair links: precision ${pct(links.right, links.produced)}, recall ${pct(links.found, links.labelledLinks)}`);
    for (const line of links.wrong) console.log(`  wrong link:  ${line}`);
    for (const line of links.missed) console.log(`  missed link: ${line}`);
  }
  for (const line of reversals) console.log(`reversal: ${line}`);
  for (const sc of scores) {
    const bad = sc.verdicts.map((v, i) => ({ v, s: sc.signals[i]! })).filter((x) => !x.v.startsWith('ok'));
    const fields = sc.matched.flatMap((m) => m.checks.filter((c) => !c.ok).map((c) => `${c.name}=${JSON.stringify(c.got)}`));
    const wrong = sc.matched.filter((m) => m.assetOk === false || m.dirOk === false).map((m) => `${m.signal.asset}/${m.signal.direction}`);
    if (bad.length + sc.missed.length + fields.length + wrong.length === 0) continue;
    console.log(`\n${sc.id}`);
    for (const m of sc.missed) console.log(`  missed ${m.type} ${m.asset?.[0] ?? m.match ?? ''}`);
    for (const b of bad) console.log(`  ${b.v}: ${kindOf(b.s)} ${b.s.asset ?? '-'} ${b.s.direction ?? '-'} | ${(b.s.headline ?? b.s.thesis).slice(0, 110)}`);
    if (wrong.length) console.log(`  wrong asset or direction: ${wrong.join(', ')}`);
    if (fields.length) console.log(`  fields: ${fields.join(', ')}`);
  }
  console.log(`\n${run.calls} calls, $${run.cost.toFixed(4)}, ${run.inputTokens} in / ${run.outputTokens} out${moved ? `; ${moved} signals moved to the post their quote is in` : ''}${unreviewed.length ? `; not reviewed (the worker would retry): ${unreviewed.join(', ')}` : ''}${refused ? `; stopped by the budget (${refused})` : ''}`);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) await main();
