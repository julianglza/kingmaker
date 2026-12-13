/**
 * Who is speaking on a show. Auto-captions spell names by ear ("Razmer" for rasmr, "Kicks" for Kix,
 * "Kyle Saska" for Kyle Soska), so a name the model reads off the captions is checked here against
 * what the show itself writes: its cast list, and the episode's title and description. A name none
 * of them backs up is not trusted to open a record of its own.
 */

/**
 * - show: whose show it is; their calls are the show's own record (rasmr on rasmr).
 * - host: a host or co-host tracked on their own record (Avi and Jonah on 1000x, Kix on Easy).
 * - guest: a recurring guest, tracked on their own record.
 */
export type CastRole = 'show' | 'host' | 'guest';

export interface CastMember {
  name: string;
  role: CastRole;
  /** Other spellings: a first name the show uses, and what the captions write instead. */
  aliases: string[];
  /** Their X handle, without "@". */
  handle: string | null;
}

const ROLES: CastRole[] = ['show', 'host', 'guest'];

/** The cast stored on a show (sources.meta.cast), cleaned of anything malformed. */
export function castOf(value: unknown): CastMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((m) => {
    if (!m || typeof m !== 'object') return [];
    const r = m as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!name) return [];
    const role = ROLES.includes(r.role as CastRole) ? (r.role as CastRole) : 'host';
    const aliases = Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map((a) => a.trim()) : [];
    const handle = typeof r.handle === 'string' && r.handle.trim() ? r.handle.trim().replace(/^@/, '') : null;
    return [{ name, role, aliases, handle }];
  });
}

export const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A rough key for how a name sounds, so spellings heard the same way meet: Kicks and Kix, Razmer and
 * rasmr, Saska and Soska. Letters that sound alike are folded together, vowels after the first
 * letter are dropped, and doubled letters are collapsed.
 */
export function soundKey(name: string): string {
  const s = squash(name)
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/q/g, 'k')
    .replace(/z/g, 's')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k');
  if (!s) return '';
  return (s[0]! + s.slice(1).replace(/[aeiouyhw]/g, '')).replace(/(.)\1+/g, '$1');
}

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/**
 * The same name, or one the captions could have made of it. Short names have to match closely.
 * `minKey` is how short a sound key may be and still count: 3 by default, lower only when matching
 * against a short list the show wrote itself (its cast), where "Kix" and "Kicks" cannot be confused
 * with anyone else.
 */
export function sameName(a: string, b: string, minKey = 3): boolean {
  const x = squash(a);
  const y = squash(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const kx = soundKey(a);
  const ky = soundKey(b);
  if (kx.length >= minKey && kx === ky) return true;
  const shorter = Math.min(x.length, y.length);
  if (shorter < 5) return false;
  return editDistance(x, y) <= (shorter >= 8 ? 2 : 1);
}

/** A word that closes a sentence: it ends in an ellipsis, or in a full stop after more than an initial or a title ("J.", "Dr."). */
const endsSentence = (word: string) => /(?:\.{2,}|…)$/.test(word) || /^[\p{L}'’-]{4,}\.$/u.test(word);

/**
 * Runs of capitalised words in the title and description: the names a show writes down, and more.
 * A run stays on one line and inside one sentence, so a name that ends a line or a sentence is not
 * joined to whatever starts the next ("...my interview with GoodAlexander..." above "TIMESTAMPS:").
 */
export function writtenNames(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const handle of text.matchAll(/(?:x|twitter)\.com\/([A-Za-z0-9_]{2,15})/g)) out.add(handle[1]!);
    for (const handle of text.matchAll(/@([A-Za-z0-9_]{2,15})/g)) out.add(handle[1]!);
    for (const run of text.matchAll(/[A-Z][\p{L}'’.…-]*(?:[ \t]+[A-Z][\p{L}'’.…-]*){0,3}/gu)) {
      const stretches: string[][] = [[]];
      for (const raw of run[0].split(/[ \t]+/)) {
        const word = raw.replace(/[’']s$/, '').replace(/[.'’…-]+$/, '');
        if (word) stretches[stretches.length - 1]!.push(word);
        if (endsSentence(raw)) stretches.push([]);
      }
      // Every stretch of one to three words, since a run often starts or ends with a word that is not part of the name.
      for (const words of stretches)
        for (let i = 0; i < words.length; i++)
          for (let n = 1; n <= 3 && i + n <= words.length; n++) out.add(words.slice(i, i + n).join(' '));
    }
  }
  return [...out].filter((n) => squash(n).length >= 2);
}

export type Resolved =
  | { kind: 'none' }
  /** The show's own voice: the call is the show's. */
  | { kind: 'show' }
  | { kind: 'cast'; member: CastMember }
  /** Written in the title or description, spelled as written there. */
  | { kind: 'written'; name: string }
  /** Only in the captions: kept only when it is someone already known. */
  | { kind: 'heard'; name: string };

/**
 * Settle a speaker name from the model against the show's cast, the show's own name, and the names
 * written in the episode's title and description.
 */
export function resolveSpeaker(
  raw: string | null | undefined,
  show: { name: string; cast: CastMember[]; title: string | null; description: string | null },
): Resolved {
  const name = raw?.trim().replace(/^@/, '');
  if (!name) return { kind: 'none' };
  // A podcast transcript's voice labels are not people.
  if (/^speaker\s*\d+$/i.test(name) || /^(host|guest|unknown|narrator)$/i.test(name)) return { kind: 'none' };
  const key = squash(name);
  if (key.length < 2) return { kind: 'none' };

  const spellings = (m: CastMember) => [m.name, ...m.aliases, ...(m.handle ? [m.handle] : [])];
  const castHit = show.cast.find((m) => spellings(m).some((s) => squash(s) === key)) ?? show.cast.find((m) => spellings(m).some((s) => sameName(s, name, 2)));
  if (castHit) return castHit.role === 'show' ? { kind: 'show' } : { kind: 'cast', member: castHit };

  // With no cast, or a name the cast does not cover, the show's own name still means the show.
  const host = squash(show.name);
  if (
    show.cast.every((m) => m.role !== 'show') &&
    host.length >= 2 &&
    ((key.length >= 3 && host.includes(key)) || (host.length >= 3 && key.includes(host)) || sameName(show.name, name))
  )
    return { kind: 'show' };

  const written = writtenNames(show.title, show.description);
  const exact = written.find((w) => squash(w) === key);
  if (exact) return { kind: 'written', name: widen(name, written) };
  const close = written.filter((w) => w.split(/\s+/).length === name.split(/\s+/).length && sameName(w, name));
  if (close.length > 0) return { kind: 'written', name: widen(close.sort((a, b) => editDistance(squash(a), key) - editDistance(squash(b), key))[0]!, written) };
  return { kind: 'heard', name };
}

/** "Soska", when the description says "Kyle Soska" and no other Soska, becomes the full name. */
function widen(name: string, written: string[]): string {
  if (/\s/.test(name)) return name;
  const key = squash(name);
  const fuller = new Set(
    written.filter(
      (w) =>
        w.split(/\s+/).length === 2 &&
        w.split(/\s+/).some((part) => squash(part) === key) &&
        /^[A-Z][a-z]/.test(w) &&
        // A word in capitals beside a name written in mixed case is a heading or a label, not a surname.
        w.split(/\s+/).every((part) => /\p{Ll}/u.test(part)),
    ),
  );
  return fuller.size === 1 ? [...fuller][0]! : name;
}

/**
 * The episode description as the model is shown it: links shortened to where they go, and cut to a
 * length that keeps the summary, the chapters and the "follow" lines without the sponsor tail.
 */
export function cleanDescription(text: string | null | undefined, max = 2500): string | null {
  if (!text) return null;
  const out = text
    .replace(/https?:\/\/(?:www\.)?/g, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => !/^#\S+(\s+#\S+)*$/.test(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!out) return null;
  return out.length > max ? `${out.slice(0, max).replace(/\s+\S*$/, '')} …` : out;
}

/** The cast as the model reads it, one person a line. */
export function renderCast(cast: CastMember[]): string | null {
  if (cast.length === 0) return null;
  const role = (m: CastMember) => (m.role === 'show' ? 'the host; this is their show' : m.role === 'host' ? 'co-host' : 'recurring guest');
  return cast
    .map((m) => {
      const parts = [`- ${m.name}: ${role(m)}`];
      if (m.handle) parts.push(`X @${m.handle}`);
      if (m.aliases.length > 0) parts.push(`also written or heard as ${m.aliases.join(', ')}`);
      return parts.join('; ');
    })
    .join('\n');
}
