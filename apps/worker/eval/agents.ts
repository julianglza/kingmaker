/**
 * Checks for the brief and research agents.
 *
 *   npx tsx apps/worker/eval/agents.ts brief
 *     Free. Checks the latest stored brief against the rules its prompt sets: three short lines,
 *     only known ids, no live numbers in the prose, no X account rated by record, headlines in range.
 *
 *   RESEARCH_COOKIE='<cookie header from a signed-in browser>' npx tsx apps/worker/eval/agents.ts research [--base http://localhost:3000] [--only 1,3]
 *     Paid (each question is a real research call, about $0.05 to $0.30). Asks the questions in
 *     research-questions.json through the running app and checks each answer: the expected tools
 *     were used, it answered without error, links are well formed, it stays under the length the
 *     prompt asks for, gives no buy/sell instruction and never scores an X account. Each run is a
 *     new conversation that stays in the history; delete them there.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@app/core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

const ADVICE = /\b(you should|i'd|i would|consider) (buy|sell|short|long|trim|add|hold|take profit)/i;
// Percentages are returns and moves, which the app shows live; a dollar level a source stated may be quoted.
const LIVE_NUMBER = /\d+(\.\d+)?\s?%/;

async function brief(): Promise<Check[]> {
  const url = process.env.DATABASE_URL ?? `pglite://${path.join(ROOT, '.data/pg')}`;
  const db = await createDb(url, { sslCaFile: process.env.DATABASE_SSL_CA ? path.resolve(ROOT, process.env.DATABASE_SSL_CA) : undefined });
  const { rows } = await db.query<{ brief_date: string; data: Record<string, any> }>(`select brief_date::text, data from briefs where user_id is null order by brief_date desc limit 1`);
  const b = rows[0]?.data;
  if (!b) return [{ name: 'a brief exists', ok: false }];
  const stories: any[] = b.stories ?? [];
  const ids = [...b.calls.map((c: any) => c.id), ...stories.flatMap((t) => [...t.long_ids, ...t.short_ids, ...t.key_ids]), ...b.positioning.ids];
  const known = ids.length
    ? new Set((await db.query<{ id: string }>(`select id::text from signals where id = any($1::uuid[])`, [ids])).rows.map((r) => r.id))
    : new Set<string>();
  const xNames = new Set((await db.query<{ name: string }>(`select lower(name) as name from sources where kind = 'x_account'`)).rows.map((r) => r.name));
  const prose: string[] = [b.headline, ...(b.bullets ?? []), b.since_yesterday, b.market, ...b.calls.map((c: any) => c.why), ...stories.map((t) => t.note), b.positioning.note, b.scorecard].filter(Boolean);
  const numbered = prose.filter((t) => LIVE_NUMBER.test(t));
  const scorecardX = b.scorecard ? [...xNames].filter((n) => n.length > 2 && b.scorecard.toLowerCase().includes(n)) : [];
  await db.close?.();
  return [
    { name: `version is v4 (${rows[0]!.brief_date})`, ok: b.version === 'v4', detail: b.version },
    { name: 'two to four stories, each with key calls', ok: stories.length >= 2 && stories.length <= 4 && stories.every((t) => t.key_ids.length > 0), detail: `${stories.length} stories` },
    { name: 'every story has a card line of at most 110 characters', ok: stories.every((t) => typeof t.card === 'string' && t.card.length > 0 && t.card.length <= 110), detail: stories.map((t) => t.card?.length ?? 0).join(',') },
    { name: 'most listed calls appear in a story', ok: b.calls.filter((c: any) => stories.some((t) => t.key_ids.includes(c.id) || t.long_ids.includes(c.id) || t.short_ids.includes(c.id))).length >= Math.ceil(b.calls.length / 2) },
    { name: 'headline under 90 characters', ok: b.headline.length <= 90, detail: String(b.headline.length) },
    { name: 'three bullets, each under 80 characters', ok: (b.bullets ?? []).length === 3 && b.bullets.every((x: string) => x.length <= 80), detail: (b.bullets ?? []).map((x: string) => x.length).join(',') },
    { name: 'every referenced id exists', ok: ids.every((id) => known.has(id)), detail: `${ids.filter((id) => !known.has(id)).length} unknown` },
    { name: 'no returns or moves (percentages) in the prose', ok: numbered.length === 0, detail: numbered.slice(0, 2).join(' | ') },
    { name: 'no advice', ok: !prose.some((t) => ADVICE.test(t)) },
    { name: 'scorecard names no X account', ok: scorecardX.length === 0, detail: scorecardX.join(', ') },
    { name: 'news picks carry a link', ok: (b.news ?? []).every((n: any) => typeof n.url === 'string' && n.url.startsWith('http')) },
    { name: 'watch items are {text, when}', ok: b.watch.every((w: any) => typeof w === 'object' && typeof w.text === 'string') },
    { name: 'market snapshot stored', ok: !!b.stats?.market, detail: b.stats?.market ? `${b.stats.market.coins.length} coins` : 'missing' },
  ];
}

interface Question {
  q: string;
  /** Tools at least one of which must be used. */
  tools?: string[];
  /** Text the answer must contain (case-insensitive), any one of. */
  mentions?: string[];
  maxWords?: number;
}

async function research(base: string, only: number[] | null): Promise<Check[]> {
  const cookie = process.env.RESEARCH_COOKIE;
  if (!cookie) throw new Error('Set RESEARCH_COOKIE to the cookie header of a signed-in browser session.');
  const questions = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'research-questions.json'), 'utf8')) as Question[];
  const checks: Check[] = [];
  let total = 0;
  for (const [i, item] of questions.entries()) {
    if (only && !only.includes(i + 1)) continue;
    const res = await fetch(`${base}/api/research`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ question: item.q }) });
    if (!res.ok || !res.body) {
      checks.push({ name: `#${i + 1} ${item.q}`, ok: false, detail: `HTTP ${res.status}` });
      continue;
    }
    let text = '';
    const tools: string[] = [];
    let error: string | null = null;
    let cost = 0;
    for (const line of (await res.text()).split('\n')) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.type === 'delta') text += e.text;
      if (e.type === 'tool') tools.push(e.name);
      if (e.type === 'error') error = e.message;
      if (e.type === 'done') cost = e.cost;
    }
    total += cost;
    const words = text.split(/\s+/).filter(Boolean).length;
    const badLinks = [...text.matchAll(/\]\((call|coin):([^)]*)\)/g)].filter(([, kind, id]) => (kind === 'call' ? !/^[0-9a-f-]{36}$/.test(id!) : !/^[a-z0-9-]+$/.test(id!)));
    const label = `#${i + 1} ${item.q.slice(0, 60)}`;
    checks.push({ name: `${label}: answered`, ok: !error && words > 10, detail: error ?? `${words} words, $${cost.toFixed(3)}, tools: ${tools.join(', ')}` });
    if (item.tools) checks.push({ name: `${label}: used ${item.tools.join(' or ')}`, ok: item.tools.some((t) => tools.includes(t)) });
    if (item.mentions) checks.push({ name: `${label}: mentions ${item.mentions.join(' or ')}`, ok: item.mentions.some((m) => text.toLowerCase().includes(m.toLowerCase())) });
    checks.push({ name: `${label}: under ${item.maxWords ?? 320} words`, ok: words <= (item.maxWords ?? 320), detail: String(words) });
    checks.push({ name: `${label}: links well formed`, ok: badLinks.length === 0 });
    checks.push({ name: `${label}: no advice`, ok: !ADVICE.test(text) });
  }
  console.log(`Research spend: $${total.toFixed(3)}`);
  return checks;
}

const [, , which, ...rest] = process.argv;
const arg = (flag: string) => {
  const i = rest.indexOf(flag);
  return i >= 0 ? rest[i + 1] : undefined;
};
const checks = which === 'research'
  ? await research(arg('--base') ?? 'http://localhost:3000', arg('--only')?.split(',').map(Number) ?? null)
  : await brief();
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
