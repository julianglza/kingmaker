"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { fundingPct, usd } from "@/components/home/modules-market";
import { useModule } from "@/components/home/use-module";
import { Segmented } from "@/components/segmented";
import { AssetIcon, Avatar, SinceCallChart, Skeleton, Sparkline } from "@/components/ui";
import { ago, pct, price, tone } from "@/lib/format";
import type { FeedItem } from "@/lib/types";
import type { Derivatives, Stablecoins } from "@/lib/market";
import type { SectorBoard } from "@/lib/sector-types";
import { coinHref, type CoinRow, type SourcesRead } from "@/lib/screener-types";
import { SECTOR_PERIODS, SectorBars, type SectorPeriod } from "./sectors";
import { Delta, LeanBar, useNow } from "./kit";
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
        <div className="skeleton mt-2 h-[38px] w-28" aria-hidden />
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
function SourcesPanel({ read, coins, loading }: { read: SourcesRead | undefined; coins: CoinRow[]; loading: boolean }) {
  const on = useGrown();
  const now = useNow();
  const total = (read?.longs ?? 0) + (read?.shorts ?? 0);
  const lean = total > 0 ? (read!.longs / total) * 100 : null;
  const net = (c: CoinRow) => c.longs - c.shorts;
  const backed = [...coins].filter((c) => net(c) > 0).sort((a, b) => net(b) - net(a) || b.mentions30d - a.mentions30d).slice(0, 5);
  const doubted = [...coins].filter((c) => net(c) < 0).sort((a, b) => net(a) - net(b) || b.mentions30d - a.mentions30d).slice(0, 5);
  return (
    <Panel title="What your sources think" aside={<Chip>30d</Chip>}>
      {loading ? (
        <Skeleton rows={6} height={36} />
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
                <span className="text-up">{read?.longs ?? 0} long</span>
                <span className="text-down">{read?.shorts ?? 0} short</span>
              </div>
              <span className="flex h-[6px] overflow-hidden rounded-full bg-raised">
                <span className={`flex h-full gap-[2px] ${GROW}`} style={{ width: on && total > 0 ? "100%" : 0 }}>
                  <span className="rounded-l-full bg-up" style={{ flex: read?.longs ?? 0 }} />
                  <span className="rounded-r-full bg-down" style={{ flex: read?.shorts ?? 0 }} />
                </span>
              </span>
            </div>
          </div>
          <div className="grid border-t border-line md:grid-cols-2 md:divide-x md:divide-line">
            {(
              [
                ["Most backed", backed],
                ["Most doubted", doubted],
              ] as const
            ).map(([title, list]) => (
              <div key={title} className="min-w-0 py-2">
                <p className="label px-4 pb-1 pt-1">{title}</p>
                {list.length === 0 ? (
                  <p className="px-4 py-2 text-[12.5px] text-faint">Nothing yet</p>
                ) : (
                  list.map((c) => (
                    <CoinLine key={c.assetId ?? c.symbol} c={c}>
                      <LeanBar longs={c.longs} shorts={c.shorts} on={on} width={44} />
                      <span className="num w-[56px] text-right text-[13.5px]" title="Average open-call return at the live price">
                        <Delta value={c.openReturn} />
                      </span>
                    </CoinLine>
                  ))
                )}
              </div>
            ))}
          </div>
          <div className="border-t border-line py-2">
            <p className="label px-4 pb-1 pt-1">Last 24 hours</p>
            {(read?.changes ?? []).length === 0 ? (
              <p className="px-4 py-2 text-[12.5px] text-faint">No new calls today</p>
            ) : (
              read!.changes.slice(0, 6).map((r) => (
                <Link key={r.assetId} href={`/asset/${r.assetId}`} className="row flex items-start gap-2.5 px-4 py-3">
                  <AssetIcon src={r.image} symbol={r.symbol} size={20} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[14px] font-semibold leading-5">{r.symbol}</span>
                      <span className="num text-[12.5px] text-muted">
                        {r.sources} {r.sources === 1 ? "source" : "sources"} · <span className="text-up">{r.longs} long</span> · <span className="text-down">{r.shorts} short</span>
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
      <Avatar src={item.avatar} name={item.who} size={32} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 leading-5">
          <span className="truncate text-[14px] font-bold">{item.who}</span>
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
        <span className="mt-0.5 block truncate text-[12.5px] text-muted">{item.headline ?? item.thesis}</span>
      </span>
      {item.track.length > 1 && item.entry !== null ? (
        <span className="hidden shrink-0 @[360px]:block">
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
              <Skeleton rows={5} height={36} />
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
  const { data: coins, loading: coinsLoading } = useModule<CoinRow[]>("coins", { universe: "sources" }, 120);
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
          <SourcesPanel read={read} coins={coins ?? []} loading={readLoading || coinsLoading} />
          <CallsPanel />
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <Panel title="Sectors" aside={<Segmented options={SECTOR_PERIODS} value={period} onChange={setPeriod} size="sm" />}>
            <div className="px-3 pb-2">{boardLoading ? <Skeleton rows={6} height={22} /> : <SectorBars data={board?.sectors ?? []} period={period} onOpen={() => onOpen("sectors")} />}</div>
            <button type="button" onClick={() => onOpen("sectors")} className="tap flex h-10 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
              All sectors
            </button>
          </Panel>

          <Panel title="Movers among your coins" aside={<Chip>24h</Chip>}>
            {coinsLoading ? (
              <Skeleton rows={5} height={30} />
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
              <Skeleton rows={5} height={30} />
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
