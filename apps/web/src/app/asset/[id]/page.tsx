import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AssetChart } from "@/components/asset-chart";
import { FeedList } from "@/components/feed-list";
import { assetSides, confluenceBoard } from "@/lib/confluence";
import { hiddenSources } from "@/lib/visibility";
import { AssetConfluencePanel, AssetFeed, Rail } from "./parts";
import { AssetIcon, Avatar, PageSkeleton, Pill } from "@/components/ui";
import { history, markets } from "@/lib/cg";
import { compactUsd, pct, price, tone } from "@/lib/format";
import { coinProfile, derivatives, type CoinProfile, type DerivativeRow } from "@/lib/market";
import { feedItems } from "@/lib/modules";
import { asset } from "@/lib/queries";
import { coinReturns } from "@/lib/screener";
import type { CoinRow } from "@/lib/screener-types";
import type { FeedItem } from "@/lib/types";
import { SourceLine } from "@/components/attribution";

/** The tab is named after the coin: "BTC · Bitcoin". */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const a = await asset((await params).id);
  return { title: a ? (a.name && a.name !== a.symbol ? `${a.symbol} · ${a.name}` : a.symbol) : "Not found" };
}

/** Dollars, compact, with trillions (the shared formatter stops at billions). */
function usd(n: number | null | undefined): string {
  if (n !== null && n !== undefined && Number.isFinite(n) && Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  return compactUsd(n);
}

function units(n: number | null): string {
  if (n === null) return "–";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
const share = (n: number | null) => (n === null ? "–" : `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`);
/** One return measured against another, as relative performance in percent. */
const against = (a: number | null, b: number | null) => (a === null || b === null ? null : ((1 + a / 100) / (1 + b / 100) - 1) * 100);

/** A rail section: a small title, then label-value lines joined by a dotted leader. */
function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="px-4 py-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        {aside ? <span className="num text-[12.5px]">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Line({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline gap-2 py-1.5 text-[13.5px]" title={title}>
      <span className="shrink-0 text-muted">{label}</span>
      <span className="mb-[3px] min-w-3 flex-1 border-b border-dotted border-line-strong" />
      <span className="num shrink-0 text-fg/90">{children}</span>
    </div>
  );
}

/** Where the price sits between its lowest and highest point of the past year. */
function YearRange({ low, high, now, change }: { low: number; high: number; now: number | null; change: number | null }) {
  const at = now !== null && high > low ? Math.min(1, Math.max(0, (now - low) / (high - low))) : null;
  return (
    <Section title="1Y range" aside={<span className={tone(change)}>{pct(change)}</span>}>
      <div className="relative mt-3 h-[6px] rounded-full" style={{ background: "linear-gradient(90deg, color-mix(in srgb, var(--down) 55%, transparent), color-mix(in srgb, var(--warn) 45%, transparent), color-mix(in srgb, var(--up) 60%, transparent))" }}>
        {at !== null ? <span className="absolute top-1/2 h-3.5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg shadow-[0_0_0_2px_var(--surface)]" style={{ left: `${at * 100}%` }} /> : null}
      </div>
      <div className="num mt-2 flex justify-between text-[12.5px] text-muted">
        <span>{price(low)}</span>
        {at !== null ? <span className="text-faint">{(at * 100).toFixed(0)}% of range</span> : null}
        <span>{price(high)}</span>
      </div>
    </Section>
  );
}

/** Returns over each period, in dollars and against bitcoin. */
function Returns({ coin, btc, isBtc }: { coin: CoinRow; btc: CoinRow | null; isBtc: boolean }) {
  const rows: [string, number | null, number | null][] = [
    ["1h", coin.change1h, btc?.change1h ?? null],
    ["24h", coin.change24h, btc?.change24h ?? null],
    ["7d", coin.change7d, btc?.change7d ?? null],
    ["30d", coin.change30d, btc?.change30d ?? null],
    ["1y", coin.change1y, btc?.change1y ?? null],
  ];
  return (
    <Section title="Returns">
      <table className="w-full text-[13.5px]">
        <thead>
          <tr className="text-[11px] text-faint">
            <th className="pb-1 text-left font-normal">Period</th>
            <th className="pb-1 text-right font-normal">vs USD</th>
            {isBtc ? null : <th className="pb-1 text-right font-normal">vs BTC</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, v, b]) => (
            <tr key={label}>
              <td className="py-1.5 text-muted">{label}</td>
              <td className={`num py-1.5 text-right ${tone(v)}`}>{pct(v, 2)}</td>
              {isBtc ? null : <td className={`num py-1.5 text-right ${tone(against(v, b))}`}>{pct(against(v, b), 2)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function Figures({ p, coin, btc, perp, range, cgId }: { p: CoinProfile | null; coin: CoinRow | null; btc: CoinRow | null; perp: DerivativeRow | undefined; range: { low: number; high: number } | null; cgId: string }) {
  const cap = p?.max ?? p?.total ?? null;
  const supply = p?.circulating != null && cap ? p.circulating / cap : null;
  const mc = p?.marketCap ?? coin?.marketCap ?? null;
  const fdv = p?.fdv ?? coin?.fdv ?? null;
  const volume = p?.volume ?? coin?.volume ?? null;
  return (
    <Rail>
      {range ? <YearRange low={range.low} high={range.high} now={p?.price ?? coin?.price ?? null} change={coin?.change1y ?? p?.change1y ?? null} /> : null}
      <Section title="Market">
        <Line label="Market cap">{usd(mc)}</Line>
        <Line label="Fully diluted">{usd(fdv)}</Line>
        <Line label="MC / FDV" title="How much of the eventual supply is already trading">
          {share(mc && fdv ? mc / fdv : null)}
        </Line>
        <Line label="Volume 24h">{usd(volume)}</Line>
        <Line label="Turnover" title="24h volume as a share of market cap">
          {share(mc && volume ? volume / mc : null)}
        </Line>
        <Line label="Circulating">
          {units(p?.circulating ?? null)}
          {supply !== null ? <span className="ml-1.5 text-faint">{(supply * 100).toFixed(0)}%</span> : null}
        </Line>
        <Line label={p?.max ? "Max supply" : "Total supply"}>{cap ? units(cap) : "No cap"}</Line>
      </Section>
      {coin ? <Returns coin={coin} btc={btc} isBtc={cgId === "bitcoin"} /> : null}
      {perp ? (
        <Section title="Perpetuals" aside={<span className="text-faint">all venues</span>}>
          <Line label="Open interest">{usd(perp.openInterest)}</Line>
          <Line label="OI change 24h">
            <span className={tone(perp.oiChange24h)}>{pct(perp.oiChange24h)}</span>
          </Line>
          <Line label="Funding" title="Open-interest-weighted, per funding interval">
            <span className={tone(perp.funding)}>{perp.funding === null ? "–" : `${perp.funding > 0 ? "+" : ""}${perp.funding.toFixed(4)}%`}</span>
          </Line>
          <Line label="Perp volume 24h">{usd(perp.volume)}</Line>
        </Section>
      ) : null}
      {p ? (
        <Section title="All time">
          <Line label="High">
            {price(p.ath)} <span className={`ml-1 ${tone(p.athChange)}`}>{pct(p.athChange, 0)}</span>
          </Line>
          <Line label="Set on">{day(p.athDate)}</Line>
          <Line label="Low">
            {price(p.atl)} <span className={`ml-1 ${tone(p.atlChange)}`}>{pct(p.atlChange, 0)}</span>
          </Line>
        </Section>
      ) : null}
      {p?.description ? (
        <details className="group px-4 py-3.5">
          <summary className="tap flex cursor-pointer list-none items-center justify-between text-[14px] font-semibold [&::-webkit-details-marker]:hidden">
            About
            <span className="text-[12.5px] font-normal text-muted group-open:hidden">Read</span>
          </summary>
          <p className="mt-2 max-h-[320px] overflow-y-auto whitespace-pre-line text-[14px] leading-[1.6] text-fg/85">{p.description}</p>
        </details>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-3 text-[12.5px] text-muted">
        {p?.homepage ? (
          <a href={p.homepage} target="_blank" rel="noreferrer" className="tap hover:text-fg">
            Website ↗
          </a>
        ) : null}
        {p?.twitter ? (
          <a href={`https://x.com/${p.twitter}`} target="_blank" rel="noreferrer" className="tap hover:text-fg">
            @{p.twitter} ↗
          </a>
        ) : null}
        <a href={`https://www.coingecko.com/en/coins/${cgId}`} target="_blank" rel="noreferrer" className="tap hover:text-fg">
          CoinGecko ↗
        </a>
      </div>
    </Rail>
  );
}

/** The sources' read on this coin in four figures, above their calls. */
function Consensus({ items }: { items: FeedItem[] }) {
  const open = items.filter((i) => i.kind === "call" && i.outcome === "open" && i.returnPct !== null);
  const avg = open.length > 0 ? open.reduce((a, i) => a + i.returnPct!, 0) / open.length : null;
  const settled = items.filter((i) => i.outcome === "hit" || i.outcome === "miss");
  const hits = settled.filter((i) => i.outcome === "hit").length;
  const counts = new Map<string, { n: number; item: FeedItem }>();
  for (const i of items) counts.set(i.whoId, { n: (counts.get(i.whoId)?.n ?? 0) + 1, item: i });
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  const cell = "min-w-0 px-4 py-3";
  return (
    <div className="grid grid-cols-2 divide-x divide-line border-b border-line sm:grid-cols-3">
      <div className={cell}>
        <p className="label">Open calls</p>
        <p className="num mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 whitespace-nowrap text-[22px] leading-none tracking-[-0.02em]">
          {open.length}
          {avg !== null ? <span className={`text-[12.5px] tracking-normal ${tone(avg)}`}>{pct(avg)} avg</span> : null}
        </p>
      </div>
      <div className={cell}>
        <p className="label">Hit rate</p>
        <p className="num mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 whitespace-nowrap text-[22px] leading-none tracking-[-0.02em]">
          {settled.length > 0 ? `${Math.round((hits / settled.length) * 100)}%` : "–"}
          {settled.length > 0 ? <span className="text-[12.5px] tracking-normal text-faint">of {settled.length}</span> : null}
        </p>
      </div>
      <div className={`${cell} col-span-2 flex items-center justify-between gap-3 border-t border-line max-sm:!border-l-0 sm:col-span-1 sm:block sm:border-t-0`}>
        <p className="label shrink-0">Most active</p>
        {top ? (
          <p className="flex min-w-0 items-center gap-2 text-[14px] sm:mt-1">
            <Avatar src={top.item.avatar} name={top.item.who} size={22} />
            <span className="truncate font-semibold">{top.item.who}</span>
            <span className="num text-[12.5px] text-faint">{top.n}</span>
          </p>
        ) : (
          <p className="num text-[22px] leading-none sm:mt-1">–</p>
        )}
      </div>
    </div>
  );
}

async function AssetView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await asset(id);
  if (!a) notFound();
  const cgId = a.coingecko_id;
  const hidden = await hiddenSources();
  const [calls, trades, takes, profile, returns, perps, year, board, sides] = await Promise.all([
    feedItems("calls", 60, { asset: a.id }),
    feedItems("trades", 40, { asset: a.id }),
    feedItems("takes", 40, { asset: a.id }),
    cgId ? coinProfile(cgId) : Promise.resolve(null),
    cgId ? coinReturns(cgId) : Promise.resolve({ coin: null, btc: null }),
    cgId ? derivatives() : Promise.resolve(null),
    cgId ? history(cgId, 365) : Promise.resolve([]),
    // Confluence over the week: the counts, the tracked money, and everyone on each side.
    confluenceBoard(hidden, { hours: 168, limit: 1, faces: 0, assetIds: [a.id] }).catch(() => []),
    assetSides(hidden, a.id, 168).catch(() => ({ long: [], short: [], hours: 168 })),
  ]);
  // If the profile is unavailable, the lighter markets call still gives a price and an icon.
  const market = !profile && !returns.coin && cgId ? (await markets([cgId]))[0] : undefined;
  const items = [...new Map([...calls, ...trades, ...takes].map((i) => [i.id, i])).values()].sort((x, y) => y.calledAt.localeCompare(x.calledAt));
  const rank = profile?.rank ?? returns.coin?.rank ?? market?.market_cap_rank ?? null;
  const now = profile?.price ?? returns.coin?.price ?? market?.current_price ?? null;
  const change = profile?.change24h ?? returns.coin?.change24h ?? market?.price_change_percentage_24h ?? null;
  const perp = perps?.rows.find((r) => r.id === cgId) ?? perps?.rows.find((r) => r.symbol === a.symbol);
  // CoinGecko's categories mix what a coin is with whose portfolio it sits in and which index holds
  // it. Only the first kind describes it, and two are enough.
  const tags = (profile?.categories ?? []).filter((c) => !/holdings|portfolio|ecosystem|index|treasur|\betfs?\b|made in|alleged|ventures|capital|\blabs\b|fund\b|coinbase 50|gmci|standard/i.test(c)).slice(0, 2);
  const values = year.map((c) => c.value);
  const range = values.length > 10 ? { low: Math.min(...values), high: Math.max(...values) } : null;

  return (
    <div className="rise">
      <header className="mb-4 flex flex-wrap items-end gap-x-6 gap-y-3 border-b border-line pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <AssetIcon src={profile?.image ?? returns.coin?.image ?? market?.image ?? a.image_url} symbol={a.symbol} size={40} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h1 className="text-[24px] font-semibold leading-none tracking-[-0.025em]">{a.name}</h1>
              <span className="num text-[14px] text-muted">{a.symbol}</span>
              {rank ? <Pill>#{rank}</Pill> : null}
              {a.asset_class !== "crypto" ? <Pill tone="accent">Tokenized {a.asset_class}</Pill> : null}
            </div>
            {tags.length > 0 ? <p className="mt-1.5 truncate text-[12.5px] text-muted">{tags.join(" · ")}</p> : null}
          </div>
        </div>
        {now !== null ? (
          <div className="ml-auto text-right">
            <p className="num text-[34px] font-medium leading-none tracking-[-0.035em]">{price(now)}</p>
            <p className="num mt-1.5 text-[12.5px]">
              <span className={tone(change)}>{pct(change, 2)}</span> <span className="text-faint">24h</span>
            </p>
          </div>
        ) : null}
      </header>
      {!cgId ? (
        <FeedList items={items} title="What your sources said" />
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-[300px_minmax(0,1fr)] 2xl:grid-cols-[320px_minmax(0,1fr)]">
          <Figures p={profile} coin={returns.coin} btc={returns.btc} perp={perp} range={range} cgId={cgId} />
          {/* On a phone the chart and the sources come first; the figures fold away under them. */}
          <div className="order-1 flex min-w-0 flex-col gap-3 lg:order-2">
            <section className="panel overflow-hidden">
              {/* The price is at the top of the page; the chart says only how far it moved. */}
              <AssetChart asset={a.id} initialDays={90} height={420} showPrice={false} livePrice={now} />
            </section>
            <AssetConfluencePanel assetId={a.id} symbol={a.symbol} initial={{ board: board[0] ?? null, sides }} />
            <section className="panel overflow-hidden">
              <div className="flex h-11 items-center border-b border-line px-4">
                <h2 className="text-[14px] font-semibold">What your sources said</h2>
                <span className="num ml-auto text-[12.5px] text-faint">{items.length} calls and takes</span>
              </div>
              {items.length > 0 ? <Consensus items={items} /> : null}
              <AssetFeed items={items} />
            </section>
          </div>
        </div>
      )}
      <SourceLine className="mt-3" />
    </div>
  );
}

export default function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton header chart={420} rows={6} list="people" />}>
      <AssetView params={params} />
    </Suspense>
  );
}
