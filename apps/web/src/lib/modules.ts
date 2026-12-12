import "server-only";
import { cacheLife } from "next/cache";
import { chargeQuick } from "@app/core";
import { fearGreedIndex, globalMarket, history, marketCapHistory, insights, markets, movers, news, ohlc, sectors, solanaTrendingPools, trendingCoins, type Market } from "./cg";
import { getDb, query } from "./db";
import { feed, marks, overview, signal, sourceStats, trackedAssets, type FeedFilter, type SignalRow } from "./queries";
import { findPair } from "./pairs";
import { hiddenSources, shown } from "./visibility";
import type { Confluence, FeedItem, Position, WatchRow } from "./types";

const DAY = 86_400_000;

function context(row: SignalRow): string {
  // On a show the byline is the show, and this says who spoke: a host by name, a guest marked as
  // one, and the hosts together when the captions do not tell which voice it was.
  if (row.source_kind === "show") {
    if (row.speaker_name) return row.speaker_role === "host" ? row.speaker_name : `${row.speaker_name}, guest`;
    return row.show_solo ? "Host" : "Hosts";
  }
  if (row.source_kind === "x_account") return row.handle ? `@${row.handle}` : "X";
  if (row.source_kind === "trader") return row.handle ? `@${row.handle} · Hyperliquid` : "Hyperliquid";
  return "Newsletter";
}

/**
 * A take has no time frame of its own, so it is followed for a fixed week: its figure is the move
 * of what it is about in the 7 days after it, and stops there. It is never scored.
 */
export const TAKE_WINDOW_DAYS = 7;

/** An X post as the app shows it: whole, with its links, pictures and the post it quotes. */
function xPost(row: SignalRow): FeedItem["post"] {
  if (row.platform !== "x") return null;
  return {
    text: row.item_long_text ?? row.item_text,
    entities: row.item_entities ?? null,
    name: row.source_name,
    handle: row.handle,
    url: row.item_url,
    at: new Date(row.item_published_at ?? row.called_at).toISOString(),
    avatar: row.avatar_url,
    media: (row.item_media ?? []).filter((m): m is { type?: string; url: string; alt?: string | null } => typeof m.url === "string").map((m) => ({ type: m.type ?? "photo", url: m.url, alt: m.alt ?? null })),
    quoted: row.item_quoted?.id
      ? {
          text: row.item_quoted.note_tweet?.text ?? row.item_quoted.text ?? "",
          entities: row.item_quoted.note_tweet?.entities ?? row.item_quoted.entities ?? null,
          url: `https://x.com/i/status/${row.item_quoted.id}`,
        }
      : null,
  };
}

/** A price return as the return on margin: times the leverage, floored at the whole margin lost. */
function levered(ret: number | null, leverage: number | null): number | null {
  if (ret === null) return null;
  return leverage && leverage > 1 ? Math.max(-100, ret * leverage) : ret;
}

/** Evenly thin a series down to at most `max` points, always keeping the last one. */
function thin(values: number[], max: number): number[] {
  if (values.length <= max) return values;
  const step = (values.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => values[Math.round(i * step)]!);
}

/**
 * Feed rows with each call's price path from the moment it was made to now. History is fetched
 * once per asset (cached), sized to that asset's oldest call, then sliced per call.
 */
export async function feedItems(filter: FeedFilter, limit: number, extra: { asset?: string; source?: string; ids?: string[] } = {}): Promise<FeedItem[]> {
  const fetched = await feed({ filter, limit, ...extra });
  // Positions that were already open when tracking began live in the positions module, not the main feed.
  const rows = filter === "all" && !extra.asset && !extra.source && !extra.ids ? fetched.filter((r) => !(r.origin === "trade" && r.preexisting)) : fetched;
  const now = Date.now();
  const oldest = new Map<string, number>();
  for (const r of rows) {
    if (!r.coingecko_id || !r.entry_price) continue;
    const start = new Date(r.entry_granularity === "stated" && r.resolved_at === null ? r.called_at : r.called_at).getTime();
    oldest.set(r.coingecko_id, Math.min(oldest.get(r.coingecko_id) ?? now, start));
  }
  const ids = [...oldest.keys()];
  // A take about the market as a whole (no coin) is followed against total crypto market cap.
  const aboutMarket = (r: (typeof rows)[number]) => r.type === "take" && !r.asset_id && !r.asset_text && r.outcome !== "waiting";
  // CoinGecko's market cap chart is hourly for the last day and daily beyond, so recent takes get the hourly one.
  const capDays = (r: (typeof rows)[number]) => {
    const age = (now - new Date(r.called_at).getTime()) / DAY;
    return age < 0.95 ? 1 : age <= 6 ? 7 : age <= 29 ? 30 : 90;
  };
  const capBuckets = [...new Set(rows.filter(aboutMarket).map(capDays))];
  const [series, live, capHistory, global] = await Promise.all([
    Promise.all(
      ids.map((id) => {
        const age = (now - oldest.get(id)!) / DAY;
        // Buckets keep the cache shared between calls of similar age.
        return history(id, age <= 1 ? 1 : age <= 7 ? 7 : age <= 30 ? 30 : age <= 90 ? 90 : 365);
      }),
    ),
    markets(rows.map((r) => r.coingecko_id).filter((id): id is string => id !== null)),
    Promise.all(capBuckets.map((d) => marketCapHistory(d))).then((all) => new Map(capBuckets.map((d, i) => [d, all[i]!]))),
    rows.some(aboutMarket) ? globalMarket() : Promise.resolve(null),
  ]);
  const byAsset = new Map(ids.map((id, i) => [id, series[i]!]));
  const liveById = new Map<string, Market>(live.map((m) => [m.id, m]));

  return rows.map((r) => {
    const isTrade = r.origin === "trade";
    // An open call is shown at the live price, so the figure agrees with "now" between marks.
    const priceReturn =
      r.outcome === "open" && r.entry_price && liveById.get(r.coingecko_id ?? "")?.current_price && (r.direction === "long" || r.direction === "short")
        ? (r.direction === "short" ? -1 : 1) * (liveById.get(r.coingecko_id!)!.current_price! / r.entry_price - 1) * 100
        : r.return_pct;
    const market = r.coingecko_id ? liveById.get(r.coingecko_id) : undefined;
    let track: number[] = [];
    let benchmark: FeedItem["benchmark"] = null;
    const from = Math.floor(new Date(r.called_at).getTime() / 1000);
    const windowEnd = r.type === "take" ? from + TAKE_WINDOW_DAYS * 86400 : null;
    // A take whose week is over is frozen at the end of it, like a call that reached its horizon.
    const frozen = windowEnd !== null && now / 1000 >= windowEnd;
    const until = r.resolved_at ? Math.floor(new Date(r.resolved_at).getTime() / 1000) : frozen ? windowEnd! : Infinity;
    // A position opened before tracking began has no known start, so it gets no since-call chart.
    // Takes are tracked too: not scored, but the asset's move since the take is worth seeing.
    if (r.coingecko_id && r.entry_price && r.outcome !== "waiting" && !(isTrade && r.preexisting)) {
      const points = (byAsset.get(r.coingecko_id) ?? []).filter((p) => p.time >= from && p.time <= until).map((p) => p.value);
      // Hourly history lags, and a call made minutes ago has no point after it yet: the path
      // always starts at the entry and, while open, ends at the live price, so it agrees with "now".
      const last = r.resolved_at === null && !frozen ? market?.current_price : undefined;
      // Trades are quoted on Hyperliquid; the chart shows the asset's market price since then.
      const path = isTrade && points.length > 1 ? points : [r.entry_price, ...points];
      track = thin(last ? [...path, last] : path, 44);
    } else if (aboutMarket(r)) {
      const cap = capHistory.get(capDays(r)) ?? [];
      const points = cap.filter((p) => p.time >= from && p.time <= until).map((p) => p.value);
      // The market cap at the take is the last point at or before it.
      const start = [...cap].reverse().find((p) => p.time <= from)?.value ?? points[0];
      if (start) {
        track = thin([start, ...points, ...(global?.marketCap && !frozen ? [global.marketCap] : [])], 44);
        benchmark = "market";
      }
    }
    return {
      id: r.id,
      itemId: r.item_id,
      // A wallet position is a call like any other; its source (sourceKind "trader") says it is a real Hyperliquid position.
      kind: isTrade ? "call" : r.type,
      direction: r.direction,
      thesis: r.thesis,
      headline: r.headline,
      leverage: r.leverage,
      calledAt: new Date(r.called_at).toISOString(),
      timeEstimated: r.time_estimated === true,
      entry: r.entry_price,
      wants: r.outcome === "waiting" ? r.stated_entry : null,
      now: market?.current_price ?? null,
      // A leveraged call is shown as the return on the margin put up: the price move times the
      // leverage, and never worse than the whole margin (-100%).
      returnPct: levered(priceReturn, r.leverage),
      priceReturnPct: priceReturn,
      sizeUsd: r.size_usd,
      outcome: r.outcome,
      horizonSeconds: r.horizon_seconds,
      symbol: r.symbol ?? r.asset_text,
      ticker: r.asset_text,
      pairWith: r.pair_with,
      assetId: r.asset_id,
      assetImage: r.image_url,
      who: r.speaker_name ?? r.source_name,
      whoId: r.speaker_id ?? r.source_id,
      avatar: r.speaker_name ? r.speaker_avatar : r.avatar_url,
      from: { id: r.source_id, name: r.source_name, avatar: r.avatar_url },
      context: context(r),
      speaker: r.speaker_id && r.speaker_name ? { id: r.speaker_id, name: r.speaker_name, avatar: r.speaker_avatar } : null,
      sourceKind: r.source_kind,
      platform: r.platform,
      track,
      movePct: track.length > 1 && (r.entry_price || benchmark) ? (track[track.length - 1]! / (benchmark ? track[0]! : r.entry_price!) - 1) * 100 : null,
      benchmark,
      // Sent with the row, not fetched on opening, so the post is there the moment a call opens.
      post: xPost(r),
      read: r.platform === "x" && r.item_analysis ? r.item_analysis : null,
      windowEndsAt: windowEnd === null ? null : new Date(windowEnd * 1000).toISOString(),
      importance: r.importance,
      conviction: r.conviction,
      quote: r.source_kind === "x_account" || isTrade ? null : r.quote,
      sourceUrl:
        r.item_url && r.platform === "youtube" && r.timestamp_seconds
          ? `${r.item_url}&t=${Math.floor(r.timestamp_seconds)}s`
          : (r.item_url ?? (r.platform === "hyperliquid" && r.source_external_id ? `https://app.hyperliquid.xyz/explorer/address/${r.source_external_id}` : null)),
      assetName: r.asset_name,
      timeframe: r.timeframe_label,
    };
  });
}

/**
 * Watchlist rows. With no list of its own it shows the assets the feed talks about most; once the
 * owner edits it, it shows exactly the assets they chose, in their order.
 */
/**
 * The watchlist before anyone edits it: the majors, the coins this desk follows most, gold, and two
 * tokenized stocks (xStocks, which trade on Solana). CoinGecko ids, in display order.
 */
const DEFAULT_WATCHLIST = ["bitcoin", "ethereum", "solana", "hyperliquid", "zcash", "venice-token", "lighter", "pax-gold", "nvidia-xstock", "spacex-xstocks"];

/** The default watchlist as asset ids, adding any coin that is not an asset yet. */
async function defaultWatchlist(): Promise<string[]> {
  const rows = await query<{ id: string; coingecko_id: string }>("select id, coingecko_id from assets where coingecko_id = any($1::text[])", [DEFAULT_WATCHLIST]);
  const byCg = new Map(rows.map((r) => [r.coingecko_id, r.id]));
  const missing = DEFAULT_WATCHLIST.filter((cg) => !byCg.has(cg));
  if (missing.length > 0) {
    for (const m of await markets(missing)) byCg.set(m.id, await ensureAsset({ id: m.id, symbol: m.symbol, name: m.name, thumb: m.image ?? null }, m.id.includes("xstock") ? "stock" : "crypto"));
  }
  return DEFAULT_WATCHLIST.map((cg) => byCg.get(cg)).filter((id): id is string => id !== undefined);
}

export async function watchlist(ids?: string[]): Promise<WatchRow[]> {
  const tracked = await trackedAssets(90, 60);
  let assets: { id: string; symbol: string; name: string; coingecko_id: string | null; image_url: string | null; longs: number; shorts: number; signals: number }[];
  if (!ids || ids.length === 0) ids = await defaultWatchlist();
  if (ids.length > 0) {
    const valid = ids.filter((id) => /^[0-9a-f-]{36}$/.test(id)).slice(0, 60);
    const rows = await query<{ id: string; symbol: string; name: string; coingecko_id: string | null; image_url: string | null }>(
      "select id, symbol, name, coingecko_id, image_url from assets where id = any($1::uuid[])",
      [valid],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const counts = new Map(tracked.map((t) => [t.id, t]));
    assets = valid
      .map((id) => byId.get(id))
      .filter((r) => r !== undefined)
      .map((r) => ({ ...r, longs: counts.get(r.id)?.longs ?? 0, shorts: counts.get(r.id)?.shorts ?? 0, signals: counts.get(r.id)?.signals ?? 0 }));
  } else {
    assets = tracked.slice(0, 40);
  }
  const data = await markets(assets.map((a) => a.coingecko_id).filter((id): id is string => id !== null));
  const byCg = new Map(data.map((m) => [m.id, m]));
  return assets.map((a) => {
    const m = a.coingecko_id ? byCg.get(a.coingecko_id) : undefined;
    return {
      id: a.id,
      symbol: a.symbol,
      name: a.name,
      image: m?.image ?? a.image_url,
      price: m?.current_price ?? null,
      change24h: m?.price_change_percentage_24h ?? null,
      change7d: m?.price_change_percentage_7d_in_currency ?? null,
      spark: thin(m?.sparkline_in_7d?.price ?? [], 40),
      longs: a.longs,
      shorts: a.shorts,
      signals: a.signals,
    };
  });
}

/** Make sure a CoinGecko coin exists as an asset, so it can sit in the watchlist and have a profile. */
export async function ensureAsset(coin: { id: string; symbol: string; name: string; thumb: string | null }, assetClass: "crypto" | "stock" = "crypto"): Promise<string> {
  const db = await getDb();
  const found = await db.query<{ id: string }>("select id from assets where coingecko_id = $1", [coin.id]);
  if (found.rows[0]) return found.rows[0].id;
  const made = await db.query<{ id: string }>(
    `insert into assets (asset_class, price_source, coingecko_id, symbol, name, image_url) values ($5, 'cg_coin', $1, $2, $3, $4)
     on conflict (coingecko_id) do update set updated_at = now() returning id`,
    [coin.id, coin.symbol.toUpperCase(), coin.name, coin.thumb, assetClass],
  );
  return made.rows[0]!.id;
}

/** Everything the opened view of a call needs beyond what the feed row already carries. */
/**
 * One person, whatever accounts they are heard through: rasmr's X account and rasmr's show, or a
 * trader's wallet and their X account, share a name, and a guest linked to an X account we follow
 * (Nic Carter, who posts as "lil nic") goes by that account's. A one-person show's own voice is its host, by
 * the name its cast gives them (Easy | Not So Easy Money is Easy). Names with no letters fall back
 * to the source. Written for signals `s`, their source `src` and speaker `p`.
 */
const whoKey = (s = "s", src = "src", p = "p") => `coalesce(nullif(lower(regexp_replace(coalesce(
    (select x.name from sources x where x.id::text = ${p}.meta->>'sameAsSourceId'),
    ${p}.name,
    (select c->>'name' from jsonb_array_elements(case when jsonb_typeof(${src}.meta->'cast') = 'array' then ${src}.meta->'cast' else '[]'::jsonb end) c
      where ${src}.kind = 'show' and c->>'role' = 'show' limit 1),
    ${src}.name), '[^a-zA-Z0-9]', '', 'g')), ''), coalesce(${s}.speaker_source_id, ${s}.source_id)::text)`;

/** A week either side of a call counts as the same period. */
export const CONFLUENCE_DAYS = 7;
const CONFLUENCE_SHOWN = 24;

/**
 * Who else took the same side of the same asset around the same time: calls, takes and Hyperliquid
 * positions within a week either side of this one (never past now), one entry per person, nearest
 * in time first. Muted sources and those the viewer hid are left out, like everywhere else.
 */
async function confluence(row: SignalRow): Promise<Confluence | null> {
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
     order by abs(extract(epoch from called_at - $5::timestamptz)) limit ${CONFLUENCE_SHOWN}`,
    [await hiddenSources(), row.asset_id, row.direction, row.speaker_id ?? row.source_id, row.called_at, row.id],
  );
  if (picks.length === 0) return { people: [], total: 0, days: CONFLUENCE_DAYS };
  const rows = new Map((await feed({ ids: picks.map((p) => p.id) })).map((r) => [r.id, r]));
  const people = picks.flatMap((p) => {
    const r = rows.get(p.id);
    if (!r) return [];
    return [
      {
        id: r.speaker_id ?? r.source_id,
        name: r.source_name,
        avatar: r.avatar_url,
        context: context(r),
        kind: r.type === "take" ? ("take" as const) : ("call" as const),
        trade: r.origin === "trade",
        leverage: r.leverage,
        calledAt: new Date(r.called_at).toISOString(),
      },
    ];
  });
  return { people, total: picks[0]?.total ?? people.length, days: CONFLUENCE_DAYS };
}

export async function signalDetail(id: string) {
  const row = await signal(id);
  if (!row) return null;
  const [checkpoints, together] = await Promise.all([marks(row.id), confluence(row)]);
  const isX = row.source_kind === "x_account";

  return {
    id: row.id,
    confluence: together,
    checkpoints: checkpoints.filter((m) => m.horizon !== "latest").map((m) => ({ horizon: m.horizon, price: m.price, returnPct: m.return_pct })),
    target: row.stated_target,
    stop: row.stated_stop,
    statedEntry: row.stated_entry,
    entryType: row.entry_type,
    entryGranularity: row.entry_granularity,
    conviction: row.conviction,
    resolvedAt: row.resolved_at,
    decidedBy: row.decided_by,
    unscoredReason: row.unscored_reason,
    preexisting: row.preexisting === true,
    exit: row.exit_price,
    realizedPnl: row.realized_pnl_usd,
    title: row.item_title,
    // An X post is only ever shown whole and unmodified, with its author, time and a link back.
    post: xPost(row),
    // Our read of an X post: what it implies, what its chart shows, how it fits the author's earlier calls.
    read: isX && row.item_analysis ? row.item_analysis : null,
  };
}

/**
 * Tracked traders' open positions, at the live CoinGecko price: the return is worked out from the
 * entry and the price now, not the last mark the worker saved, so it moves even between refreshes.
 */
export async function positions(): Promise<Position[]> {
  const rows = await query<Position & { coingecko_id: string | null }>(
    `select s.id, src.id as "sourceId", src.name as trader, src.avatar_url as avatar, s.asset_text as market, s.direction,
            s.leverage::float8 as leverage, s.size_usd::float8 as "sizeUsd", s.entry_price::float8 as entry,
            s.return_pct::float8 as "returnPct", a.coingecko_id
       from signals s join sources src on src.id = s.source_id left join assets a on a.id = s.asset_id
      where s.origin = 'trade' and s.outcome = 'open' and ${shown(1, "src", null)}
      order by s.size_usd desc nulls last limit 30`,
    [await hiddenSources()],
  );
  const live = new Map((await markets([...new Set(rows.map((r) => r.coingecko_id).filter((id): id is string => !!id))]).catch(() => [] as Market[])).map((m) => [m.id, m.current_price]));
  return rows.map(({ coingecko_id, ...r }) => {
    const now = coingecko_id ? live.get(coingecko_id) : null;
    return now && r.entry ? { ...r, returnPct: (r.direction === "short" ? -1 : 1) * (now / r.entry - 1) * 100 } : r;
  });
}

const LEADER_DAYS = [1, 7, 30, 3650];
const LEADER_COUNTS = [1, 3, 5, 10];

/** The best or worst scored calls of a period, ranked by return in the call's own direction. */
export async function leaderboard(side: string, count: number, days: number, leverage = true): Promise<FeedItem[]> {
  const n = LEADER_COUNTS.includes(count) ? count : 3;
  const window = LEADER_DAYS.includes(days) ? days : 7;
  const picks = await query<{ id: string }>(
    `select s.id from signals s
       join sources src on src.id = s.source_id
       left join sources p on p.id = s.speaker_source_id
      where s.status = 'active' and s.type = 'call' and s.entry_price is not null and not coalesce((s.asset_hint->>'preexisting')::boolean, false)
        and s.direction in ('long', 'short') and s.outcome in ('open', 'hit', 'miss')
        and ${shown(2)}
        and s.called_at > now() - $1 * interval '1 day'
      order by s.called_at desc
      limit 150`,
    [window, await hiddenSources()],
  );
  if (picks.length === 0) return [];
  // Ranked on the live figure, which is what each row shows, so it holds between marks too.
  // Without leverage every call is ranked, and shown, on its price return alone, so a 40x position
  // and a call on X compete on the same footing.
  const items = (await feedItems("all", 150, { ids: picks.map((p) => p.id) }))
    .map((i) => (leverage ? i : { ...i, returnPct: i.priceReturnPct ?? i.returnPct }))
    .filter((i) => i.returnPct !== null);
  // A pair trade is one position: its two legs become one entry, ranked on the pair's own result.
  const byPost = new Map<string, FeedItem[]>();
  for (const item of items) byPost.set(item.itemId, [...(byPost.get(item.itemId) ?? []), item]);
  const entries: FeedItem[] = [];
  for (const group of byPost.values()) {
    const pair = group.length > 1 ? findPair(group) : null;
    if (pair && pair.returnPct !== null) {
      entries.push({ ...pair.long, returnPct: pair.returnPct, track: pair.track, entry: 1, now: null, against: { symbol: pair.short.symbol ?? pair.short.ticker ?? "?", image: pair.short.assetImage } });
      entries.push(...group.filter((i) => i.id !== pair.long.id && i.id !== pair.short.id));
    } else entries.push(...group);
  }
  const sign = side === "worst" ? 1 : -1;
  return entries.sort((a, b) => sign * ((a.returnPct ?? 0) - (b.returnPct ?? 0))).slice(0, n);
}

export async function scorecard() {
  const [o, stats] = await Promise.all([overview(), sourceStats()]);
  const leaders = stats
    .filter((s) => s.kind !== "x_account" && s.resolved > 0)
    .sort((a, b) => b.hits / b.resolved - a.hits / a.resolved || b.resolved - a.resolved)
    .slice(0, 6)
    .map((s) => ({ id: s.id, name: s.name, avatar: s.avatar_url, resolved: s.resolved, hitRate: Math.round((s.hits / s.resolved) * 100), avgReturn: s.avg_return }));
  return { open: o.open, resolved: o.resolved, hitRate: o.resolved ? Math.round((o.hits / o.resolved) * 100) : null, leaders };
}

async function hyperdash<T>(operation: string, credits: number, path: string): Promise<T | null> {
  const key = process.env.HYPERDASH_API_KEY;
  if (!key) return null;
  if (await chargeQuick(await getDb(), "hyperdash", operation, credits, {}, { path, from: "web" })) return null;
  const res = await fetch(`https://data.hyperdash.com${path}`, { headers: { authorization: `Bearer ${key}` } });
  return res.ok ? ((await res.json()) as T) : null;
}

export async function etfFlows(asset: string): Promise<{ asset: string; days: { date: string; flow: number }[]; week: number; source: string | null }> {
  "use cache";
  cacheLife("hours");
  const symbol = ["BTC", "ETH", "SOL"].includes(asset) ? asset : "BTC";
  const data = await hyperdash<{ data?: { date: string; source: string; flow_usd: string | null }[] }>("etf_flows", 20, `/v1/network/etf-flows/${symbol}?limit=2000`);
  const rows = data?.data ?? [];
  // Several sources report the same flows; use one so nothing is counted twice.
  const sources = new Set(rows.map((r) => r.source));
  const source = ["farside", "sosovalue", "issuer"].find((s) => sources.has(s)) ?? rows[0]?.source ?? null;
  const byDate = new Map<string, number>();
  for (const r of rows) {
    if (r.source !== source || r.flow_usd === null) continue;
    byDate.set(r.date.slice(0, 10), (byDate.get(r.date.slice(0, 10)) ?? 0) + Number(r.flow_usd));
  }
  const days = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-30).map(([date, flow]) => ({ date, flow }));
  return { asset: symbol, days, week: days.slice(-5).reduce((sum, d) => sum + d.flow, 0), source };
}

export async function funding(): Promise<{ coin: string; apr: number; openInterest: number }[]> {
  "use cache";
  cacheLife({ stale: 600, revalidate: 600, expire: 3600 });
  const data = await hyperdash<{ data?: { coin: string; funding_apr_pct: string; open_interest_usd: string }[] }>("funding", 40, "/v1/markets/funding/latest?sort=abs&min_open_interest_usd=10000000&limit=20");
  return (data?.data ?? []).map((r) => ({ coin: r.coin, apr: Number(r.funding_apr_pct), openInterest: Number(r.open_interest_usd) }));
}

export interface Liquidations {
  total: number;
  longs: number;
  shorts: number;
  markets: { coin: string; longs: number; shorts: number; largest: number; accounts: number }[];
}

/** Liquidations on Hyperliquid over the last 24 hours, by market, traders only. */
export async function liquidations(): Promise<Liquidations | null> {
  "use cache";
  // 40 Hyperdash credits a call: refreshed every 15 minutes to stay inside the daily budget.
  cacheLife({ stale: 900, revalidate: 900, expire: 3600 });
  const data = await hyperdash<{ data?: { coin: string; trader_long_notional: string; trader_short_notional: string; trader_largest_notional: string; trader_accounts: number }[] }>("liquidations", 40, "/v1/liquidations/by-market?limit=30");
  if (!data?.data) return null;
  const rows = data.data.map((r) => ({ coin: r.coin, longs: Number(r.trader_long_notional) || 0, shorts: Number(r.trader_short_notional) || 0, largest: Number(r.trader_largest_notional) || 0, accounts: r.trader_accounts }));
  const sorted = rows.sort((a, b) => b.longs + b.shorts - (a.longs + a.shorts));
  return { total: rows.reduce((s, r) => s + r.longs + r.shorts, 0), longs: rows.reduce((s, r) => s + r.longs, 0), shorts: rows.reduce((s, r) => s + r.shorts, 0), markets: sorted.slice(0, 14) };
}

export async function assetChart(assetId: string, days: number) {
  const rows = await query<{ id: string; symbol: string; name: string; coingecko_id: string | null }>(
    /^[0-9a-f-]{36}$/.test(assetId)
      ? "select id, symbol, name, coingecko_id from assets where id = $1"
      : "select id, symbol, name, coingecko_id from assets where upper(symbol) = upper($1) and coingecko_id is not null limit 1",
    [assetId],
  );
  const asset = rows[0];
  if (!asset?.coingecko_id) return null;
  const [points, calls, live] = await Promise.all([
    ohlc(asset.coingecko_id, days),
    query<{ id: string; sourceId: string; time: number; direction: "long" | "short"; who: string; avatar: string | null }>(
      `select s.id, coalesce(p.id, src.id) as "sourceId", extract(epoch from s.called_at)::int as time, s.direction,
              coalesce(p.name, src.name) as who, case when p.id is null then src.avatar_url else p.avatar_url end as avatar
         from signals s join sources src on src.id = s.source_id left join sources p on p.id = s.speaker_source_id
        where s.asset_id = $1 and s.direction in ('long', 'short') and s.status = 'active'
          and s.called_at > now() - $2 * interval '1 day'
        order by s.called_at`,
      [asset.id, days],
    ),
    markets([asset.coingecko_id]),
  ]);
  return { id: asset.id, symbol: asset.symbol, name: asset.name, points, calls, price: live[0]?.current_price ?? null, change24h: live[0]?.price_change_percentage_24h ?? null };
}

export { fearGreedIndex, globalMarket, insights, movers, news, sectors, solanaTrendingPools, trendingCoins };
