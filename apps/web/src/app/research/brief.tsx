import { Markdown } from "@/components/markdown";
import Link from "next/link";
import { AssetIcon, Empty } from "@/components/ui";
import type { HoldingsBrief } from "@/lib/brief-holdings";
import { storiesOf } from "@/lib/brief-shape";
import { fearGreedIndex, globalMarket, markets } from "@/lib/cg";
import { query } from "@/lib/db";
import { compactUsd, pct, price, tone } from "@/lib/format";
import { feedItems } from "@/lib/modules";
import type { Brief, BriefData } from "@/lib/queries";
import type { FeedItem } from "@/lib/types";
import { hiddenSources, shown } from "@/lib/visibility";
import { DayNav, FluidLine, MoreCalls, Moves, StoryBoard, type StoryView } from "./front";
import { Holdings } from "./parts";

const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const timeLabel = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;
const MAJORS = ["bitcoin", "ethereum", "solana"];
/** An older brief has no card line for its stories: its note's first sentence stands in. */
const firstSentence = (text: string) => text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The brief is written once for everyone, so it can quote sources this reader hid. Its parts are
 * tied to calls by id; a part whose calls all come from hidden sources is left out, and a line of
 * text is left out when it names someone hidden and nobody the reader still follows.
 */
async function hiddenParts(ids: string[]) {
  const hidden = await hiddenSources();
  if (hidden.length === 0) return null;
  const [rows, names] = await Promise.all([
    ids.length
      ? query<{ id: string; who: string; source: string; hidden: boolean }>(
          `select s.id, coalesce(p.name, src.name) as who, src.name as source, not (${shown(2)}) as hidden
             from signals s join sources src on src.id = s.source_id left join sources p on p.id = s.speaker_source_id
            where s.id = any($1::uuid[])`,
          [ids, hidden],
        )
      : Promise.resolve([]),
    query<{ name: string }>(`select name from sources where id = any($1::uuid[])`, [hidden]),
  ]);
  const ids_ = new Set(rows.filter((r) => r.hidden).map((r) => r.id));
  // Names as the brief writes them: "Ansem 🐂🀄️" is "Ansem", "jez (equity perps era)" is "jez".
  const clean = (n: string) => n.replace(/\(.*?\)/g, " ").replace(/[^\p{L}\p{N}\s._-]/gu, " ").replace(/\s+/g, " ").trim();
  const pattern = (list: string[]) => {
    const words = [...new Set(list.flatMap((n) => [n.trim(), clean(n)]).filter((n) => n.length >= 2))];
    const re = (ws: string[], flags: string) => (ws.length ? new RegExp(`(^|[^\\p{L}\\p{N}])(${ws.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, flags) : null);
    // Short names ("MP") only match as written, so they do not catch ordinary words.
    const long = re(words.filter((w) => w.length >= 4), "iu");
    const short = re(words.filter((w) => w.length < 4), "u");
    return (text: string) => !!long?.test(text) || !!short?.test(text);
  };
  const hiddenNames = pattern([...names.map((n) => n.name), ...rows.filter((r) => r.hidden).map((r) => r.who)]);
  const shownNames = pattern(rows.filter((r) => !r.hidden).flatMap((r) => [r.who, r.source]));
  return {
    ids: ids_,
    /** Text that names someone hidden and nobody shown. */
    onlyHidden: (text: string | null | undefined) => !!text && hiddenNames(text) && !shownNames(text),
  };
}

/** A long/short meter that fills in from nothing. */
function Meter({ left, right }: { left: number; right: number }) {
  return (
    <span className="mt-1.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-hover">
      {left > 0 ? <span className="grow-in bg-up" style={{ flexGrow: left }} /> : null}
      {right > 0 ? <span className="grow-in bg-down" style={{ flexGrow: right }} /> : null}
    </span>
  );
}

interface PulseCoin {
  id: string;
  symbol: string;
  price: number | null;
  change24h: number | null;
  spark: number[];
}

/**
 * The day's shape at a glance: what sources say against what tracked money does, how the market
 * moved, and the viewer's holdings. Live for today's brief; for an older one, as it stood then.
 */
function Pulse({ data, coins, fear, cap, holdings }: { data: BriefData; coins: PulseCoin[]; fear: { value: number; label: string } | null; cap: number | null; holdings: React.ReactNode }) {
  const s = data.stats;
  const talkLong = s.longs >= s.shorts;
  const talkEven = s.longs === s.shorts;
  const moneyLong = s.traderLongUsd >= s.traderShortUsd;
  // An even split agrees with nothing.
  const agree = !talkEven && talkLong === moneyLong;
  const lean = s.longs + s.shorts > 0 ? Math.round((Math.max(s.longs, s.shorts) / (s.longs + s.shorts)) * 100) : null;
  const moneyShare = s.traderLongUsd + s.traderShortUsd > 0 ? Math.round((Math.max(s.traderLongUsd, s.traderShortUsd) / (s.traderLongUsd + s.traderShortUsd)) * 100) : null;
  return (
    // Beside the headline it is one column; under it (a narrower brief) it spreads into two.
    <aside className={`stagger grid gap-x-8 gap-y-7 self-start rounded-2xl bg-raised/45 p-4 ${coins.length > 0 || fear ? "@[640px]:grid-cols-2 @[940px]:grid-cols-1" : ""}`} style={{ "--section": 1 } as React.CSSProperties}>
      <div>
        {/* Talk against money, said in words: a title with the verdict, then one row for each. */}
        <p className="flex items-baseline justify-between text-[12px]">
          <span className="text-muted">Talk vs money</span>
          <span className={agree ? "text-muted" : "font-medium text-warn"}>{talkEven ? "talk is split" : agree ? "agree" : "disagree"}</span>
        </p>
        <div className="mt-3">
          <p className="flex items-baseline justify-between text-[12.5px]">
            <span className="text-fg/85">Sources</span>
            {lean === null ? (
              <span className="text-faint">no calls</span>
            ) : talkEven ? (
              <span className="num text-muted">even</span>
            ) : (
              <span className={`num ${talkLong ? "text-up" : "text-down"}`}>
                {lean}% {talkLong ? "long" : "short"}
              </span>
            )}
          </p>
          <Meter left={s.longs} right={s.shorts} />
          <p className="num mt-1 text-[10.5px] text-faint">
            {s.longs} long · {s.shorts} short
          </p>
        </div>
        <div className="mt-3">
          <p className="flex items-baseline justify-between text-[12.5px]">
            <span className="text-fg/85">Tracked money</span>
            {moneyShare === null ? (
              <span className="text-faint">none open</span>
            ) : (
              <span className={`num ${moneyLong ? "text-up" : "text-down"}`}>
                {moneyShare}% {moneyLong ? "long" : "short"}
              </span>
            )}
          </p>
          <Meter left={s.traderLongUsd} right={s.traderShortUsd} />
          <p className="num mt-1 text-[10.5px] text-faint">
            {compactUsd(s.traderLongUsd)} long · {compactUsd(s.traderShortUsd)} short
          </p>
        </div>
      </div>

      {coins.length > 0 || fear ? (
      <div>
        {coins.length > 0 || cap !== null ? (
          <p className="text-[12px] text-muted">Market · 24h</p>
        ) : null}
        <ul className="mt-2 flex flex-col gap-1.5 empty:hidden">
          {coins.map((c) => (
            <li key={c.id}>
              <a href={`/coin/${c.id}`} className="row -mx-1.5 grid grid-cols-[42px_minmax(0,1fr)_auto_50px] items-center gap-2.5 rounded-md px-1.5 py-1 text-[12.5px]">
                <span className="font-medium">{c.symbol}</span>
                {c.spark.length > 1 ? <FluidLine data={c.spark} className="h-4" /> : <span />}
                <span className="num text-right text-fg/85">{c.price === null ? "" : price(c.price)}</span>
                <span className={`num text-right ${tone(c.change24h)}`}>{pct(c.change24h)}</span>
              </a>
            </li>
          ))}
        </ul>
        {fear ? (
          <div className="mt-3">
            {/* The bar says it is fear and greed; the reading alone is enough. */}
            <p className="text-[12px]">
              <span className="capitalize text-muted">{fear.label}</span>{" "}
              <span className={`num ${fear.value < 40 ? "text-down" : fear.value > 60 ? "text-up" : ""}`}>{fear.value}</span>
            </p>
            {/* Where today sits between fear and greed, over faint zones: extreme fear, fear, neutral, greed, extreme greed. */}
            <span className="relative mt-2 flex h-1 gap-px">
              {[
                [25, "bg-down/45"],
                [20, "bg-down/20"],
                [10, "bg-hover"],
                [20, "bg-up/20"],
                [25, "bg-up/45"],
              ].map(([w, c], i) => (
                <span key={i} className={`h-full first:rounded-l-full last:rounded-r-full ${c}`} style={{ flexGrow: w as number }} />
              ))}
              <span className="fear-dot absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface" style={{ left: `${fear.value}%`, background: fear.value < 40 ? "var(--down)" : fear.value > 60 ? "var(--up)" : "var(--warn)" }} />
            </span>
          </div>
        ) : null}
      </div>
      ) : null}

      <div className="empty:hidden @[640px]:col-span-2 @[940px]:col-span-1">{holdings}</div>
    </aside>
  );
}

interface Discussed {
  id: string;
  coin: string | null;
  symbol: string;
  image: string | null;
  mentions: number;
  people: number;
  longs: number;
  shorts: number;
  held?: boolean;
}

/**
 * The coins sources talked about most that day, as a ranked list: one bar per coin whose length is
 * how often it came up, split by which way people leaned (long, short, no side), with the counts
 * beside it. Two columns read top to bottom when there is room.
 */
function DiscussedStrip({ coins }: { coins: Discussed[] }) {
  const max = Math.max(1, ...coins.map((c) => c.mentions));
  const rows = Math.ceil(coins.length / 2);
  return (
    <section className="mt-9" style={{ "--section": 2 } as React.CSSProperties}>
      <h2 className="mb-2 text-[13px] font-medium text-muted">Most discussed</h2>
      <ol className="grid gap-x-10 @[760px]:grid-flow-col" style={{ gridTemplateRows: `repeat(${rows}, auto)` }}>
        {coins.map((c, i) => {
          const neutral = Math.max(0, c.mentions - c.longs - c.shorts);
          return (
            <li key={c.id} className={`stagger `} style={{ "--i": i } as React.CSSProperties}>
              <Link
                href={`/asset/${c.id}`}
                title={`${c.mentions} mention${c.mentions === 1 ? "" : "s"} by ${c.people} ${c.people === 1 ? "person" : "people"}: ${c.longs} long, ${c.shorts} short`}
                className="row -mx-2 grid grid-cols-[14px_20px_52px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg px-2 py-[7px]"
              >
                <span className="num text-[11px] text-faint">{i + 1}</span>
                <AssetIcon src={c.image} symbol={c.symbol} size={18} />
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[12.5px] font-medium">{c.symbol}</span>
                  {c.held ? <span title="You hold this in a saved wallet" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" /> : null}
                </span>
                <span className="flex h-1.5 min-w-0 items-center">
                  <span className="grow-x flex h-full origin-left gap-px overflow-hidden rounded-full" style={{ width: `${Math.max(6, (c.mentions / max) * 100)}%` }}>
                    {c.longs > 0 ? <span className="bg-up" style={{ flexGrow: c.longs }} /> : null}
                    {c.shorts > 0 ? <span className="bg-down" style={{ flexGrow: c.shorts }} /> : null}
                    {neutral > 0 ? <span className="bg-faint/50" style={{ flexGrow: neutral }} /> : null}
                  </span>
                </span>
                <span className="num w-6 text-right text-[12px] text-fg/85">{c.mentions}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Column({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-2.5 text-[12.5px] font-medium text-muted">{title}</h3>
      {children}
    </section>
  );
}

async function Report({ data, date, live, holdings, held }: { data: BriefData; date: string; live: boolean; holdings: React.ReactNode; held: Set<string> }) {
  const allStories = storiesOf(data);
  const moves = data.stats.moves ?? null;
  const ids = [...new Set([...data.calls.map((c) => c.id), ...allStories.flatMap((t) => [...t.long_ids, ...t.short_ids, ...t.key_ids]), ...data.positioning.ids, ...(moves ?? []).map((m) => m.id)])];
  const [fetched, hide] = await Promise.all([feedItems("all", 120, { ids }), hiddenParts(ids)]);
  // Calls from sources this reader hid are not shown, here as everywhere else.
  const items = new Map(fetched.filter((i) => !hide?.ids.has(i.id)).map((i) => [i.id, i]));
  let left = 0;
  const keep = <T,>(list: T[], ok: (x: T) => boolean) => {
    const kept = list.filter(ok);
    left += list.length - kept.length;
    return kept;
  };
  // A story stays while any call behind it is shown; one built only on hidden sources goes.
  const stories = keep(allStories, (t) => {
    const its = [...t.key_ids, ...t.long_ids, ...t.short_ids];
    return its.length ? its.some((id) => !hide?.ids.has(id)) : !hide?.onlyHidden(`${t.title} ${t.note}`);
  });
  let bullets = keep(data.bullets ?? [], (b) => !hide?.onlyHidden(b));
  let headline = data.headline;
  if (hide?.onlyHidden(headline) && bullets.length > 0) {
    // The day's headline is about someone hidden: the next most important line leads instead.
    headline = bullets[0]!;
    bullets = bullets.slice(1);
    left += 1;
  }
  const sinceYesterday = hide?.onlyHidden(data.since_yesterday) ? (left++, null) : data.since_yesterday;
  const positioningNote = data.positioning.note && (data.positioning.ids.length ? data.positioning.ids.every((id) => hide?.ids.has(id)) : hide?.onlyHidden(data.positioning.note)) ? (left++, "") : data.positioning.note;
  const pick = (list: string[]) => list.map((id) => items.get(id)).filter((i): i is FeedItem => i !== undefined);

  // Each story's coin: from the calls behind it, so the price line is the coin they are about.
  const storyAsset = (t: (typeof stories)[number]) => {
    if (!t.asset) return null;
    const sym = t.asset.toUpperCase();
    return pick([...t.key_ids, ...t.long_ids, ...t.short_ids]).find((i) => i.symbol?.toUpperCase() === sym || i.ticker?.toUpperCase() === sym) ?? null;
  };
  const assetIds = [...new Set(stories.map(storyAsset).map((i) => i?.assetId).filter((id): id is string => !!id))];
  const coinOf = new Map(
    assetIds.length ? (await query<{ id: string; coingecko_id: string | null }>(`select id, coingecko_id from assets where id = any($1::uuid[])`, [assetIds])).map((r) => [r.id, r.coingecko_id]) : [],
  );
  const storyCoins = stories.map((t) => {
    const i = storyAsset(t);
    return i?.assetId ? (coinOf.get(i.assetId) ?? null) : null;
  });

  // Live prices for today's brief; an older brief shows the market as it was written.
  const snapshot = data.stats.market ?? null;
  const wanted = [...new Set([...MAJORS, ...storyCoins.filter((c): c is string => !!c)])];
  const [liveMarkets, liveFear, liveGlobal] = live
    ? await Promise.all([markets(wanted).catch(() => []), fearGreedIndex().catch(() => null), globalMarket().catch(() => null)])
    : [[], null, null];
  const byCoin = new Map(liveMarkets.map((m) => [m.id, m]));
  const day = (id: string | null) => {
    if (!id) return { change: null as number | null, spark: null as number[] | null, price: null as number | null };
    const m = byCoin.get(id);
    if (m) return { change: m.price_change_percentage_24h, spark: (m.sparkline_in_7d?.price ?? []).slice(-25), price: m.current_price };
    const snap = snapshot?.coins.find((c) => c.id === id);
    return { change: snap?.change24h ?? null, spark: null, price: snap?.price ?? null };
  };
  // Only coins with something to show: an old brief written before market snapshots has none.
  const pulseCoins: PulseCoin[] = wanted
    .map((id) => {
      const d = day(id);
      const symbol = byCoin.get(id)?.symbol.toUpperCase() ?? snapshot?.coins.find((c) => c.id === id)?.symbol ?? id.toUpperCase();
      return { id, symbol, price: d.price, change24h: d.change, spark: d.spark ?? [] };
    })
    .filter((c) => c.change24h !== null)
    .slice(0, 5);

  const views: StoryView[] = stories.map((t, n) => {
    const asset = storyAsset(t);
    const d = day(storyCoins[n] ?? null);
    const keys = pick(t.key_ids.length ? t.key_ids : [...t.long_ids, ...t.short_ids].slice(0, 2));
    return {
      key: `${n}-${t.title}`,
      title: t.title,
      kind: t.kind,
      note: t.note,
      card: t.card ?? firstSentence(t.note),
      asset: t.asset ? { symbol: asset?.symbol ?? t.asset, image: asset?.assetImage ?? null, coin: storyCoins[n] ?? null } : null,
      held: !!storyCoins[n] && held.has(storyCoins[n]!),
      change24h: d.change,
      spark: d.spark,
      longs: pick(t.long_ids),
      shorts: pick(t.short_ids),
      keys,
    };
  });

  // The coins people talked about most in the brief's window, takes included.
  const until = new Date(data.generatedAt);
  const from = new Date(until.getTime() - (data.hours ?? 24) * 3_600_000);
  const discussed = await query<Discussed>(
    `select a.id, a.coingecko_id as coin, a.symbol, a.image_url as image, count(*)::int as mentions,
            count(distinct coalesce(s.speaker_source_id, s.source_id))::int as people,
            count(*) filter (where s.direction = 'long')::int as longs, count(*) filter (where s.direction = 'short')::int as shorts
       from signals s join assets a on a.id = s.asset_id join sources src on src.id = s.source_id
      where s.origin = 'extracted' and s.status = 'active' and ${shown(3, "src", null)} and s.called_at > $1 and s.called_at <= $2
      group by a.id order by count(*) desc, count(distinct coalesce(s.speaker_source_id, s.source_id)) desc limit 10`,
    [from.toISOString(), until.toISOString(), await hiddenSources()],
  ).catch(() => [] as Discussed[]);

  const inStories = new Set(stories.flatMap((t) => [...t.key_ids, ...t.long_ids, ...t.short_ids]));
  const otherCalls = data.calls.filter((c) => !inStories.has(c.id)).map((c) => ({ why: c.why, item: items.get(c.id) })).filter((c): c is { why: string; item: FeedItem } => c.item !== undefined);
  const moneyRows = moves
    ? moves.map((m) => ({ item: items.get(m.id), change: m.change })).filter((r): r is { item: FeedItem; change: string } => r.item !== undefined)
    : pick(data.positioning.ids).map((item) => ({ item, change: "held" }));
  // "Coming up" keeps only dated catalysts: undated watch items mostly repeat the rest of the brief.
  const upcoming = keep(
    data.watch.filter((w): w is { text: string; when: string } => typeof w !== "string" && !!w.when),
    (w) => !hide?.onlyHidden(w.text),
  );
  // A headline stays; the line tying it to someone hidden does not.
  const news = (data.news ?? []).map((n) => (hide?.onlyHidden(n.why) ? { ...n, why: "" } : n));

  return (
    <article key={date} className="day-enter px-5 pb-12 pt-6 @[640px]:px-7">
      {/* The front page: the story on the left, the day's shape on the right. */}
      <div className="grid gap-x-10 gap-y-6 @[940px]:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          <h1 className="max-w-[24ch] text-balance text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] @[640px]:text-[32px]">{headline}</h1>
          {bullets.length > 0 ? (
            <ol className="mt-5 flex flex-col gap-3">
              {bullets.map((b, i) => (
                <li key={b} className="stagger flex gap-3.5 text-[15.5px] leading-[1.5] text-fg/90" style={{ "--i": i + 1 } as React.CSSProperties}>
                  <span className="num mt-[3px] grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent-soft text-[11px] text-accent">{i + 1}</span>
                  {b}
                </li>
              ))}
            </ol>
          ) : data.bullets ? null : (
            <p className="mt-4 max-w-[68ch] text-pretty text-[15px] leading-[1.65] text-fg/85">{data.summary}</p>
          )}
          {sinceYesterday ? (
            <p className="stagger mt-6 max-w-[72ch] text-pretty text-[14px] leading-[1.6] text-fg/80" style={{ "--i": 4 } as React.CSSProperties}>
              <span className="font-medium text-muted">Since yesterday </span>
              {sinceYesterday}
            </p>
          ) : null}
          {data.market ? (
            <div className="stagger mt-4 max-w-[72ch]" style={{ "--i": 5 } as React.CSSProperties}>
              <p className="text-pretty text-[14px] leading-[1.6] text-fg/80">{data.market}</p>
            </div>
          ) : null}
        </div>
        <Pulse data={data} coins={pulseCoins} fear={live ? (liveFear ? { value: liveFear.value, label: liveFear.label } : null) : (snapshot?.fearGreed ?? null)} cap={live ? (liveGlobal?.marketCapChange24h ?? null) : (snapshot?.marketCapChange24h ?? null)} holdings={holdings} />
      </div>

      {discussed.length > 0 ? <DiscussedStrip coins={discussed.map((c) => ({ ...c, held: !!c.coin && held.has(c.coin) }))} /> : null}

      {views.length > 0 ? (
        <section className="mt-9" style={{ "--section": 3 } as React.CSSProperties}>
          <h2 className="mb-3 text-[13px] font-medium text-muted">Stories of the day</h2>
          <StoryBoard stories={views} />
          <MoreCalls calls={otherCalls} />
        </section>
      ) : null}

      {/* Two columns: the news on the left; what money did and what is coming on the right. */}
      <div className="mt-10 grid gap-x-12 gap-y-8 @[760px]:grid-cols-2" style={{ "--section": 4 } as React.CSSProperties}>
        {news.length > 0 ? (
          <Column title="News">
            <ul className="flex flex-col">
              {news.map((n, i) => (
                <li key={n.url} className="stagger border-t border-line first:border-t-0" style={{ "--i": i } as React.CSSProperties}>
                  <a href={n.url} target="_blank" rel="noopener noreferrer" className="group/news block py-3 first:pt-0">
                    <p className="text-[11.5px] text-faint">{n.source}</p>
                    <p className="mt-0.5 text-[13.5px] font-medium leading-[1.4] decoration-line-strong underline-offset-[3px] group-hover/news:underline">{n.title}</p>
                    {n.why ? <p className="mt-1 text-[12.5px] leading-[1.5] text-muted">{n.why}</p> : null}
                  </a>
                </li>
              ))}
            </ul>
          </Column>
        ) : null}
        <div className="flex min-w-0 flex-col gap-9">
          {moneyRows.length > 0 || positioningNote ? (
            <Column title="Who moved money">
              {positioningNote ? <p className="mb-2.5 text-pretty text-[12.5px] leading-[1.55] text-muted">{positioningNote}</p> : null}
              <Moves rows={moneyRows} />
            </Column>
          ) : null}
          {upcoming.length > 0 ? (
            <Column title="Coming up">
              <ol className="relative ml-1 border-l border-line">
                {upcoming.map((w, i) => (
                  <li key={w.text} className="stagger relative pb-3 pl-4 last:pb-0" style={{ "--i": i } as React.CSSProperties}>
                    <span className="absolute -left-[4.5px] top-[6px] h-2 w-2 rounded-full border border-line-strong bg-surface" />
                    <p className="num text-[11.5px] text-muted">{w.when}</p>
                    <p className="text-[12.5px] leading-[1.45] text-fg/85">{w.text}</p>
                  </li>
                ))}
              </ol>
            </Column>
          ) : null}
        </div>
      </div>

      {left > 0 ? (
        <p className="mt-10 text-[11.5px] text-faint">
          {left} {left === 1 ? "part" : "parts"} of today&apos;s brief only quoted sources you hid, so {left === 1 ? "it is" : "they are"} left out.{" "}
          <Link href="/sources" className="underline decoration-line-strong underline-offset-2 hover:text-fg">Your sources</Link>
        </p>
      ) : null}
      <p className={`${left > 0 ? "mt-3" : "mt-10"} text-[11px] leading-relaxed text-faint`}>Written by an AI model from what your sources said and did; the numbers are computed from your feed and market data. Not financial advice.</p>
    </article>
  );
}

/**
 * One day's brief as a front page, with Today and a calendar to move between days. Today's also
 * carries the viewer's own holdings, which are written separately for each person.
 */
export async function Briefs({ briefs, day, holdings, held = [] }: { briefs: Brief[]; day: string | null; holdings: { initial: HoldingsBrief | null; hasWallet: boolean; canSave: boolean }; held?: string[] }) {
  if (briefs.length === 0) {
    return (
      <section className="panel h-full">
        <Empty title="No brief yet">One is written each day from the last 24 hours of your feed, the first time the app refreshes after noon UTC.</Empty>
      </section>
    );
  }
  const current = briefs.find((b) => b.brief_date === day) ?? briefs[0]!;
  const latest = current === briefs[0];
  const today = new Date().toISOString().slice(0, 10);
  return (
    <section className="panel scroll-thin @container h-full">
      <header className="sticky top-0 z-20 flex h-11 items-center justify-between gap-3 border-b border-line bg-surface/85 pl-5 pr-2 backdrop-blur-md @[640px]:pl-7">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-[12.5px] font-medium">Brief</h2>
          {/* Today's brief needs only its time; an older one says which day it was. */}
          <span key={current.brief_date} className="settle truncate text-[12px] text-faint">
            {current.brief_date === today ? (current.data?.generatedAt ? `Written ${timeLabel(current.data.generatedAt)}` : "") : dayLabel(current.brief_date)}
          </span>
        </div>
        <DayNav days={briefs.map((b) => b.brief_date)} current={current.brief_date} />
      </header>
      {/* The newest brief is not today's: say when the next one comes, instead of passing it off as current. */}
      {latest && current.brief_date < today ? (
        <p className="border-b border-line bg-raised/40 px-5 py-2 text-[12px] text-muted @[640px]:px-7">This is the latest brief. Today&apos;s is written on the first refresh after 12:00 UTC.</p>
      ) : null}
      <div className="day-stage">
        {current.data ? (
          <Report data={current.data} date={current.brief_date} live={latest} holdings={latest ? <Holdings {...holdings} /> : null} held={new Set(held)} />
        ) : (
          <article key={current.brief_date} className="day-enter max-w-[70ch] px-5 py-5 @[640px]:px-7">
            <Markdown text={current.content} />
          </article>
        )}
      </div>
    </section>
  );
}
