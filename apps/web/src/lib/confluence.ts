import "server-only";
import { context } from "./byline";
import { disagrees } from "./confluence-math";
import { query } from "./db";
import { feed, type SignalRow } from "./queries";
import type { AssetConfluence, AssetSides, Confluence, ConfluenceOverview, ConfluencePerson } from "./types";
import { shown } from "./visibility";

/**
 * Confluence: who is on which side of an asset. One definition for the whole app, so the feed, the
 * home module, Markets, the brief and the research desk all count the same people the same way.
 *
 * - People, not posts: someone who posts five times counts once.
 * - One person across their accounts (see whoKey).
 * - Each person stands where their latest call or take in the window puts them. A tracked wallet
 *   stands where its open position is, however long ago it was opened; a closed one does not count.
 * - Muted sources, and those the viewer hid, are left out, like everywhere else: every function
 *   takes the viewer's hidden source ids.
 */

/**
 * One person, whatever accounts they are heard through: rasmr's X account and rasmr's show, or a
 * trader's wallet and their X account, share a name, and a guest linked to an X account we follow
 * (Nic Carter, who posts as "lil nic") goes by that account's. A one-person show's own voice is
 * its host, by the name its cast gives them (Easy | Not So Easy Money is Easy). Names with no
 * letters fall back to the source. Written for signals `s`, their source `src` and speaker `p`.
 */
export const whoKey = (s = "s", src = "src", p = "p") => `coalesce(nullif(lower(regexp_replace(coalesce(
    (select x.name from sources x where x.id::text = ${p}.meta->>'sameAsSourceId'),
    ${p}.name,
    (select c->>'name' from jsonb_array_elements(case when jsonb_typeof(${src}.meta->'cast') = 'array' then ${src}.meta->'cast' else '[]'::jsonb end) c
      where ${src}.kind = 'show' and c->>'role' = 'show' limit 1),
    ${src}.name), '[^a-zA-Z0-9]', '', 'g')), ''), coalesce(${s}.speaker_source_id, ${s}.source_id)::text)`;

/** A week either side of a call counts as the same period. */
export const CONFLUENCE_DAYS = 7;
const CALL_SHOWN = 24;
const DAY = 86_400_000;

function toPerson(r: SignalRow): ConfluencePerson {
  return {
    id: r.speaker_id ?? r.source_id,
    who: r.speaker_name ?? r.source_name,
    whoAvatar: r.speaker_name ? r.speaker_avatar : r.avatar_url,
    name: r.source_name,
    avatar: r.avatar_url,
    context: context(r),
    side: r.direction === "short" ? "short" : "long",
    kind: r.type === "take" ? "take" : "call",
    trade: r.origin === "trade",
    leverage: r.leverage,
    calledAt: new Date(r.called_at).toISOString(),
    signalId: r.id,
    headline: r.headline ?? r.thesis,
    returnPct: r.return_pct,
    outcome: r.outcome,
  };
}

/** The signals behind a list of people, as people, in the order asked for. */
async function people(ids: string[]): Promise<Map<string, ConfluencePerson>> {
  const out = new Map<string, ConfluencePerson>();
  // feed() reads at most 150 ids at a time.
  for (let i = 0; i < ids.length; i += 150) for (const r of await feed({ ids: ids.slice(i, i + 150) })) out.set(r.id, toPerson(r));
  return out;
}

/**
 * Who else took the same side of the same asset around one call: calls, takes and Hyperliquid
 * positions within a week either side of it (never past now), one entry per person, nearest in
 * time first.
 */
export async function callConfluence(row: SignalRow, hidden: string[]): Promise<Confluence | null> {
  if (!row.asset_id || (row.direction !== "long" && row.direction !== "short")) return null;
  const picks = await query<{ id: string; total: number }>(
    `select id, count(*) over ()::int as total from (
       select distinct on (${whoKey()}) s.id, s.called_at
         from signals s
         join sources src on src.id = s.source_id
         left join sources p on p.id = s.speaker_source_id
        where s.status = 'active' and s.asset_id = $2 and s.direction = $3
          and coalesce(s.speaker_source_id, s.source_id) <> $4
          and ${whoKey()} <> (select ${whoKey("me", "msrc", "mp")} from signals me join sources msrc on msrc.id = me.source_id
                                left join sources mp on mp.id = me.speaker_source_id where me.id = $6)
          and s.called_at >= $5::timestamptz - interval '${CONFLUENCE_DAYS} days'
          and s.called_at <= least(now(), $5::timestamptz + interval '${CONFLUENCE_DAYS} days')
          and ${shown(1)}
        order by ${whoKey()}, abs(extract(epoch from s.called_at - $5::timestamptz))
     ) x
     order by abs(extract(epoch from called_at - $5::timestamptz)) limit ${CALL_SHOWN}`,
    [hidden, row.asset_id, row.direction, row.speaker_id ?? row.source_id, row.called_at, row.id],
  );
  if (picks.length === 0) return { people: [], total: 0, days: CONFLUENCE_DAYS };
  const found = await people(picks.map((p) => p.id));
  const list = picks.flatMap((p) => found.get(p.id) ?? []);
  return { people: list, total: picks[0]?.total ?? list.length, days: CONFLUENCE_DAYS };
}

/** Where one person stands on one asset. */
interface Stand {
  asset_id: string;
  who: string;
  direction: "long" | "short";
  /** The signal that puts them there: their latest on that side. */
  id: string;
  last_at: string;
  /** When they first took this side in the window. */
  first_at: string;
  /** They said it (a call or take), as opposed to only holding it in a tracked wallet. */
  said: boolean;
  trade: boolean;
}

/**
 * Every person's stand on every asset (or on the given ones) over the `hours` up to now, or up to
 * `until` for a window in the past (a day's brief). Looking back, which wallet positions were open
 * then is not known, so a wallet counts when it opened its position inside the window.
 */
async function standings(hidden: string[], hours: number, assetIds?: string[], until?: Date): Promise<Stand[]> {
  return query<Stand>(
    `with sided as (
       select s.asset_id, ${whoKey()} as who, s.direction, s.id, s.called_at, s.origin
         from signals s
         join sources src on src.id = s.source_id
         left join sources p on p.id = s.speaker_source_id
        where s.status = 'active' and s.asset_id is not null and s.direction in ('long', 'short') and ${shown(1)}
          and ((s.called_at > coalesce($4::timestamptz, now()) - $2 * interval '1 hour' and s.called_at <= coalesce($4::timestamptz, now())
                and (s.origin = 'extracted' or $4::timestamptz is not null))
               or ($4::timestamptz is null and s.origin = 'trade' and s.outcome = 'open'))
          and ($3::uuid[] is null or s.asset_id = any($3::uuid[]))
     ), per_side as (
       select asset_id, who, direction, max(called_at) as last_at, min(called_at) as first_at, count(*) as n,
              (array_agg(id order by called_at desc, id))[1] as id,
              bool_or(origin = 'extracted') as said, bool_or(origin = 'trade') as trade
         from sided group by asset_id, who, direction
     )
     -- One side per person: where their money is if a tracked wallet is open, else their latest word.
     -- A tie (an episode's calls share one time, and a show's unnamed hosts can argue both sides in
     -- it) goes to the side said more often, then to a fixed order, so the answer never flips.
     select distinct on (asset_id, who) asset_id, who, direction, id, last_at, first_at, said, trade
       from per_side order by asset_id, who, trade desc, last_at desc, n desc, direction`,
    [hidden, hours, assetIds?.length ? assetIds : null, until ? until.toISOString() : null],
  );
}

/** People on each side of each asset over the last `hours`: the numbers alone, for tables. */
export async function confluenceCounts(hidden: string[], hours: number, assetIds?: string[]): Promise<Map<string, { longs: number; shorts: number }>> {
  const out = new Map<string, { longs: number; shorts: number }>();
  for (const s of await standings(hidden, hours, assetIds)) {
    const c = out.get(s.asset_id) ?? { longs: 0, shorts: 0 };
    if (s.direction === "long") c.longs++;
    else c.shorts++;
    out.set(s.asset_id, c);
  }
  return out;
}

/**
 * Every stand over the last `hours` as (asset, person, side), for rolling people up across assets:
 * a sector's people are the different people standing on any of its coins.
 */
export async function confluenceStands(hidden: string[], hours: number): Promise<{ assetId: string; who: string; direction: "long" | "short" }[]> {
  return (await standings(hidden, hours)).map((s) => ({ assetId: s.asset_id, who: s.who, direction: s.direction }));
}

export type ConfluenceRank = "strongest" | "split" | "forming";

/**
 * The assets with the most confluence over the last `hours`, each with its counts, how talk and
 * tracked money split, and the latest few faces on each side.
 * - strongest: most people on one side.
 * - forming: most people who took a side in the last 24 hours.
 * - split: the most evenly divided, among assets with people on both sides.
 */
export async function confluenceBoard(
  hidden: string[],
  opts: { hours: number; limit: number; faces?: number; rank?: ConfluenceRank; assetIds?: string[]; until?: Date },
): Promise<AssetConfluence[]> {
  const now = opts.until?.getTime() ?? Date.now();
  const faces = opts.faces ?? 5;
  const stands = await standings(hidden, opts.hours, opts.assetIds, opts.until);
  const byAsset = new Map<string, Stand[]>();
  for (const s of stands) byAsset.set(s.asset_id, [...(byAsset.get(s.asset_id) ?? []), s]);

  const at = (iso: string) => new Date(iso).getTime();
  const summary = [...byAsset.entries()].map(([assetId, list]) => {
    const on = (d: "long" | "short") => list.filter((s) => s.direction === d).sort((a, b) => at(b.last_at) - at(a.last_at));
    const long = on("long");
    const short = on("short");
    // Joined: took this side within the day. A wallet's position counts from when it was opened.
    const joined = (side: Stand[]) => side.filter((s) => now - at(s.first_at) <= DAY).length;
    return {
      assetId,
      long,
      short,
      joined: { long: joined(long), short: joined(short) },
      fresh: list.some((s) => now - at(s.first_at) <= 3_600_000),
      lastAt: new Date(Math.max(...list.map((s) => at(s.last_at)))).toISOString(),
      said: { long: long.filter((s) => s.said).length, short: short.filter((s) => s.said).length },
    };
  });

  const rank = opts.rank ?? "strongest";
  const strength = (a: (typeof summary)[number]) => Math.max(a.long.length, a.short.length);
  const total = (a: (typeof summary)[number]) => a.long.length + a.short.length;
  const ranked = summary
    .filter((a) => (rank === "split" ? a.long.length > 0 && a.short.length > 0 : rank === "forming" ? a.joined.long + a.joined.short > 0 : true))
    .sort((a, b) =>
      rank === "forming"
        ? b.joined.long + b.joined.short - (a.joined.long + a.joined.short) || strength(b) - strength(a)
        : rank === "split"
          ? Math.min(b.long.length, b.short.length) - Math.min(a.long.length, a.short.length) || total(b) - total(a)
          : strength(b) - strength(a) || total(b) - total(a) || at(b.lastAt) - at(a.lastAt),
    )
    .slice(0, opts.limit);
  if (ranked.length === 0) return [];

  const ids = ranked.map((a) => a.assetId);
  const [meta, money, found] = await Promise.all([
    query<{ id: string; symbol: string; name: string; image_url: string | null; coingecko_id: string | null }>(
      `select id, symbol, name, image_url, coingecko_id from assets where id = any($1::uuid[])`,
      [ids],
    ),
    query<{ asset_id: string; direction: string; usd: number; wallets: number }>(
      `select s.asset_id, s.direction, coalesce(sum(s.size_usd), 0)::float8 as usd, count(distinct s.source_id)::int as wallets
         from signals s join sources src on src.id = s.source_id
        where s.origin = 'trade' and s.outcome = 'open' and s.status = 'active' and s.asset_id = any($2::uuid[]) and ${shown(1, "src", null)}
        group by s.asset_id, s.direction`,
      [hidden, ids],
    ),
    faces > 0 ? people(ranked.flatMap((a) => [...a.long.slice(0, faces), ...a.short.slice(0, faces)].map((s) => s.id))) : Promise.resolve(new Map<string, ConfluencePerson>()),
  ]);
  const metaOf = new Map(meta.map((m) => [m.id, m]));
  return ranked.flatMap((a) => {
    const m = metaOf.get(a.assetId);
    if (!m) return [];
    const usd = (d: string) => money.find((r) => r.asset_id === a.assetId && r.direction === d);
    const face = (side: Stand[], d: "long" | "short") => side.slice(0, faces).flatMap((s) => (found.get(s.id) ? [{ ...found.get(s.id)!, side: d }] : []));
    return [
      {
        assetId: a.assetId,
        symbol: m.symbol,
        name: m.name,
        image: m.image_url,
        coin: m.coingecko_id,
        longs: a.long.length,
        shorts: a.short.length,
        joined: a.joined,
        fresh: a.fresh,
        lastAt: a.lastAt,
        said: a.said,
        money: { long: usd("long")?.usd ?? 0, short: usd("short")?.usd ?? 0, wallets: (usd("long")?.wallets ?? 0) + (usd("short")?.wallets ?? 0) },
        faces: { long: face(a.long, "long"), short: face(a.short, "short") },
      },
    ];
  });
}

/** Confluence across every asset: the totals, the strongest, and where talk meets tracked money. */
export async function confluenceOverview(hidden: string[], hours: number): Promise<ConfluenceOverview> {
  const [stands, held] = await Promise.all([
    standings(hidden, hours),
    query<{ asset_id: string }>(
      `select distinct s.asset_id from signals s join sources src on src.id = s.source_id
        where s.origin = 'trade' and s.outcome = 'open' and s.status = 'active' and s.asset_id is not null and ${shown(1, "src", null)}`,
      [hidden],
    ),
  ]);
  const [strongest, withMoney] = await Promise.all([
    confluenceBoard(hidden, { hours, limit: 6, faces: 5 }),
    held.length > 0 ? confluenceBoard(hidden, { hours, limit: 30, faces: 0, assetIds: held.map((h) => h.asset_id) }) : Promise.resolve([]),
  ]);
  const size = (a: AssetConfluence) => a.money.long + a.money.short;
  return {
    hours,
    totals: {
      longs: stands.filter((s) => s.direction === "long").length,
      shorts: stands.filter((s) => s.direction === "short").length,
      people: new Set(stands.map((s) => s.who)).size,
      assets: new Set(stands.map((s) => s.asset_id)).size,
    },
    strongest,
    money: withMoney
      .filter((a) => a.said.long + a.said.short > 0 && size(a) > 0)
      .sort((a, b) => Number(disagrees(b)) - Number(disagrees(a)) || size(b) - size(a))
      .slice(0, 6),
  };
}

const SIDES_SHOWN = 40;

/** Everyone on each side of one asset over the last `hours`, latest first. */
export async function assetSides(hidden: string[], assetId: string, hours: number): Promise<AssetSides> {
  const stands = (await standings(hidden, hours, [assetId])).sort((a, b) => new Date(b.last_at).getTime() - new Date(a.last_at).getTime());
  const found = await people(stands.map((s) => s.id));
  const side = (d: "long" | "short") =>
    stands
      .filter((s) => s.direction === d)
      .slice(0, SIDES_SHOWN)
      .flatMap((s) => (found.get(s.id) ? [{ ...found.get(s.id)!, side: d }] : []));
  return { long: side("long"), short: side("short"), hours };
}
