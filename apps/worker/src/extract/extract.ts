import { llmCost, release, reserve, settle, type BudgetDenied, type LlmUsage, type Queryable } from '@app/core';
import type { Ctx } from '../types';
import { createAnthropicCaller, type LlmRequest } from './llm';
import { deriveImportance, PROMPT_VERSION, SYSTEM_PROMPT, type ExtractedSignal } from './schema';
import { corrected, reading, renderSincerity, rulings, SINCERITY_PROMPT, SINCERITY_VERSION, SinceritySchema, type Ruling, type SincerityOutput } from './sincerity';
import { castOf, cleanDescription, renderCast, resolveSpeaker, squash, type CastMember } from './speakers';

export const POSTS_PER_CALL = 12;
/**
 * Output cap for one batch of posts. A reply that hits the cap is discarded whole and every post in
 * the batch is retried, and on a busy day 12 posts need 6,000 to 9,500 tokens (reasoning included),
 * so 8,000 was cutting off roughly one batch in nine. Only the tokens used are billed.
 */
export const POSTS_MAX_TOKENS = 16000;
/**
 * The second pass (sincerity.ts) answers in a few dozen tokens per post, a few more when it states
 * what the author means in place of a rejected reading, and thinks before it does: measured at 600 to
 * 1,500 output tokens per call at high effort. The cap leaves room for a full batch.
 */
export const CHECK_MAX_TOKENS = 8000;
const CHECK_EFFORT = 'high' as const;
const LONG_TEXT_CHARS = 6000;
const MAX_ATTEMPTS = 3;
/** A call with no timeframe of the author's is judged over a week, the same window for everyone. */
export const DEFAULT_HORIZON_DAYS = 7;

/** What the prompt needs to know about an item. The eval harness renders fixtures through this too. */
export interface RenderItem {
  platform: string;
  kind: string;
  source_name: string;
  handle: string | null;
  title: string | null;
  text: string;
  published_at: Date | string;
  /** A show's cast (sources.meta.cast): who hosts it and how their names are spelled. */
  cast?: unknown;
  raw: {
    /** A video's or episode's description, as the show wrote it. */
    description?: string;
    id?: string;
    author_id?: string;
    referenced_tweets?: { type: string; id: string }[];
    quoted?: Referenced;
    /** The post a reply answers, when ingest got it with the reply. */
    replied?: Referenced;
    /** Pictures attached to the post itself: photos, or the still of a video or GIF. */
    media?: { type?: string; url?: string; alt?: string | null }[];
    /** Streams: when it went live, set once its transcript is in. */
    startedAt?: string;
    /** A recap cut from a live stream that could not be read: when that live ran, and the recap's length. */
    recap?: boolean;
    liveStartedAt?: string;
    liveEndedAt?: string;
    recapSeconds?: number;
  } | null;
}

/** The longest a stream's quote can sit from its start: beyond this the offset is not trusted. */
const MAX_STREAM_OFFSET_SECONDS = 24 * 3600;

/**
 * When a signal was said, and whether that time is an estimate.
 *
 * - On a live stream: the stream's start plus the quote's offset in it, so a call made three hours
 *   in is priced three hours in.
 * - In a recap of a live that could not be read: the recap follows the stream in order, so a quote
 *   two-fifths of the way through the recap is placed two-fifths of the way through the live. That
 *   is an estimate, and is marked as one; a quote with no offset is placed mid-stream.
 * - Anything else counts from when it was published: a recorded video's offset says nothing about
 *   when the words reached the public.
 */
export function callTimeOf(
  item: Pick<RenderItem, 'published_at' | 'raw'>,
  timestampSeconds: number | null | undefined,
): { at: string; estimated: boolean } {
  const raw = item.raw ?? {};
  const offset = typeof timestampSeconds === 'number' && Number.isFinite(timestampSeconds) ? timestampSeconds : null;
  const started = raw.startedAt ? Date.parse(raw.startedAt) : Number.NaN;
  if (Number.isFinite(started) && offset !== null) {
    const seconds = Math.min(Math.max(offset, 0), MAX_STREAM_OFFSET_SECONDS);
    return { at: new Date(started + seconds * 1000).toISOString(), estimated: false };
  }
  const liveStart = raw.liveStartedAt ? Date.parse(raw.liveStartedAt) : Number.NaN;
  const liveEnd = raw.liveEndedAt ? Date.parse(raw.liveEndedAt) : Number.NaN;
  if (Number.isFinite(liveStart) && Number.isFinite(liveEnd) && liveEnd > liveStart) {
    const length = Number(raw.recapSeconds);
    const share = offset !== null && length > 0 ? Math.min(Math.max(offset / length, 0), 1) : 0.5;
    return { at: new Date(liveStart + share * (liveEnd - liveStart)).toISOString(), estimated: true };
  }
  return { at: new Date(item.published_at).toISOString(), estimated: false };
}

interface Referenced {
  author_id?: string;
  text?: string;
  note_tweet?: { text?: string };
}

interface PendingItem extends RenderItem {
  id: string;
  source_id: string;
  published_at: Date;
  extraction_attempts: number;
}

export interface ExtractStats {
  items: number;
  signals: number;
  calls: number;
  failed: number;
  cost: number;
  blocked?: BudgetDenied;
  /** Why reading stopped when the model could not be called at all (a bad API key, say). */
  stoppedBy?: string;
}

function models(ctx: Ctx) {
  return {
    posts: ctx.env.EXTRACT_MODEL ?? 'claude-haiku-5-5',
    long: ctx.env.EXTRACT_MODEL_LONG ?? 'claude-sonnet-5-5',
    // The second read of posts that produced a signal. "off" skips it, and every signal is then saved unchecked.
    check: ctx.env.EXTRACT_CHECK_MODEL ?? 'claude-haiku-5-5',
  };
}

/** Take a batch of items off the extraction queue. Items whose lock expired are retried. */
async function claim(ctx: Ctx, long: boolean, limit: number, lane?: { index: number; of: number }): Promise<PendingItem[]> {
  const now = ctx.now().toISOString();
  const { rows } = await ctx.db.query<PendingItem>(
    `with picked as (
       select id from items
        where content_status = 'ready'
          and (extraction_status = 'pending'
               or (extraction_status = 'processing' and extraction_locked_until < $1))
          and (platform in ('youtube', 'podcast', 'email') or length(text) > ${LONG_TEXT_CHARS}) = $2
          and ($4::int is null or mod(abs(hashtext(source_id::text)), $5::int) = $4::int)
        order by published_at
        limit $3
        for update skip locked)
     update items i
        set extraction_status = 'processing', extraction_attempts = i.extraction_attempts + 1,
            extraction_locked_until = $1::timestamptz + interval '15 minutes'
       from picked, sources s
      where i.id = picked.id and s.id = i.source_id
      returning i.id, i.platform, i.kind, i.source_id, s.name as source_name, s.handle, i.title, i.text,
                i.published_at, i.raw, i.extraction_attempts, s.meta->'cast' as cast`,
    [now, long, limit, lane?.index ?? null, lane?.of ?? 1],
  );
  return rows.sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime());
}

function timestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** The day of the week, so "by Friday" can be turned into a number of days. */
const weekday = (at: Date | string) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(at).getUTCDay()]!;

export function author(item: Pick<RenderItem, 'handle' | 'source_name'>): string {
  return item.handle ? `@${item.handle} (${item.source_name})` : item.source_name;
}

/** Headlines the feed already holds from an author of the batch, so a later batch does not say them again. */
export interface Earlier {
  author: string;
  headlines: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * X returns post text HTML-escaped ("&gt;&gt; BTC", "Dec &amp; Jan"). The model is shown plain text,
 * so it reads ">>" as the list marker it is and its quotes come back without entities in them.
 * One pass, so "&amp;lt;" becomes "&lt;" (what the author typed) and not "<".
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1]!.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** One block per post, numbered from 1: who and when, what it answers or quotes, and its text. */
export function postBlocks(items: RenderItem[]): string[] {
  const numberOf = new Map(items.flatMap((item, i) => (item.raw?.id ? [[item.raw.id, i + 1] as const] : [])));
  return items.map((item, i) => {
    const when = `${weekday(item.published_at)} ${new Date(item.published_at).toISOString().slice(0, 16).replace('T', ' ')}`;
    const quotedRaw = item.raw?.quoted?.note_tweet?.text ?? item.raw?.quoted?.text;
    const quoted = quotedRaw && decodeEntities(quotedRaw);
    // A reply is half a conversation ("Shorted it mostly" answers "how did you make that?"). When the
    // post it answers is in the batch the first line points at it; otherwise the parent is shown, if
    // ingest stored it. The parent can come later in the batch only when timestamps tie.
    const parentId = item.raw?.referenced_tweets?.find((r) => r.type === 'replied_to')?.id;
    const parentNumber = parentId ? numberOf.get(parentId) : undefined;
    const repliedRaw = item.raw?.replied?.note_tweet?.text ?? item.raw?.replied?.text;
    const lines = [`[${i + 1}] ${author(item)} · ${when} UTC · ${item.kind}${parentNumber && parentNumber !== i + 1 ? ` to [${parentNumber}]` : ''}`];
    if (item.title) lines.push(`Title: ${decodeEntities(item.title)}`);
    if (repliedRaw && !parentNumber) {
      const own = !!item.raw?.author_id && item.raw.author_id === item.raw.replied?.author_id;
      lines.push(`<replying_to ${own ? 'by_same_author' : 'by_someone_else'}="true">\n${decodeEntities(repliedRaw)}\n</replying_to>`);
    }
    lines.push(decodeEntities(item.text));
    if (quoted) {
      // Accounts often quote their own earlier post to follow up on it. That text is theirs, and saying
      // otherwise would make the model discard the half of the statement that holds the view.
      const own = !!item.raw?.author_id && item.raw.author_id === item.raw.quoted?.author_id;
      lines.push(`<quoted_post ${own ? 'by_same_author' : 'by_someone_else'}="true">\n${quoted}\n</quoted_post>`);
    }
    return lines.join('\n');
  });
}

export function renderPosts(items: RenderItem[], earlier: Earlier[] = []): string {
  const blocks = postBlocks(items);
  const known = earlier.filter((e) => e.headlines.length > 0);
  const already =
    known.length > 0
      ? `<already_in_feed>\n${known.map((e) => `${e.author}:\n${e.headlines.map((h) => `- ${h}`).join('\n')}`).join('\n')}\n</already_in_feed>\n\n`
      : '';
  return `Extract signals from these ${items.length} posts. Each is by the author shown on its first line.\n\n${already}<source>\n${blocks.join('\n\n')}\n</source>`;
}

const IMAGES_PER_BATCH = 10;

/**
 * The pictures to show the model with a batch: one per post, the first attached. A chart or a
 * screenshot is often the whole content of a post ("zec." over a chart), and the text alone gives
 * the model nothing to read. X serves a smaller rendition on request, which is all a chart needs.
 */
export function postImages(items: RenderItem[]): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  for (const [i, item] of items.entries()) {
    const first = item.raw?.media?.find((m) => typeof m.url === 'string' && /^https:\/\/pbs\.twimg\.com\//.test(m.url));
    if (!first?.url || out.length >= IMAGES_PER_BATCH) continue;
    const url = /\/media\//.test(first.url) && !first.url.includes('?') ? `${first.url}?name=small` : first.url;
    const what = first.type === 'photo' ? 'Image' : 'Still from the video';
    out.push({ label: `${what} attached to post [${i + 1}]${first.alt ? ` (described by the author as: ${decodeEntities(first.alt).slice(0, 300)})` : ''}:`, url });
  }
  return out;
}

async function renderLong(ctx: Ctx, item: PendingItem): Promise<string> {
  const { rows } = await ctx.db.query<{ start_seconds: string | null; text: string }>(
    'select start_seconds, text from item_segments where item_id = $1 order by idx',
    [item.id],
  );
  const body =
    rows.length > 0
      ? rows.map((s) => (s.start_seconds === null ? s.text : `[${timestamp(Number(s.start_seconds))}] ${s.text}`)).join('\n\n')
      : item.text;
  return renderDocument(item, body);
}

/** The prompt for one long item. `body` is the article text, or the transcript with [h:mm:ss] markers. */
export function renderDocument(item: RenderItem, body: string): string {
  const when = `${weekday(item.published_at)} ${new Date(item.published_at).toISOString().slice(0, 10)}`;
  const what =
    item.platform === 'youtube'
      ? 'an auto-captioned transcript of a show (expect transcription errors in names and tickers)'
      : item.platform === 'podcast'
        ? 'a machine transcript of a show\'s podcast episode, with the voices labelled Speaker 1, Speaker 2 and so on in the order they first speak (expect transcription errors in names and tickers; give a speaker\'s real name only when the show says it)'
        : item.platform === 'email'
          ? 'a newsletter issue that arrived by email (its author is the newsletter)'
          : 'an article';
  const show = item.platform === 'youtube' || item.platform === 'podcast';
  const description = show ? cleanDescription(item.raw?.description && decodeEntities(item.raw.description)) : null;
  const cast = show ? renderCast(castOf(item.cast)) : null;
  const context = [
    description ? `\n\n<description>\n${description}\n</description>` : '',
    cast ? `\n\n<cast>\n${cast}\n</cast>` : '',
  ].join('');
  return `Extract signals from this document. It is ${what} from ${author(item)}, published ${when}.\nTitle: ${item.title ? decodeEntities(item.title) : '(none)'}${context}\n\n<source>\n${decodeEntities(body)}\n</source>`;
}

// Both sides are decoded: the stored post still has X's entities in it, and the model's quote is
// copied from the decoded text it was shown (or, rarely, has an entity typed back in).
const flat = (text: string) =>
  decodeEntities(text).toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();

/**
 * Sort a batch's signals onto its posts. The model says which post each signal came from, and in a
 * batch it occasionally says the neighbour. The quote is copied from the source, so when it is not
 * in the post the model named but is in exactly one other post of the batch, that post wins. A
 * signal on the wrong post would put words in the wrong person's mouth.
 */
export function assignToPosts<T extends { post: number; quote: string }>(texts: string[], signals: T[]): T[][] {
  const out: T[][] = texts.map(() => []);
  if (texts.length === 1) return [signals];
  const flatTexts = texts.map(flat);
  for (const signal of signals) {
    let index = Math.round(signal.post) - 1;
    const quote = flat(signal.quote);
    if (quote.length >= 12 && !flatTexts[index]?.includes(quote)) {
      const holders = flatTexts.flatMap((text, i) => (text.includes(quote) ? [i] : []));
      if (holders.length === 1) index = holders[0]!;
    }
    out[index]?.push(signal);
  }
  return out;
}

/** Rough length in days of a timeframe the model labelled but did not convert. */
export function horizonFromLabel(label: string | null): number | null {
  if (!label) return null;
  const text = label.toLowerCase();
  const numbers = (text.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  const amount = numbers.length > 0 ? numbers.reduce((a, b) => a + b, 0) / numbers.length : 1;
  const unit = /year|yr/.test(text) ? 365 : /quarter/.test(text) ? 91 : /month/.test(text) ? 30 : /week/.test(text) ? 7 : /day/.test(text) ? 1 : /hour|hr/.test(text) ? 1 / 24 : null;
  if (unit !== null) return amount * unit;
  if (/cycle|long[- ]term|core|holding|\bbag\b/.test(text)) return 365;
  if (/scalp|intraday|day ?trade/.test(text)) return 1;
  return null;
}

/**
 * The record a show's speaker is scored on. Null means the show's own: its host, or a voice nobody
 * could name. A co-host or guest gets a record of their own, so their calls are scored as theirs.
 * The name is first settled against the show's cast and what the episode's title and description
 * write (see resolveSpeaker); a name heard only in the captions opens no new record, and counts
 * only when it is someone already known.
 */
async function speakerSource(q: Queryable, item: PendingItem, speaker: string | null): Promise<string | null> {
  if (item.platform !== 'youtube' && item.platform !== 'podcast') return null;
  const cast = castOf(item.cast);
  const resolved = resolveSpeaker(speaker, { name: item.source_name, cast, title: item.title, description: item.raw?.description ?? null });
  if (resolved.kind === 'none' || resolved.kind === 'show') return null;
  if (resolved.kind === 'cast') return personFor(q, resolved.member.name, resolved.member);
  const known = await knownPerson(q, resolved.name);
  if (known) return known;
  return resolved.kind === 'written' ? personFor(q, resolved.name, null) : null;
}

/** A person already on record under this name or one of its other spellings, or an X account we follow. */
async function knownPerson(q: Queryable, name: string): Promise<string | null> {
  const key = squash(name);
  const person = await q.query<{ id: string }>(
    `select id from sources where kind = 'person' and (external_id = $1 or coalesce(meta->'aliasKeys', '[]'::jsonb) ? $1) limit 1`,
    [key],
  );
  if (person.rows[0]) return person.rows[0].id;
  const account = await xAccount(q, key);
  return account ? personFor(q, name, null, account) : null;
}

async function xAccount(q: Queryable, key: string): Promise<string | null> {
  const { rows } = await q.query<{ id: string }>(
    `select id from sources where kind = 'x_account'
        and (lower(regexp_replace(handle, '[^a-zA-Z0-9]', '', 'g')) = $1
          or lower(regexp_replace(name, '[^a-zA-Z0-9]', '', 'g')) = $1) limit 1`,
    [key],
  );
  return rows[0]?.id ?? null;
}

/**
 * The person record for a name, made the first time it is needed. A cast member's record carries
 * their other spellings, so a name the captions get wrong still lands on them; if they are also an
 * account we follow (by name or handle), the link is noted without merging the two.
 */
async function personFor(q: Queryable, name: string, member: CastMember | null, account?: string | null): Promise<string> {
  const key = squash(name);
  const linked = account ?? (await xAccount(q, key)) ?? (member?.handle ? await xAccount(q, squash(member.handle)) : null);
  const aliasKeys = member ? [...new Set([...member.aliases, ...(member.handle ? [member.handle] : [])].map(squash).filter((k) => k && k !== key))] : [];
  const meta = { ...(linked ? { sameAsSourceId: linked } : {}), ...(aliasKeys.length > 0 ? { aliasKeys } : {}) };
  // The first spelling seen is kept; later aliases are added to it. A person who is also an account
  // we follow shows that account's picture.
  await q.query(
    `insert into sources (kind, external_id, name, meta, avatar_url)
     values ('person', $1, $2, $3::jsonb, (select avatar_url from sources where id::text = $3::jsonb->>'sameAsSourceId'))
     on conflict (kind, external_id) do update
       set avatar_url = coalesce(sources.avatar_url, excluded.avatar_url),
           meta = sources.meta || jsonb_strip_nulls(jsonb_build_object(
             'aliasKeys', case when $3::jsonb ? 'aliasKeys'
               then (select jsonb_agg(distinct k) from jsonb_array_elements(coalesce(sources.meta->'aliasKeys', '[]'::jsonb) || ($3::jsonb->'aliasKeys')) k) end,
             'sameAsSourceId', coalesce(sources.meta->'sameAsSourceId', $3::jsonb->'sameAsSourceId')))`,
    [key, name, JSON.stringify(meta)],
  );
  const { rows } = await q.query<{ id: string }>(`select id from sources where kind = 'person' and external_id = $1`, [key]);
  return rows[0]!.id;
}

/** The headline is shown on one line, so it is kept to one: no line breaks, no stray quotes, null if empty. */
const oneLine = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() || null;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const positive = (n: number | null) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

export const EARLIER_DAYS = 2;
export const EARLIER_PER_AUTHOR = 8;
export const REPEAT_CALL_DAYS = 7;

/** What each author of the batch already has in the feed from the two days before it. */
async function earlierHeadlines(ctx: Ctx, items: PendingItem[]): Promise<Earlier[]> {
  if (items.length === 0) return [];
  const first = new Date(items[0]!.published_at).toISOString();
  const { rows } = await ctx.db.query<{ source_id: string; headline: string }>(
    `select source_id, headline from signals
      where source_id = any($1::uuid[]) and origin = 'extracted' and status = 'active' and headline is not null
        and called_at <= $2::timestamptz and called_at > $2::timestamptz - interval '${EARLIER_DAYS} days'
      order by called_at desc`,
    [[...new Set(items.map((i) => i.source_id))], first],
  );
  const bySource = new Map<string, string[]>();
  for (const row of rows) {
    const list = bySource.get(row.source_id) ?? [];
    if (list.length < EARLIER_PER_AUTHOR) list.push(row.headline);
    bySource.set(row.source_id, list);
  }
  const seen = new Set<string>();
  const out: Earlier[] = [];
  for (const item of items) {
    if (seen.has(item.source_id)) continue;
    seen.add(item.source_id);
    out.push({ author: author(item), headlines: bySource.get(item.source_id) ?? [] });
  }
  return out;
}

/**
 * The model sometimes spends words on what the author left out ("no levels given", "No reason given.").
 * The empty fields already show that, so those sentences and trailing clauses are dropped.
 *
 * Two shapes are recognised. A clause in which the post or the author "gives no" such thing is filler
 * wherever it stands, except that when it is joined to a real statement with "and" or "but" only that
 * tail goes ("Holds the basket into Q1 and gives no reason" keeps the basket). The passive shape ("no
 * reason given", "reasoning not stated") is filler only when it is the whole clause, or a tail hung on
 * a real one with a comma or "with"; inside a sentence the same words can be the author's argument
 * ("there is no reason given the Fed's stance to expect cuts").
 */
const WHAT = '(?:levels?|prices?|targets?|stops?|reasons?|reasoning|arguments?|explanations?|justification|catalysts?|timeframe|entry|entries|numbers?|details?|thesis|rationale|sizing)';
const SAID = '(?:given|stated|provided|offered|specified|mentioned)';
const GIVES_NO = `(?:gives?|offers?|provides?|states?) no (?:\\w+ ){0,2}${WHAT}\\b`;
const ACTIVE = new RegExp(`\\b${GIVES_NO}`, 'i');
const ACTIVE_TAIL = new RegExp(`,?\\s+(?:and|but|though)\\s+(?:(?:he|she|they|it|the author|the post)\\s+)?${GIVES_NO}[^.!?;]*(?=[.!]?$)`, 'i');
const PASSIVE = `(?:no (?:\\w+ ){0,2}${WHAT}(?: (?:or|and|nor) \\w+(?: \\w+)?)? (?:(?:is|are|was|were) )?${SAID}|${WHAT}(?: (?:or|and|nor) \\w+)? (?:(?:is|are|was|were) )?not ${SAID}|no (?:stated|given|specific|explicit) ${WHAT})(?: (?:here|in the post|by the author|for (?:it|this|that|the (?:target|trade|call|view|position))))?`;
const PASSIVE_WHOLE = new RegExp(`^\\W*${PASSIVE}\\W*$`, 'i');
const PASSIVE_TAIL = new RegExp(`(?:,\\s*(?:(?:with|but|though|and)\\s+)?|\\s+(?:with|but|though)\\s+|\\s+[-\u2013\u2014]\\s+)${PASSIVE}(?=[.!]?$)`, 'i');
export function dropFiller(text: string): string {
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) =>
      sentence
        .split(/;\s*/)
        .map((clause) => clause.replace(ACTIVE_TAIL, '').replace(PASSIVE_TAIL, ''))
        .filter((clause) => !ACTIVE.test(clause) && !PASSIVE_WHOLE.test(clause))
        .join('; '),
    )
    .filter((sentence) => sentence.trim() !== '');
  const out = kept.join(' ').trim();
  // A text that was nothing but filler is kept as it was: something has to be shown.
  return out === '' ? text.trim() : out;
}

const tickerOf = (asset: string | null | undefined) => asset?.replace(/^\$/, '').trim() || null;

type CallFields = Pick<ExtractedSignal, 'type' | 'asset' | 'direction' | 'position'>;

/**
 * A call needs one asset and a side. Without them it is kept as a take, which is not scored. So is a
 * "call" whose position the model itself reports as closed: that is the story of a finished trade,
 * and scoring it from today's price would credit the author with a position they no longer hold.
 */
export const isCallable = (s: CallFields) =>
  s.type === 'call' && tickerOf(s.asset) !== null && (s.direction === 'long' || s.direction === 'short') && s.position !== 'closed';

/**
 * Settle the pair links of one post's signals. The model sets pair_with on both legs when the author
 * frames two assets as one trade, long one against short the other. The app shows and scores a linked
 * pair as one position, so a link is kept only when it is whole: both legs are calls from this post
 * (and, on a show, from the same speaker), on opposite sides, and each points at the other. A leg the
 * model left unlinked takes the link from the one leg that points at it. Everything else is cleared,
 * and what remains is the bare uppercase ticker.
 */
export function linkPairs<T extends CallFields & { pair_with?: string | null; speaker?: string | null }>(signals: T[]): (T & { pair_with: string | null })[] {
  const key = (s: T) => (isCallable(s) ? tickerOf(s.asset)!.toUpperCase() : null);
  const who = (s: T) => (s.speaker ?? '').trim().toLowerCase();
  const wanted = (s: T) => tickerOf(s.pair_with)?.toUpperCase() ?? null;
  const partner = (s: T, name: string | null) =>
    name === null || key(s) === null || name === key(s)
      ? undefined
      : signals.find((o) => o !== s && key(o) === name && o.direction !== s.direction && who(o) === who(s));
  // What each leg points at, once links to a missing or same-side leg are gone.
  const link = new Map<T, T>();
  for (const s of signals) {
    const other = partner(s, wanted(s));
    if (other) link.set(s, other);
  }
  // A leg with no link of its own takes it from the single leg that points at it.
  for (const s of signals) {
    if (link.has(s) || wanted(s) !== null) continue;
    const pointing = signals.filter((o) => link.get(o) === s);
    if (pointing.length === 1) link.set(s, pointing[0]!);
  }
  return signals.map((s) => {
    const other = link.get(s);
    return { ...s, pair_with: other && link.get(other) === s ? key(other) : null };
  });
}

/**
 * Which of one post's calls are repeats to drop. `seen` says the same person already called that side
 * of that asset within the week. A call made alone is then a repeat. A leg of a pair is a repeat only
 * when the other leg is too: the pair is one position, so its legs are saved together or dropped
 * together, and a pair whose second leg is new (the author turned an outright long into long X against
 * short Y) is a new position with both legs priced from this post.
 */
export function repeatedCalls(calls: { ticker: string | null; pairWith: string | null; seen: boolean }[]): boolean[] {
  return calls.map((c) => {
    if (!c.seen) return false;
    if (c.pairWith === null) return true;
    const other = calls.find((o) => o !== c && o.ticker?.toUpperCase() === c.pairWith && o.pairWith === c.ticker?.toUpperCase());
    return other ? other.seen : true;
  });
}

async function saveSignals(
  q: Queryable,
  item: PendingItem,
  extractionId: string,
  extracted: ExtractedSignal[],
): Promise<{ signals: number; calls: number }> {
  let calls = 0;
  let repeats = 0;
  const signals = linkPairs(extracted);
  // How many calls this post makes: the legs of a basket each rank a step lower than a call made alone.
  const callsInPost = signals.filter(isCallable).length;
  const rows: {
    s: (typeof signals)[number];
    asset: string | null;
    isCall: boolean;
    speakerId: string | null;
    earlierId: string | null;
    calledAt: string;
    estimated: boolean;
  }[] = [];
  for (const s of signals) {
    const { at: calledAt, estimated } = callTimeOf(item, s.timestamp_seconds);
    const asset = tickerOf(s.asset);
    const isCall = isCallable(s);
    const speakerId = await speakerSource(q, item, s.speaker);
    let earlierId: string | null = null;
    if (isCall) {
      // The same person calling the same side of the same asset again within a week is the same
      // call, and scoring it twice would count one idea twice.
      const earlier = await q.query<{ id: string }>(
        `select id from signals
          where type = 'call' and status = 'active' and origin = 'extracted'
            and coalesce(speaker_source_id, source_id) = $1 and upper(asset_text) = upper($2) and direction = $3
            and entry_type = $5
            and called_at <= $4::timestamptz and called_at > $4::timestamptz - interval '${REPEAT_CALL_DAYS} days'
          order by called_at desc limit 1`,
        [speakerId ?? item.source_id, asset, s.direction, calledAt, s.entry_type === 'conditional' ? 'conditional' : 'market'],
      );
      earlierId = earlier.rows[0]?.id ?? null;
    }
    rows.push({ s, asset, isCall, speakerId, earlierId, calledAt, estimated });
  }
  // A pair restated is a repeat when both legs are; see repeatedCalls.
  const repeated = repeatedCalls(rows.map((r) => ({ ticker: r.asset, pairWith: r.s.pair_with, seen: r.earlierId !== null })));
  for (const [index, { s, asset, isCall, speakerId, earlierId, calledAt, estimated }] of rows.entries()) {
    if (isCall) calls++;
    const timeframe = s.timeframe?.trim() || null;
    // Judged over the author's own timeframe ("by Friday", "a long-term hold"), converted to days.
    // With none stated, a call gets the same week as everyone else: a window guessed from how a
    // trade is described would differ from author to author and make records incomparable.
    const horizonDays = (timeframe ? (positive(s.horizon_days) ?? horizonFromLabel(timeframe)) : null) ?? (isCall ? DEFAULT_HORIZON_DAYS : null);
    if (repeated[index] && earlierId) {
      // The first one stands, with its entry price, and takes any target or stop the repeat adds.
      await q.query(
        `update signals set stated_target = coalesce(stated_target, $2), stated_stop = coalesce(stated_stop, $3) where id = $1`,
        [earlierId, positive(s.target), positive(s.stop)],
      );
      calls--;
      repeats++;
      continue;
    }
    await q.query(
      `insert into signals (item_id, extraction_id, source_id, type, asset_text, asset_hint, direction, thesis, quote,
                            leverage, timeframe_label, horizon_seconds, stated_entry, stated_target, stated_stop,
                            conviction, importance, confidence, called_at, pricing_status,
                            entry_type, speaker, speaker_source_id, headline)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
               $21, $22, $23, $24)`,
      [
        item.id,
        extractionId,
        item.source_id,
        isCall ? 'call' : 'take',
        asset,
        JSON.stringify({
          ticker: asset,
          assetClass: s.asset_class,
          contractAddress: s.contract_address?.trim() || null,
          speaker: s.speaker,
          timestampSeconds: s.timestamp_seconds,
          // Placed in a live from where it falls in a recap of it; see callTimeOf.
          ...(estimated ? { timeEstimated: true } : {}),
          extractedType: s.type,
          // The other leg when the author framed this call and that one as a single trade, long one
          // against short the other: its ticker, uppercase, no "$". null for everything else. Set on
          // both legs or on neither (linkPairs), and both legs are in this same item.
          pairWith: s.pair_with,
          // What importance was worked out from, so the mapping can be changed without reading the posts again.
          facts: { position: s.position, size: s.size, reversal: s.reversal, reasoning: s.reasoning, callsInPost },
        }),
        s.direction,
        dropFiller(s.thesis),
        s.quote.trim() || null,
        positive(s.leverage),
        timeframe,
        horizonDays === null ? null : Math.round(clamp(horizonDays, 1 / 24, 3650) * 86400),
        positive(s.entry),
        positive(s.target),
        positive(s.stop),
        Math.round(clamp(s.conviction, 1, 5)),
        deriveImportance({ ...s, type: isCall ? 'call' : 'take', asset }, callsInPost),
        clamp(s.confidence, 0, 1),
        calledAt,
        asset || s.contract_address ? 'pending' : 'none',
        isCall && s.entry_type === 'conditional' ? 'conditional' : 'market',
        s.speaker?.trim() || null,
        speakerId,
        oneLine(s.headline) && oneLine(dropFiller(s.headline)),
      ],
    );
  }
  return { signals: signals.length - repeats, calls };
}

/** The API refused the credentials (401/403), as opposed to a one-off failure worth retrying. */
export function isAuthError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /authentication_error|invalid x-api-key|permission_error/i.test(message);
}

/** Put items back on the queue, or mark them failed once they have used up their attempts. */
async function requeue(ctx: Ctx, items: PendingItem[], countAttempt: boolean): Promise<number> {
  let failed = 0;
  for (const item of items) {
    const exhausted = countAttempt && item.extraction_attempts >= MAX_ATTEMPTS;
    if (exhausted) failed++;
    await ctx.db.query(
      `update items set extraction_status = $2, extraction_locked_until = null,
              extraction_attempts = extraction_attempts - $3 where id = $1`,
      [item.id, exhausted ? 'failed' : 'pending', countAttempt ? 0 : 1],
    );
  }
  return failed;
}

/**
 * The second read is for posts on X, where the sarcasm is. A short news item or newsletter note that
 * rides in the same batch is a report, not a voice: asked whether its author holds a view, the checker
 * answers that a report takes no position and throws a useful fact away, so those are not sent to it.
 */
export const needsSincerityCheck = (item: { platform: string }, signals: unknown[]) => signals.length > 0 && item.platform === 'x';

/** The model call of the second pass. A parameter of extractPending so tests can stand in for it. */
export type SincerityCheck = (req: LlmRequest) => Promise<{ output: SincerityOutput | null; stopReason: string | null; usage: LlmUsage }>;

interface Checked {
  /** Per post of the batch: what the checker ruled, or null for a post that had no signal to check. */
  rulings: (Ruling | null)[];
  cost: number;
}

/**
 * The second pass over one batch: the posts that produced a signal are read again with one question,
 * whether the author holds the view the feed would show, and a post keeps its signals as written only
 * on a "yes" (see rulings in sincerity.ts for the rest). Reserved and settled against the Anthropic
 * budget like the extraction call. Returns "blocked" when the budget refuses it and "failed" when the
 * call errors or comes back without an answer; in both cases nothing may be saved, because the
 * signals have not been checked.
 */
async function checkSincerity(
  ctx: Ctx,
  check: { call: SincerityCheck; model: string },
  items: PendingItem[],
  perItem: ExtractedSignal[][],
  stats: ExtractStats,
): Promise<Checked | 'blocked' | 'failed'> {
  const picked = items.flatMap((item, index) => (needsSincerityCheck(item, perItem[index]!) ? [{ item, index }] : []));
  // Rendered on their own, so each post carries its quoted post and the post it answers.
  const blocks = postBlocks(picked.map((p) => p.item));
  const user = renderSincerity(picked.map((p, n) => ({ block: blocks[n]!, readings: perItem[p.index]!.map(reading) })));
  const estimatedInput = Math.ceil((SINCERITY_PROMPT.length + user.length) / 3) + 500;
  const hold = await reserve(
    ctx.db,
    'anthropic',
    'extract',
    llmCost(check.model, { inputTokens: estimatedInput, outputTokens: CHECK_MAX_TOKENS }),
    {},
    { model: check.model, items: picked.length, pass: 'sincerity' },
    ctx.now(),
  );
  if (!hold.ok) {
    stats.blocked = hold;
    return 'blocked';
  }
  let result;
  try {
    result = await check.call({ model: check.model, system: SINCERITY_PROMPT, user, maxTokens: CHECK_MAX_TOKENS, effort: CHECK_EFFORT });
  } catch (err) {
    await release(ctx.db, hold.reservation, 'request failed');
    ctx.log('sincerity check request failed', { model: check.model, error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
  const cost = llmCost(check.model, result.usage);
  await settle(ctx.db, hold.reservation, cost, { ...result.usage, stopReason: result.stopReason, pass: 'sincerity' });
  stats.cost += cost;
  if (!result.output) {
    ctx.log('sincerity check returned no output', { model: check.model, stopReason: result.stopReason });
    return 'failed';
  }
  // No entry for a post is not a yes: the post is left out, and the record says why.
  const ruled = rulings(result.output, picked.length);
  const perPost: Checked['rulings'] = items.map(() => null);
  picked.forEach((p, n) => {
    perPost[p.index] = ruled[n]!;
  });
  return { rulings: perPost, cost };
}

async function runCall(
  ctx: Ctx,
  items: PendingItem[],
  model: string,
  user: string,
  maxTokens: number,
  effort: 'low' | 'medium',
  stats: ExtractStats,
  check: { call: SincerityCheck; model: string } | null = null,
  images: { label: string; url: string }[] = [],
): Promise<boolean> {
  // Worst case: the whole prompt at roughly 3 characters per token, plus a full-length reply.
  const estimatedInput = Math.ceil((SYSTEM_PROMPT.length + user.length) / 3) + 1500;
  const worstCase = llmCost(model, { inputTokens: estimatedInput, outputTokens: maxTokens });
  const hold = await reserve(
    ctx.db,
    'anthropic',
    'extract',
    worstCase,
    { itemId: items.length === 1 ? items[0]!.id : undefined },
    { model, items: items.length },
    ctx.now(),
  );
  if (!hold.ok) {
    await requeue(ctx, items, false);
    stats.blocked = hold;
    return false;
  }

  let result;
  try {
    try {
      result = await ctx.llm({ model, system: SYSTEM_PROMPT, user, maxTokens, effort, images });
    } catch (err) {
      if (images.length === 0) throw err;
      // A picture that cannot be fetched fails the whole request. The text is still worth reading.
      ctx.log('extraction retried without images', { error: err instanceof Error ? err.message : String(err) });
      result = await ctx.llm({ model, system: SYSTEM_PROMPT, user, maxTokens, effort });
    }
  } catch (err) {
    await release(ctx.db, hold.reservation, 'request failed');
    const message = err instanceof Error ? err.message : String(err);
    // A rejected key fails every request the same way: stop, and give the items back without using
    // up their attempts, so they are read as soon as the key is fixed instead of being marked failed.
    if (isAuthError(err)) {
      await requeue(ctx, items, false);
      stats.stoppedBy = 'Claude rejected the API key';
      ctx.log('extraction stopped: the Claude API key was rejected');
      return false;
    }
    stats.failed += await requeue(ctx, items, true);
    ctx.log('extraction request failed', { model, error: message });
    return true;
  }

  const cost = llmCost(model, result.usage);
  await settle(ctx.db, hold.reservation, cost, { ...result.usage, stopReason: result.stopReason });
  stats.cost += cost;
  let share = cost / items.length;

  if (!result.output) {
    // The model declined or was cut off. The call was still billed.
    for (const item of items) {
      await ctx.db.query(
        `insert into extractions (item_id, model, prompt_version, status, input_tokens, output_tokens, cost_usd, error)
         values ($1, $2, $3, 'error', $4, $5, $6, $7)`,
        [item.id, model, PROMPT_VERSION, Math.round(result.usage.inputTokens / items.length), Math.round(result.usage.outputTokens / items.length), share, `stop_reason: ${result.stopReason}`],
      );
    }
    stats.failed += await requeue(ctx, items, true);
    ctx.log('extraction returned no output', { model, stopReason: result.stopReason });
    return true;
  }

  // A signal with no text says nothing; the model sometimes writes one to mean "nothing here".
  const signals = result.output.signals.filter((s) => s.thesis.trim() !== '' || s.headline.trim() !== '');
  const reviewed = new Set(result.output.reviewed.map((r) => Math.round(r.post)));
  const perItem = assignToPosts(items.map((item) => `${item.title ?? ''}\n${item.text}`), signals);
  // Before anything is saved, the posts that produced a signal are read a second time for one thing:
  // whether the author holds the view the feed would show. A signal on the wrong side of its author
  // is the worst error the feed can make, so a post keeps its signals as written only on a clear yes,
  // and a check that could not be made sends the batch back to the queue instead of letting unchecked
  // signals through.
  let checked: Checked | null = null;
  if (check && items.some((item, index) => needsSincerityCheck(item, perItem[index]!))) {
    const outcome = await checkSincerity(ctx, check, items, perItem, stats);
    if (outcome === 'blocked' || outcome === 'failed') {
      // The extraction was billed; its cost is recorded against the items so the table still adds up.
      for (const item of items) {
        await ctx.db.query(
          `insert into extractions (item_id, model, prompt_version, status, input_tokens, output_tokens, cost_usd, error)
           values ($1, $2, $3, 'error', $4, $5, $6, $7)`,
          [item.id, model, PROMPT_VERSION, Math.round(result.usage.inputTokens / items.length), Math.round(result.usage.outputTokens / items.length), share, `sincerity check ${outcome}`],
        );
      }
      if (outcome === 'blocked') {
        await requeue(ctx, items, false);
        return false;
      }
      stats.failed += await requeue(ctx, items, true);
      return true;
    }
    checked = outcome;
    share = (cost + checked.cost) / items.length;
  }
  for (const [index, item] of items.entries()) {
    const ruling = checked?.rulings[index] ?? null;
    // What the checker rejected, and what is saved: the signals as written on a yes, one take stating
    // what the author means when the checker could say it, and nothing otherwise.
    const unmeant = ruling && ruling.action !== 'keep' ? perItem[index]! : [];
    const mine = !ruling || ruling.action === 'keep' ? perItem[index]! : ruling.action === 'replace' ? [corrected(unmeant, ruling.correction)] : [];
    if (unmeant.length > 0)
      ctx.log(ruling!.action === 'replace' ? 'signals replaced: the second read found the author means something else' : 'signals left out: the second read did not confirm the author holds the view', {
        itemId: item.id,
        verdict: ruling!.verdict,
        tells: ruling!.tells,
        headlines: unmeant.map((s) => s.headline),
        ...(ruling!.action === 'replace' ? { means: ruling!.correction.headline } : {}),
      });
    if (items.length > 1 && perItem[index]!.length === 0 && !reviewed.has(index + 1)) {
      // The model stopped before this post or skipped it. Marking it done would lose it silently.
      // (A post whose signals the second read left out was read, and is done.)
      await ctx.db.query(
        `insert into extractions (item_id, model, prompt_version, status, input_tokens, output_tokens, cost_usd, error)
         values ($1, $2, $3, 'error', $4, $5, $6, 'not reviewed by the model')`,
        [item.id, model, PROMPT_VERSION, Math.round(result.usage.inputTokens / items.length), Math.round(result.usage.outputTokens / items.length), share],
      );
      stats.failed += await requeue(ctx, [item], true);
      ctx.log('post was not reviewed, queued again', { itemId: item.id });
      continue;
    }
    await ctx.db.tx(async (q) => {
      // A post removed while the model was reading it stays removed: nothing is saved for it.
      const kept = await q.query(`select 1 from items where id = $1 and content_status = 'ready' for update`, [item.id]);
      if (kept.rows.length === 0) return;
      const row = await q.query<{ id: string }>(
        `insert into extractions (item_id, model, prompt_version, status, input_tokens, output_tokens, cost_usd, output)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) returning id`,
        [
          item.id,
          model,
          PROMPT_VERSION,
          mine.length > 0 ? 'ok' : 'empty',
          Math.round(result.usage.inputTokens / items.length),
          Math.round(result.usage.outputTokens / items.length),
          share,
          // What the second read said, and the signals it kept out, stay on the record for review.
          JSON.stringify({
            signals: mine,
            ...(ruling ? { sincerity: { verdict: ruling.verdict, tells: ruling.tells, action: ruling.action, model: check!.model, version: SINCERITY_VERSION } } : {}),
            ...(unmeant.length > 0 ? { unmeant } : {}),
          }),
        ],
      );
      const saved = await saveSignals(q, item, row.rows[0]!.id, mine);
      await q.query(
        `update items set extraction_status = 'done', extraction_locked_until = null where id = $1`,
        [item.id],
      );
      stats.signals += saved.signals;
      stats.calls += saved.calls;
    });
    stats.items++;
  }
  return true;
}

/**
 * One extraction pass: short posts go to the fast model in batches, long transcripts and
 * articles go one at a time to the stronger model. Stops as soon as the LLM budget is reached.
 */
export async function extractPending(
  ctx: Ctx,
  opts: { postBatches?: number; longItems?: number; sincerity?: SincerityCheck; lanes?: number } = {},
): Promise<ExtractStats> {
  const stats: ExtractStats = { items: 0, signals: 0, calls: 0, failed: 0, cost: 0 };
  const model = models(ctx);
  // Saving needs signals.headline. Checked before any model call, so a database that has not been
  // migrated yet costs nothing and loses no extraction attempts.
  const ready = await ctx.db.query(
    `select 1 from information_schema.columns where table_name = 'signals' and column_name = 'headline'`,
  );
  if (ready.rows.length === 0) {
    ctx.log('extraction skipped: the signals.headline column is missing, run the migrations first');
    return stats;
  }
  // A muted account is hidden everywhere, so what it posts is not read either. Its posts are
  // passed over for good: unmuting it reads what it posts from then on, not the backlog.
  await ctx.db.query(
    `update items i set extraction_status = 'skipped', raw = i.raw || '{"skipped":"muted"}'::jsonb
       from sources s
      where s.id = i.source_id and s.muted and i.extraction_status = 'pending'`,
  );

  // Posts get the second read. Shows and articles do not: they are read by the stronger model at
  // medium effort, and a three-hour transcript cannot be re-read for the price of a batch of posts.
  const check =
    model.check === 'off' ? null : { call: opts.sincerity ?? createAnthropicCaller(ctx.env.ANTHROPIC_API_KEY, SinceritySchema), model: model.check };
  // Posts are read in lanes that run side by side. Each author belongs to one lane, so within a
  // lane an author's posts are still read in order and each batch still sees what the feed already
  // holds from them; only the waiting is shared out. One lane is the plain sequential read.
  const lanes = Math.max(1, Math.min(8, Math.round(opts.lanes ?? 1)));
  let stopped = false;
  await Promise.all(
    Array.from({ length: lanes }, async (_, index) => {
      for (let i = 0; i < (opts.postBatches ?? 3) && !stopped; i++) {
        const posts = await claim(ctx, false, POSTS_PER_CALL, lanes > 1 ? { index, of: lanes } : undefined);
        if (posts.length === 0) break;
        const user = renderPosts(posts, await earlierHeadlines(ctx, posts));
        if (!(await runCall(ctx, posts, model.posts, user, POSTS_MAX_TOKENS, 'low', stats, check, postImages(posts)))) stopped = true;
      }
    }),
  );
  if (stopped) return stats;
  for (let i = 0; i < (opts.longItems ?? 2); i++) {
    const [item] = await claim(ctx, true, 1);
    if (!item) break;
    if (!(await runCall(ctx, [item], model.long, await renderLong(ctx, item), 16000, 'medium', stats))) return stats;
  }
  return stats;
}
