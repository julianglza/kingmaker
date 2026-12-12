"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChartCard, Donut, Leaderboard, LegendTable, OTHER, SERIES, StackedArea, compactNum } from "@/components/charts";
import { bps, pegTone } from "@/components/home/modules-market";
import { useModule } from "@/components/home/use-module";
import { Segmented } from "@/components/segmented";
import { AssetIcon, Empty, PageSkeleton, Skeleton, Sparkline } from "@/components/ui";
import { pct, price, tone } from "@/lib/format";
import type { Rwa } from "@/lib/market";
import type { History, HistorySeries, PegRow, TreasuryView } from "@/lib/sector-types";
import { CELL, Head } from "./kit";
import { DataTable, useGrown, useSorted } from "./shared";
import { SourceLine } from "@/components/attribution";

const SECTIONS = [
  { id: "stablecoins", label: "Stablecoins" },
  { id: "tokenized", label: "Tokenized assets" },
  { id: "treasuries", label: "Treasuries" },
] as const;

/** A big figure with its label, for the tiles beside a chart. */
function Tile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="panel min-w-0 px-4 py-3.5">
      <p className="label">{label}</p>
      <p className="num mt-1.5 truncate text-[22px] leading-none tracking-[-0.02em]">{value}</p>
      {sub ? <p className="num mt-2 truncate text-[12.5px] text-muted">{sub}</p> : null}
    </div>
  );
}

/** A stacked history with its legend table on the right (below on narrow screens). */
function HistoryChart({ h, format, height = 280, legendWidth = 260, valueHead = "Latest", unit = "" }: { h: History; format: (n: number) => string; height?: number; legendWidth?: number; valueHead?: string; unit?: string }) {
  const series = h.series.map((s, i) => ({ key: s.id, label: s.symbol.length <= 6 && !unit ? s.symbol : s.name, color: SERIES[i]!, values: s.values, image: s.image }));
  return (
    <div className="@container">
      <div className="flex flex-col gap-x-6 gap-y-4 px-4 pb-4 pt-3 @[640px]:flex-row" style={{ "--lw": `${legendWidth}px` } as React.CSSProperties}>
      <div className="min-w-0 flex-1">
        <StackedArea times={h.times} series={[...series].reverse()} height={height} format={format} />
      </div>
      <div className="shrink-0 @[640px]:w-(--lw)">
      <LegendTable
        valueHead={valueHead}
        changeHead="30d"
        rows={[
          ...h.series.map((s, i) => ({ key: s.id, label: series[i]!.label, color: SERIES[i]!, image: s.image, value: format(s.latest ?? 0), change: s.change30d, href: s.href })),
          ...(h.other > 0 ? [{ key: "other", label: "Other", color: OTHER, value: format(h.other), change: null }] : []),
        ]}
        footer={
          <div className="mt-1.5 flex h-9 items-center gap-2.5 border-t border-line pt-1.5 text-[14px]">
            <span className="flex-1 text-muted">Total</span>
            <span className="num w-[72px] text-right text-[13.5px]">{format(h.total)}</span>
            <span className={`num w-[56px] text-right text-[13.5px] ${tone(h.totalChange30d)}`}>{pct(h.totalChange30d)}</span>
          </div>
        }
      />
      </div>
      </div>
    </div>
  );
}

const shareParts = (h: History, label: (s: HistorySeries) => string) => [
  ...h.series.map((s, i) => ({ key: s.id, label: label(s), color: SERIES[i]!, value: s.latest ?? 0 })),
  ...(h.other > 0 ? [{ key: "other", label: "Other", color: OTHER, value: h.other }] : []),
];

// ── Stablecoins ──────────────────────────────────────────────────────────────

type PegKey = "symbol" | "price" | "peg" | "marketCap" | "volume";
const PEG_COLUMNS: Record<PegKey, (r: PegRow) => number | string | null> = {
  symbol: (r) => r.symbol,
  price: (r) => r.price,
  peg: (r) => (r.pegBps === null ? null : Math.abs(r.pegBps)),
  marketCap: (r) => r.marketCap,
  volume: (r) => r.volume,
};

/** Distance from $1 as a bar either side of the peg, on a ±100 bps scale. */
function PegBar({ value }: { value: number | null }) {
  const on = useGrown();
  if (value === null) return <span className="text-faint">–</span>;
  const w = Math.min(50, (Math.abs(value) / 100) * 50);
  const c = Math.abs(value) > 50 ? "bg-down" : Math.abs(value) > 10 ? "bg-warn" : "bg-fg/40";
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="relative block h-[8px] w-[88px] rounded-full bg-raised">
        <span className="absolute inset-y-[-2px] left-1/2 w-px bg-line-strong" />
        <span className={`absolute inset-y-0 ${c} ${value >= 0 ? "rounded-r-full" : "rounded-l-full"}`} style={{ [value >= 0 ? "left" : "right"]: "50%", width: on ? `${w}%` : 0, transition: "width 0.7s var(--ease)" }} />
      </span>
      <span className={`num w-[62px] text-right ${pegTone(value)}`}>{bps(value)}</span>
    </span>
  );
}

function Stablecoins() {
  const { data, loading, failed } = useModule<{ history: History; pegs: PegRow[]; volume: number; change24h: number | null }>("stable-capital", {}, 600);
  const pegs = useMemo(() => (data?.pegs ?? []).filter((p) => p.pegBps !== null), [data]);
  const { rows, sort, onSort } = useSorted<PegRow, PegKey>(pegs, PEG_COLUMNS, { key: "marketCap", desc: true });
  if (loading) return <PageSkeleton chart={260} rows={8} />;
  if (!data) return <Empty title={failed ? "Could not load stablecoins" : "No data"} />;
  const h = data.history;
  const off = pegs.filter((p) => Math.abs(p.pegBps!) > 50);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <ChartCard title="Stablecoin supply" figure={compactNum(h.total)} change={h.totalChange30d} changeLabel=" 30d">
          <HistoryChart h={h} format={(n) => compactNum(n)} />
        </ChartCard>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
          <ChartCard title="Share of supply">
            <div className="flex items-center justify-center px-4 pb-5 pt-3">
              <Donut parts={shareParts(h, (s) => s.symbol)} size={188} center={compactNum(h.total)} sub={`${pegs.length} stablecoins`} />
            </div>
          </ChartCard>
          <div className="grid grid-cols-2 gap-3">
            <Tile label="24h volume" value={compactNum(data.volume)} sub={`${((data.volume / (h.total || 1)) * 100).toFixed(1)}% of supply`} />
            <Tile label="Off peg" value={<span className={off.length ? "text-down" : ""}>{off.length}</span>} sub={off.length ? off.map((o) => o.symbol).slice(0, 3).join(", ") : "All within 50 bps"} />
          </div>
        </div>
      </div>
      <DataTable
        minWidth={820}
        head={
          <>
            <Head id="symbol" label="Stablecoin" sort={sort} onSort={onSort} left className="min-w-[200px]" />
            <Head id="price" label="Price" sub="Latest" sort={sort} onSort={onSort} />
            <Head id="peg" label="Peg" sub="Distance from $1" sort={sort} onSort={onSort} />
            <Head label="Price" sub="View 7d" />
            <Head id="marketCap" label="Supply" sub="Latest" sort={sort} onSort={onSort} />
            <Head id="volume" label="Volume" sub="24h" sort={sort} onSort={onSort} />
          </>
        }
      >
        {rows.map((r) => (
          <tr key={r.id} className="row">
            <td className="h-11 px-3">
              <span className="flex items-center gap-2.5">
                <AssetIcon src={r.image} symbol={r.symbol} size={20} />
                <span className="text-[14px] font-semibold">{r.symbol}</span>
                <span className="min-w-0 max-w-[160px] truncate text-[12.5px] text-muted">{r.name}</span>
              </span>
            </td>
            <td className={CELL}>{r.price === null ? "–" : `$${r.price.toFixed(4)}`}</td>
            <td className={CELL}>
              <PegBar value={r.pegBps} />
            </td>
            <td className="h-11 px-3">
              <span className="flex justify-end">{r.spark.length > 1 ? <Sparkline data={r.spark} width={88} height={22} color="var(--muted)" /> : null}</span>
            </td>
            <td className={CELL}>{compactNum(r.marketCap)}</td>
            <td className={`${CELL} text-muted`}>{compactNum(r.volume)}</td>
          </tr>
        ))}
      </DataTable>
    </div>
  );
}

// ── Tokenized assets ─────────────────────────────────────────────────────────

type Board = "leaders" | "gainers" | "losers";

function RwaBoard({ title, type, board }: { title: string; type: "stock" | "etf"; board: Board }) {
  const { data, loading } = useModule<Rwa>("rwa", { type }, 600);
  const rows = useMemo(() => {
    const list = (data?.rows ?? []).filter((r) => (r.marketCap ?? 0) > 1e6);
    const sorted = board === "leaders" ? list : [...list].filter((r) => r.marketCapChange24h !== null).sort((a, b) => (board === "gainers" ? b.marketCapChange24h! - a.marketCapChange24h! : a.marketCapChange24h! - b.marketCapChange24h!));
    return sorted.slice(0, 10).map((r) => ({ key: r.id, label: r.name, sub: r.symbol, image: r.image, value: r.marketCap ?? 0, valueText: compactNum(r.marketCap), change: r.marketCapChange24h }));
  }, [data, board]);
  return (
    <ChartCard title={title} figure={data ? compactNum(data.totalMarketCap) : undefined}>
      <div key={board} className="settle pb-2 pt-2">{loading ? <Skeleton rows={6} height={40} shape="list" /> : <Leaderboard rows={rows} valueHead="Market cap" changeHead="24h" />}</div>
    </ChartCard>
  );
}

function Tokenized() {
  const stocks = useModule<{ history: History }>("tokenized", { type: "stock" }, 3600);
  const commodities = useModule<{ history: History }>("tokenized", { type: "commodity" }, 3600);
  const [board, setBoard] = useState<Board>("leaders");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 xl:grid-cols-2">
        {[
          { title: "Tokenized stocks", m: stocks },
          { title: "Tokenized commodities", m: commodities },
        ].map(({ title, m }) => (
          <ChartCard key={title} title={title} figure={m.data ? compactNum(m.data.history.total) : undefined} change={m.data?.history.totalChange30d} changeLabel=" 30d">
            {m.loading ? <Skeleton rows={1} height={220} shape="chart" /> : m.data ? <HistoryChart h={m.data.history} format={(n) => compactNum(n)} height={240} legendWidth={220} /> : <Empty title="Could not load" />}
          </ChartCard>
        ))}
      </div>
      <div className="flex items-center justify-between px-0.5">
        <h3 className="text-[14px] font-semibold tracking-[-0.01em]">Leaderboards</h3>
        <Segmented
          options={[
            { value: "leaders", label: "Leaders" },
            { value: "gainers", label: "Gainers" },
            { value: "losers", label: "Losers" },
          ]}
          value={board}
          onChange={setBoard}
          size="sm"
        />
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <RwaBoard title="Stocks by tokenized market cap" type="stock" board={board} />
        <RwaBoard title="ETFs by tokenized market cap" type="etf" board={board} />
      </div>
    </div>
  );
}

// ── Treasuries ───────────────────────────────────────────────────────────────

type CoKey = "name" | "holdings" | "value" | "entry" | "pnl" | "share";
type Company = TreasuryView["companies"][number];
const pnl = (c: Company) => (c.value && c.entry ? (c.value / c.entry - 1) * 100 : null);
const CO_COLUMNS: Record<CoKey, (c: Company) => number | string | null> = {
  name: (c) => c.name,
  holdings: (c) => c.holdings,
  value: (c) => c.value,
  entry: (c) => c.entry,
  pnl,
  share: (c) => c.supplyShare,
};

function Treasuries() {
  const [coin, setCoin] = useState("BTC");
  const { data, loading, failed } = useModule<TreasuryView>("treasury-capital", { coin }, 3600);
  const companies = useMemo(() => data?.companies ?? [], [data]);
  const { rows, sort, onSort } = useSorted<Company, CoKey>(companies, CO_COLUMNS, { key: "holdings", desc: true });
  const on = useGrown();
  const units = (n: number) => `${compactNum(n, "")} ${coin}`;
  const max = Math.max(1, ...companies.map((c) => c.holdings));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <Segmented
          options={[
            { value: "BTC", label: "Bitcoin" },
            { value: "ETH", label: "Ethereum" },
            { value: "SOL", label: "Solana" },
          ]}
          value={coin}
          onChange={setCoin}
        />
      </div>
      {loading ? (
        <PageSkeleton chart={260} rows={8} />
      ) : !data ? (
        <Empty title={failed ? "Could not load treasuries" : "No data"} />
      ) : (
        <div key={coin} className="settle flex flex-col gap-3">
          <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <ChartCard title={`${coin} held by public companies`} figure={units(data.totalHoldings ?? 0)} change={data.history.totalChange30d} changeLabel=" 30d">
              <HistoryChart h={data.history} format={(n) => compactNum(n, "")} valueHead={coin} unit={coin} />
            </ChartCard>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              <ChartCard title="Share of holdings">
                <div className="flex items-center justify-center px-4 pb-5 pt-3">
                  <Donut parts={shareParts(data.history, (s) => s.name)} size={188} center={units(data.totalHoldings ?? 0)} sub={`${companies.length} companies`} />
                </div>
              </ChartCard>
              <div className="grid grid-cols-2 gap-3">
                <Tile label="Worth" value={compactNum(data.totalValue)} />
                <Tile label="Of all supply" value={data.supplyShare === null ? "–" : `${data.supplyShare.toFixed(2)}%`} />
              </div>
            </div>
          </div>
          <DataTable
            minWidth={880}
            head={
              <>
                <Head label="#" className="w-10 !px-2" />
                <Head id="name" label="Company" sort={sort} onSort={onSort} left className="min-w-[220px]" />
                <Head id="holdings" label="Holdings" sub={coin} sort={sort} onSort={onSort} />
                <Head id="value" label="Value" sub="Latest" sort={sort} onSort={onSort} />
                <Head id="entry" label="Cost basis" sub="Total" sort={sort} onSort={onSort} />
                <Head id="pnl" label="Unrealized" sub="vs cost" sort={sort} onSort={onSort} />
                <Head id="share" label="Supply" sub={`Share of ${coin}`} sort={sort} onSort={onSort} />
              </>
            }
          >
            {rows.slice(0, 60).map((c, i) => (
              <tr key={`${c.name}${i}`} className="row">
                <td className="num h-11 w-10 px-2 text-center text-[12.5px] text-faint">{i + 1}</td>
                <td className="h-11 px-3">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-[14px] font-semibold">{c.name}</span>
                    <span className="num text-[12.5px] text-faint">{c.symbol}</span>
                    {c.country ? <span className="text-[12.5px] text-faint">{c.country}</span> : null}
                  </span>
                </td>
                <td className={CELL}>
                  <span className="inline-flex items-center gap-3">
                    <span className="block h-[5px] w-20 overflow-hidden rounded-full bg-raised">
                      <span className="block h-full rounded-full bg-accent/70" style={{ width: on ? `${(c.holdings / max) * 100}%` : 0, transition: "width 0.8s var(--ease)" }} />
                    </span>
                    {compactNum(c.holdings, "")}
                  </span>
                </td>
                <td className={CELL}>{compactNum(c.value)}</td>
                <td className={`${CELL} text-muted`}>{c.entry ? compactNum(c.entry) : "–"}</td>
                <td className={`${CELL} ${tone(pnl(c))}`}>{pct(pnl(c))}</td>
                <td className={CELL}>{c.supplyShare === null ? "–" : `${c.supplyShare.toFixed(3)}%`}</td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
    </div>
  );
}

/**
 * Where the money sits: stablecoin supply, tokenized stocks and commodities, and the coins public
 * companies hold. One page, three sections, with a bar to jump between them.
 */
export function CapitalView() {
  const [active, setActive] = useState<string>("stablecoins");
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(`capital-${s.id}`)).filter((e): e is HTMLElement => e !== null);
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (seen) setActive(seen.target.id.replace("capital-", ""));
    }, { rootMargin: "-20% 0px -70% 0px" });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return (
    <div>
      <nav className="sticky top-0 z-30 -mx-1 mb-3 flex gap-1 bg-bg px-1 py-2">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => document.getElementById(`capital-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className={`tap h-8 rounded-full px-3.5 text-[12.5px] ${active === s.id ? "bg-raised text-fg shadow-[0_0_0_1px_var(--line-strong)]" : "text-muted hover:text-fg"}`}
          >
            {s.label}
          </button>
        ))}
      </nav>
      {SECTIONS.map((s) => (
        <section key={s.id} id={`capital-${s.id}`} className="mb-8 scroll-mt-16">
          <h2 className="mb-3 px-0.5 text-[17px] font-semibold tracking-[-0.02em]">{s.label}</h2>
          {s.id === "stablecoins" ? <Stablecoins /> : s.id === "tokenized" ? <Tokenized /> : <Treasuries />}
        </section>
      ))}
      <SourceLine />
    </div>
  );
}
