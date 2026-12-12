import { llmCost, release, reserve, settle, type LlmUsage } from '@app/core';
import { z } from 'zod';
import type { Ctx } from '../types';
import { createAnthropicCaller, type LlmRequest } from './llm';
import { castOf, cleanDescription, type CastMember } from './speakers';

/**
 * Who is on a show, drafted from what the show itself publishes: its recent titles and descriptions,
 * and the first minutes of a few episodes, where hosts say who they are. The draft is stored on the
 * show (sources.meta.cast) and the extractor reads it with every episode; the admin checks and edits
 * it on the show's page. A show is drafted once; editing it there, or asking for a new draft, is
 * what changes it afterwards.
 */

export const CAST_VERSION = 'c1';
const EPISODES = 12;
const INTROS = 3;
const INTRO_SECONDS = 300;
const MAX_TOKENS = 4000;

export const CastSchema = z.object({
  cast: z
    .array(
      z.object({
        name: z.string().describe('The name as the show writes it: in descriptions, on screen, or as their X handle shows it. Not as the captions spell it.'),
        role: z
          .enum(['show', 'host', 'guest'])
          .describe('"show": the one person whose channel or show this is, so their voice is the show\'s own (at most one, and none for a show run by several hosts or a company). "host": a host or co-host. "guest": someone who appears regularly without hosting.'),
        aliases: z
          .array(z.string())
          .describe('Other spellings to recognise: the first name or nickname the show uses for them, and the ways the captions mishear the name. Empty when there are none.'),
        handle: z.string().nullable().describe('Their X handle without "@", only when the show writes it (a "follow" line, a link). null otherwise.'),
        evidence: z.string().describe('One short line on where this comes from, for the person checking the draft.'),
      }),
    )
    .describe('The hosts and regulars, most present first. Leave out one-off guests: they are named per episode.'),
});
export type CastDraft = z.infer<typeof CastSchema>;

export const CAST_PROMPT = `You prepare the cast list of a show, for a feed that tracks what each person on the show says about markets. The feed reads auto-captions of every episode, and the captions do not say who is talking and spell names by ear ("Kicks" for Kix, "Razmer" for rasmr). The cast list is what lets the feed put each call on the right person, spelled the way the show spells them.

You are given the show's name, the titles and descriptions of its recent episodes, and the first minutes of a few of them, where hosts usually greet the audience and each other.

List the people who are on the show again and again: the host or hosts, co-hosts, and regulars who appear across several episodes. Leave out guests who appear once; the feed names those from each episode's own title and description.

Spell each name the way the show writes it: in descriptions, in "follow" lines, in handles. Use the fullest name the show gives (first and last name, as their X account or a description writes it) and put the short form the show uses ("Avi") among the aliases. A handle tells you how a name is spelled: "jvb_xyz" next to "Jonah" is evidence for the surname's initials, not a reason to guess one. When the only place a name appears is the captions, give your best reading of it and add the captions' spelling as an alias; say in the evidence that the spelling should be checked. Add as aliases the first name or nickname the show uses, and any misspelling the captions make of it.

The role "show" is for the one person who is the show, when the channel is theirs and their voice is the show's own (a streamer on their own channel). A show run by two or more hosts, or by a company, has no "show" member: each host is "host". Give an X handle only when the show writes it.

If you cannot tell who is on the show, return an empty list. A wrong name is worse than none.`;

export type CastCall = (req: LlmRequest) => Promise<{ output: CastDraft | null; stopReason: string | null; usage: LlmUsage }>;

interface Show {
  id: string;
  name: string;
  bio: string | null;
}

/** What the model reads for one show. */
export async function renderCastInput(ctx: Ctx, show: Show): Promise<string | null> {
  const episodes = await ctx.db.query<{ id: string; title: string | null; description: string | null; published_at: Date }>(
    `select id, title, raw->>'description' as description, published_at from items
      where source_id = $1 and platform in ('youtube', 'podcast')
      order by published_at desc limit ${EPISODES}`,
    [show.id],
  );
  if (episodes.rows.length === 0) return null;
  const intros: string[] = [];
  for (const episode of episodes.rows) {
    if (intros.length >= INTROS) break;
    const { rows } = await ctx.db.query<{ text: string }>(
      `select text from item_segments where item_id = $1 and coalesce(start_seconds, 0) < ${INTRO_SECONDS} order by idx`,
      [episode.id],
    );
    const text = rows.map((r) => r.text).join(' ').slice(0, 3500);
    if (text) intros.push(`<opening title="${(episode.title ?? '').replace(/"/g, "'")}">\n${text}\n</opening>`);
  }
  const listed = episodes.rows
    .map((e) => {
      const description = cleanDescription(e.description, 1200);
      return `<episode date="${new Date(e.published_at).toISOString().slice(0, 10)}">\nTitle: ${e.title ?? '(none)'}${description ? `\n${description}` : ''}\n</episode>`;
    })
    .join('\n\n');
  // "Follow Avi: x.com/AviFelman" lines sit at the end of long descriptions, past where they are cut,
  // and are the best evidence of who hosts and how they spell their names: kept whole, once each.
  const links = [
    ...new Set(
      episodes.rows.flatMap((e) =>
        (e.description ?? '')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => /(?:x|twitter)\.com\/|^follow\b|^hosts?\b|^with\b/i.test(l) && l.length < 200)
          .map((l) => l.replace(/https?:\/\/(?:www\.)?/g, '')),
      ),
    ),
  ].slice(0, 40);
  return [
    `Show: ${show.name}`,
    show.bio ? `About the show: ${show.bio.slice(0, 1500)}` : null,
    links.length > 0 ? `Lines from the descriptions naming people and their accounts:\n${links.join('\n')}` : null,
    `Recent episodes:\n\n${listed}`,
    intros.length > 0 ? `The first minutes of a few episodes (auto-captions):\n\n${intros.join('\n\n')}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The draft as stored: cleaned, one entry per name, at most one "show". */
export function toCast(draft: CastDraft): CastMember[] {
  const seen = new Set<string>();
  let shown = false;
  return castOf(draft.cast).flatMap((m) => {
    const key = m.name.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    const role = m.role === 'show' && shown ? 'host' : m.role;
    if (role === 'show') shown = true;
    return [{ ...m, role, aliases: [...new Set(m.aliases.filter((a) => a.toLowerCase() !== key))] }];
  });
}

/**
 * Draft the cast of shows that have none yet, or whose draft was asked for again (meta.castRedraft).
 * Only shows with at least one episode stored can be drafted. Returns how many were drafted.
 */
export async function draftCasts(ctx: Ctx, opts: { limit?: number; sourceId?: string; call?: CastCall } = {}): Promise<{ drafted: number; cost: number }> {
  const out = { drafted: 0, cost: 0 };
  const { rows: shows } = await ctx.db.query<Show>(
    `select s.id, s.name, s.bio from sources s
      where s.kind = 'show' and not s.muted
        and ($2::uuid is not null and s.id = $2::uuid
             or $2::uuid is null and (s.meta->'cast' is null or coalesce((s.meta->>'castRedraft')::boolean, false)))
        and exists (select 1 from items i where i.source_id = s.id and i.platform in ('youtube', 'podcast'))
      order by s.created_at limit $1`,
    [opts.limit ?? 1, opts.sourceId ?? null],
  );
  if (shows.length === 0) return out;
  const model = ctx.env.EXTRACT_MODEL_LONG ?? 'claude-sonnet-5-5';
  const call = opts.call ?? createAnthropicCaller(ctx.env.ANTHROPIC_API_KEY, CastSchema);
  for (const show of shows) {
    const user = await renderCastInput(ctx, show);
    if (!user) continue;
    const estimated = Math.ceil((CAST_PROMPT.length + user.length) / 3) + 200;
    const hold = await reserve(ctx.db, 'anthropic', 'cast', llmCost(model, { inputTokens: estimated, outputTokens: MAX_TOKENS }), {}, { model, show: show.id }, ctx.now());
    if (!hold.ok) break;
    let result;
    try {
      result = await call({ model, system: CAST_PROMPT, user, maxTokens: MAX_TOKENS, effort: 'medium' });
    } catch (err) {
      await release(ctx.db, hold.reservation, 'request failed');
      ctx.log('cast draft failed', { show: show.name, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const cost = llmCost(model, result.usage);
    await settle(ctx.db, hold.reservation, cost, { ...result.usage, stopReason: result.stopReason });
    out.cost += cost;
    if (!result.output) {
      ctx.log('cast draft returned no output', { show: show.name, stopReason: result.stopReason });
      continue;
    }
    const cast = toCast(result.output);
    const evidence = Object.fromEntries(result.output.cast.map((m) => [m.name, m.evidence]));
    await ctx.db.query(
      `update sources set meta = (meta - 'castRedraft') || $2::jsonb, updated_at = now() where id = $1`,
      [show.id, JSON.stringify({ cast, castStatus: 'draft', castDraftedAt: ctx.now().toISOString(), castEvidence: evidence, castVersion: CAST_VERSION })],
    );
    ctx.log('cast drafted', { show: show.name, cast: cast.map((m) => `${m.name} (${m.role})`) });
    out.drafted++;
  }
  return out;
}
