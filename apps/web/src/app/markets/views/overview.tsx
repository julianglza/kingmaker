"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { fundingPct, usd } from "@/components/home/modules-market";
import { useModule } from "@/components/home/use-module";
import { Segmented } from "@/components/segmented";
import { AssetIcon, Avatar, Bone, SinceCallChart, Skeleton, Sparkline } from "@/components/ui";
import { ago, pct, price, tone } from "@/lib/format";
import { ConfluenceRow } from "@/components/home/modules-confluence";
import { disagrees } from "@/lib/confluence-math";
import type { ConfluenceOverview, FeedItem } from "@/lib/types";
import type { Derivatives, Stablecoins } from "@/lib/market";
import type { SectorBoard } from "@/lib/sector-types";
import { coinHref, type CoinRow, type SourcesRead } from "@/lib/screener-types";
import { SECTOR_PERIODS, SectorBars, type SectorPeriod } from "./sectors";
import { Delta, useNow } from "./kit";
import { GROW, stagger, useGrown } from "./shared";
import { SourceLine } from "@/components/attribution";

interface GlobalData {
  marketCap: number | null;
  marketCapChange24h: number | null;
  volume: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  chart: number[];
}

interface Trending {
  id: string;
  symbol: string;
  name: string;
  thumb: string;
  rank: number | null;
  price: number | null;
  change24h: number | null;
}

/** One reading of the market's state: a label, the figure, what moved it, and a line when there is one. */
function Gauge({ label, value, sub, spark, loading, index }: { label: string; value: ReactNode; sub?: ReactNode; spark?: number[]; loading?: boolean; index: number }) {
  return (
    <div className="stagger relative min-w-0 px-4 pb-3.5 pt-3" style={stagger(index)}>
      <p className="label truncate">{label}</p>
      {loading ? (
        <div className="skeleton mt-1.5 h-[49px] w-28" aria-hidden />
      ) : (
        <>
          <p className="num mt-1.5 truncate text-[22px] leading-none tracking-[-0.025em]">{value}</p>
          <p className={`num mt-2 truncate text-[12.5px] text-muted ${spark && spark.length > 1 ? "pr-[70px]" : ""}`}>{sub}</p>
        </>
      )}
      {spark && spark.length > 1 && !loading ? (
        <span className="pointer-events-none absolute bottom-3 right-3 opacity-70">
          <Sparkline data={spark} width={64} height={22} />
        </span>
      ) : null}
    </div>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="num inline-flex h-[22px] items-center rounded-md bg-raised px-1.5 text-[11px] text-muted">{children}</span>;
}

function Panel({ title, note, aside, children, className = "" }: { title: string; note?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel overflow-hidden ${className}`}>
      <header className="flex items-start gap-3 px-4 pb-2 pt-3.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold tracking-[-0.01em]">{title}</h2>
          {note ? <p className="mt-0.5 text-[12.5px] text-muted">{note}</p> : null}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** A coin on one line: icon and ticker on the left, whatever matters for the list on the right. */
function CoinLine({ c, children }: { c: { assetId: string | null; cgId: string | null; symbol: string; image: string | null; name?: string }; children: ReactNode }) {
  return (
    <Link href={coinHref(c)} className="row flex h-11 items-center gap-2.5 px-4">
      <AssetIcon src={c.image} symbol={c.symbol} size={20} />
      <span className="text-[14px] font-semibold tracking-[-0.01em]">{c.symbol}</span>
      {c.name ? <span className="hidden min-w-0 truncate text-[12.5px] text-faint sm:inline">{c.name}</span> : null}
      <span className="ml-auto flex shrink-0 items-center gap-3">{children}</span>
    </Link>
  );
}

/** What the sources think: the overall lean, the coins they back and doubt most, and what is new today. */
const CONFLUENCE_PERIODS = [
  { value: "24", label: "24H" },
  { value: "168", label: "7D" },
];

/** One split as a thin bar with the two figures beside it: people for talk, dollars for money. */
function Meter({ label, long, short, text, on }: { label: string; long: number; short: number; text: [string, string]; on: boolean }) {
  const total = long + short;
  return (
    <span className="flex items-center gap-2">
      <span className="w-[38px] shrink-0 text-[11px] text-faint">{label}</span>
      <span className="flex h-[5px] min-w-0 flex-1 gap-px overflow-hidden rounded-full bg-raised">
        <span className={`h-full bg-up ${GROW}`} style={{ width: on && total > 0 ? `${(long / total) * 100}%` : 0 }} />
        <span className={`h-full bg-down ${GROW}`} style={{ width: on && total > 0 ? `${(short / total) * 100}%` : 0 }} />
      </span>
      <span className="num w-[124px] shrink-0 whitespace-nowrap text-right text-[11.5px]">
        <span className="text-up">{text[0]}</span>
        <span className="text-faint"> · </span>
        <span className="text-down">{text[1]}</span>
      </span>
    </span>
  );
}

/**
 * What your sources think, as confluence: how many people stand long and short across everything,
 * the assets where most of them agree, and where what they say meets what tracked wallets hold.
 */
function SourcesPanel({ read, loading }: { read: SourcesRead | undefined; loading: boolean }) {
  const on = useGrown();
  const now = useNow();
  const [hours, setHours] = useState("168");
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: conf, loading: confLoading } = useModule<ConfluenceOverview>("confluence-overview", { hours }, 60);
  const t = conf?.totals;
  const total = (t?.longs ?? 0) + (t?.shorts ?? 0);
  const lean = total > 0 ? (t!.longs / total) * 100 : null;
  return (
    <Panel title="What your sources think" aside={<Segmented options={CONFLUENCE_PERIODS} value={hours} onChange={setHours} size="sm" />}>
      {confLoading && !conf ? (
        // The loaded panel's own shape: the headline figure, two columns of rows, the day's changes.
        <div aria-hidden>
          <div className="flex items-end gap-8 px-4 pb-4 pt-1">
            <Bone className="h-10 w-28" />
            <Bone className="mb-1 h-[6px] flex-1 !rounded-full" />
          </div>
          {/* Each block as tall as the one it stands in for, labels included, so nothing under the panel moves when it loads. */}
          <div className="grid border-t border-line md:grid-cols-2 md:divide-x md:divide-line">
            <div className="min-h-[301px] pt-[32px]">
              <Skeleton rows={6} height={44} shape="list" />
            </div>
            <div className="min-h-[301px] pt-[32px]">
              <Skeleton rows={5} height={52} shape="list" />
            </div>
          </div>
          <div className="border-t border-line py-2">
            <p className="label px-4 pb-1 pt-1">Last 24 hours</p>
            <Skeleton rows={4} height={68} shape="people" />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3 px-4 pb-4 pt-1">
            <div>
              <p className="num text-[40px] font-medium leading-none tracking-[-0.04em]">
                {lean === null ? "–" : `${lean.toFixed(0)}%`}
                <span className="ml-2 font-sans text-[14px] font-normal tracking-normal text-muted">long</span>
              </p>
            </div>
            <div className="min-w-[200px] flex-1 pb-1">
              <div className="num mb-1.5 flex justify-between text-[12.5px]">
                <span className="text-up">{t?.longs ?? 0} long</span>
                <span className="font-sans text-faint">
                  {t?.people ?? 0} people · {t?.assets ?? 0} assets
                </span>
                <span className="text-down">{t?.shorts ?? 0} short</span>
              </div>
              <span className="flex h-[6px] overflow-hidden rounded-full bg-raised">
                <span className={`flex h-full gap-[2px] ${GROW}`} style={{ width: on && total > 0 ? "100%" : 0 }}>
                  <span className="rounded-l-full bg-up" style={{ flex: t?.longs ?? 0 }} />
                  <span className="rounded-r-full bg-down" style={{ flex: t?.shorts ?? 0 }} />
                </span>
              </span>
            </div>
          </div>
          <div className="grid border-t border-line md:grid-cols-2 md:divide-x md:divide-line">
            <div className="@container min-w-0 pt-2">
              <p className="label flex items-baseline justify-between px-4 pb-1 pt-1">
                <span>Strongest confluence</span>
                <span>long · short</span>
              </p>
              {(conf?.strongest ?? []).length === 0 ? (
                <p className="px-4 py-2 text-[12.5px] text-faint">No one has taken a side yet</p>
              ) : (
                <ul key={hours} className="settle">
                  {conf!.strongest.map((a, i) => (
                    <ConfluenceRow key={a.assetId} a={a} i={i} hours={hours} now={now} open={openId === a.assetId} onToggle={() => setOpenId((id) => (id === a.assetId ? null : a.assetId))} />
                  ))}
                </ul>
              )}
            </div>
            <div className="min-w-0 py-2">
              <p className="label flex items-baseline justify-between px-4 pb-1 pt-1">
                <span>Talk vs money</span>
                <span>tracked wallets&apos; open positions</span>
              </p>
              {(conf?.money ?? []).length === 0 ? (
                <p className="px-4 py-2 text-[12.5px] text-faint">No tracked wallet holds what your sources are talking about</p>
              ) : (
                <div key={hours} className="settle">
                  {conf!.money.map((a, i) => {
                    const split = disagrees(a) === true;
                    return (
                      <Link
                        key={a.assetId}
                        href={`/asset/${a.assetId}`}
                        title={split ? `Most people lean ${a.said.long > a.said.short ? "long" : "short"} ${a.symbol}, most tracked money is ${a.money.long > a.money.short ? "long" : "short"}` : undefined}
                        className="stagger row flex h-[52px] items-center gap-3 px-4"
                        style={stagger(i)}
                      >
                        <AssetIcon src={a.image} symbol={a.symbol} size={18} />
                        <span className="w-[52px] shrink-0 leading-tight">
                          <span className="block truncate text-[13.5px] font-semibold">{a.symbol}</span>
                          {split ? <span className="mt-0.5 block text-[10.5px] font-medium text-warn">Disagree</span> : null}
                        </span>
                        <span className="grid min-w-0 flex-1 gap-[5px]">
                          <Meter label="Talk" long={a.said.long} short={a.said.short} text={[String(a.said.long), String(a.said.short)]} on={on} />
                          <Meter label="Money" long={a.money.long} short={a.money.short} text={[usd(a.money.long), usd(a.money.short)]} on={on} />
                        </span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          <div className="border-t border-line py-2">
            <p className="label px-4 pb-1 pt-1">Last 24 hours</p>
            {loading ? (
              <Skeleton rows={4} height={68} shape="people" />
            ) : (read?.changes ?? []).length === 0 ? (
              <p className="px-4 py-2 text-[12.5px] text-faint">No new calls today</p>
            ) : (
              read!.changes.slice(0, 6).map((r) => (
                <Link key={r.assetId} href={`/asset/${r.assetId}`} className="row flex items-start gap-2.5 px-4 py-3">
                  <AssetIcon src={r.image} symbol={r.symbol} size={20} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[14px] font-semibold leading-5">{r.symbol}</span>
                      <span className="num text-[12.5px] text-muted">
                        {r.sources} {r.sources === 1 ? "person" : "people"} · <span className="text-up">{r.longs} long</span> · <span className="text-down">{r.shorts} short</span>
                      </span>
                      <span className="num ml-auto shrink-0 text-[12.5px] text-faint">{now ? ago(r.lastAt, now) : ""}</span>
                    </div>
                    {r.headline ? (
                      <p className="mt-1 flex items-center gap-1.5 text-[12.5px] leading-5 text-fg/80">
                        <Avatar src={r.avatar} name={r.who} size={16} />
                        <span className="shrink-0 text-muted">{r.who}:</span>
                        <span className="truncate">{r.headline}</span>
                      </p>
                    ) : null}
                  </div>
                </Link>
              ))
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

/** One call on a line: who, what and which way, the path since, and the return. Opens the call in the feed. */
function CallLine({ item, rank }: { item: FeedItem; rank: number }) {
  const short = item.direction === "short";
  return (
    <Link href={`/?open=${item.id}`} className="row flex items-center gap-2.5 px-4 py-2.5">
      <span className={`num w-3 shrink-0 text-center text-[12.5px] ${rank === 1 ? "font-semibold text-fg" : "text-faint"}`}>{rank}</span>
      <Avatar src={item.from.avatar} name={item.from.name} size={28} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 leading-5">
          <span className="truncate text-[14px] font-bold" title={item.from.name}>
            {item.from.name}
          </span>
          {item.symbol ? (
            <span className={`inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold ${short ? "text-down" : "text-up"}`}>
              <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden className={short ? "rotate-180" : ""}>
                <path d="M5 1.5l3.5 4.5h-2.3V8.5H3.8V6H1.5L5 1.5z" fill="currentColor" />
              </svg>
              {item.symbol}
              {item.against ? <span className="font-medium text-muted">/ {item.against.symbol}</span> : null}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-[12.5px] text-muted">
          {item.speaker ? <span className="text-fg/80">{item.context} · </span> : null}
          {item.headline ?? item.thesis}
        </span>
      </span>
      {/* The line since the call shows only where there is room left after the name. */}
      {item.track.length > 1 && item.entry !== null ? (
        <span className="hidden shrink-0 @[430px]:block">
          <SinceCallChart data={item.track} entry={item.entry} direction={short ? "short" : "long"} width={56} height={24} />
        </span>
      ) : null}
      <span className={`num w-[60px] shrink-0 text-right text-[14px] font-medium ${tone(item.returnPct)}`}>{pct(item.returnPct)}</span>
    </Link>
  );
}

/** The calls of the last 30 days that have done best and worst since they were made. */
function CallsPanel() {
  const { data: best, loading: bestLoading } = useModule<FeedItem[]>("leaders", { side: "best", n: "5", days: "30" }, 300);
  const { data: worst, loading: worstLoading } = useModule<FeedItem[]>("leaders", { side: "worst", n: "5", days: "30" }, 300);
  return (
    <Panel title="Calls this month" aside={<Chip>30d</Chip>}>
      <div className="grid border-t border-line md:grid-cols-2 md:divide-x md:divide-line">
        {(
          [
            ["Paying off", best, bestLoading],
            ["Going wrong", worst, worstLoading],
          ] as const
        ).map(([title, rows, loading]) => (
          <div key={title} className="@container min-w-0 py-2">
            <p className="label px-4 pb-1 pt-1">{title}</p>
            {loading ? (
              <Skeleton rows={5} height={52} shape="people" />
            ) : (rows ?? []).length === 0 ? (
              <p className="px-4 py-2 text-[12.5px] text-faint">No scored calls yet</p>
            ) : (
              rows!.map((item, i) => <CallLine key={item.id} item={item} rank={i + 1} />)
            )}
          </div>
        ))}
      </div>
      <Link href="/" className="tap flex h-10 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
        Open the feed
      </Link>
    </Panel>
  );
}

/**
 * The Markets front page. First the state of the market in six readings, then the one thing no
 * other terminal has: what your own sources think, beside sector performance, the biggest movers
 * among the coins they follow, and what is trending.
 */
export function OverviewView({ onOpen }: { onOpen: (tab: "sectors" | "coins") => void }) {
  const [period, setPeriod] = useState<SectorPeriod>("7d");
  const { data: global, loading: globalLoading } = useModule<GlobalData>("global", {}, 300);
  const { data: fear, loading: fearLoading } = useModule<{ value: number; label: string; history: number[] } | null>("feargreed", {}, 1800);
  const { data: perps, loading: perpsLoading } = useModule<Derivatives>("derivatives", {}, 300);
  const { data: stables, loading: stablesLoading } = useModule<Stablecoins>("stables", {}, 300);
  const { data: read, loading: readLoading } = useModule<SourcesRead>("read", {}, 120);
  const { data: coins, loading: coinsLoading } = useModule<CoinRow[]>("coins", { universe: "sources" }, 30);
  const { data: board, loading: boardLoading } = useModule<SectorBoard>("sectors-board", {}, 600);
  const { data: trending, loading: trendingLoading } = useModule<Trending[]>("trending", {}, 600);

  const perp = useMemo(() => {
    const rows = perps?.rows ?? [];
    const funded = rows.filter((r) => r.funding !== null && (r.openInterest ?? 0) > 0);
    const weight = funded.reduce((s, r) => s + r.openInterest!, 0);
    return { oi: rows.reduce((s, r) => s + (r.openInterest ?? 0), 0), funding: weight > 0 ? funded.reduce((s, r) => s + r.funding! * r.openInterest!, 0) / weight : null };
  }, [perps]);
  const list = useMemo(() => (coins ?? []).filter((c) => c.change24h !== null), [coins]);
  const gainers = [...list].sort((a, b) => b.change24h! - a.change24h!).slice(0, 5);
  const losers = [...list].sort((a, b) => a.change24h! - b.change24h!).slice(0, 5);

  return (
    <>
      <section className="panel mb-3 grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-3 xl:grid-cols-6 [&>*]:bg-surface">
        <Gauge index={0} label="Total market cap" loading={globalLoading} value={usd(global?.marketCap)} sub={<Delta value={global?.marketCapChange24h} digits={2} />} spark={global?.chart} />
        <Gauge index={1} label="24h volume" loading={globalLoading} value={usd(global?.volume)} sub={global?.marketCap && global.volume ? `${((global.volume / global.marketCap) * 100).toFixed(1)}% of market cap` : ""} />
        <Gauge index={2} label="BTC dominance" loading={globalLoading} value={global?.btcDominance == null ? "–" : `${global.btcDominance.toFixed(1)}%`} sub={global?.ethDominance == null ? "" : `ETH ${global.ethDominance.toFixed(1)}%`} />
        <Gauge
          index={3}
          label="Fear & greed"
          loading={fearLoading}
          value={fear?.value ?? "–"}
          sub={<span className={fear ? (fear.value < 45 ? "text-down" : fear.value > 55 ? "text-up" : "") : ""}>{fear?.label ?? ""}</span>}
          spark={fear?.history}
        />
        <Gauge index={4} label="Perp funding" loading={perpsLoading} value={<span className={tone(perp.funding)}>{fundingPct(perp.funding)}</span>} sub={`${usd(perp.oi)} open interest`} />
        <Gauge index={5} label="Stablecoin supply" loading={stablesLoading} value={usd(stables?.totalMarketCap)} sub={<Delta value={stables?.marketCapChange24h} digits={2} />} />
      </section>

      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <SourcesPanel read={read} loading={readLoading} />
          <CallsPanel />
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <Panel title="Sectors" aside={<Segmented options={SECTOR_PERIODS} value={period} onChange={setPeriod} size="sm" />}>
            <div className="px-3 pb-2">{boardLoading ? (
                <div className="min-h-[423px]">
                  <Skeleton rows={12} height={35} shape="list" />
                </div>
              ) : (
                <SectorBars data={board?.sectors ?? []} period={period} onOpen={() => onOpen("sectors")} />
              )}
            </div>
            <button type="button" onClick={() => onOpen("sectors")} className="tap flex h-10 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
              All sectors
            </button>
          </Panel>

          <Panel title="Movers among your coins" aside={<Chip>24h</Chip>}>
            {coinsLoading ? (
              <Skeleton rows={5} height={40} shape="list" />
            ) : (
              <div className="grid grid-cols-2 divide-x divide-line border-t border-line">
                {[gainers, losers].map((rows, k) => (
                  <div key={k} className="min-w-0 py-1">
                    {rows.map((c) => (
                      <Link key={c.assetId ?? c.symbol} href={coinHref(c)} className="row flex h-10 items-center gap-2.5 px-4">
                        <AssetIcon src={c.image} symbol={c.symbol} size={18} />
                        <span className="truncate text-[14px] font-semibold">{c.symbol}</span>
                        <Delta value={c.change24h} className="num ml-auto text-[13.5px]" />
                      </Link>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => onOpen("coins")} className="tap flex h-10 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
              All coins
            </button>
          </Panel>

          <Panel title="Trending on CoinGecko">
            {trendingLoading ? (
              <Skeleton rows={5} height={40} shape="list" />
            ) : (
              <div className="border-t border-line py-1">
                {(trending ?? []).slice(0, 7).map((t) => (
                  <CoinLine key={t.id} c={{ assetId: null, cgId: t.id, symbol: t.symbol, image: t.thumb, name: t.name }}>
                    <span className="num text-[11px] text-faint">{t.rank ? `#${t.rank}` : ""}</span>
                    <span className="num w-[80px] text-right text-[13.5px] text-muted">{price(t.price)}</span>
                    <span className="num w-[56px] text-right text-[13.5px]">
                      <Delta value={t.change24h} />
                    </span>
                  </CoinLine>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>
      <SourceLine className="mt-3" />
    </>
  );
}
