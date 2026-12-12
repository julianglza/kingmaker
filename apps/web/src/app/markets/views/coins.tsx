"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useMemo, useState } from "react";
import { usd } from "@/components/home/modules-market";
import { useModule } from "@/components/home/use-module";
import { Segmented, Tabs } from "@/components/segmented";
import { AssetIcon, Avatar, Sparkline } from "@/components/ui";
import { ago, pct, price, tone } from "@/lib/format";
import { coinHref, type CoinRow } from "@/lib/screener-types";
import { CELL, Delta, Filter, Head, LeanBar, STICKY, useNow } from "./kit";
import { ScreenerView } from "./screener";
import { compactNum } from "@/components/charts";
import { DataTable, useGrown, useSorted } from "./shared";
import { SourceLine } from "@/components/attribution";

type Universe = "sources" | "top" | "pools";
type Preset = "overview" | "sources" | "returns" | "valuation";

const UNIVERSES: { value: Universe; label: string }[] = [
  { value: "sources", label: "Your sources' coins" },
  { value: "top", label: "Top 250" },
  { value: "pools", label: "DEX pools" },
];

const PRESETS: { value: Preset; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "sources", label: "Sources" },
  { value: "returns", label: "Returns" },
  { value: "valuation", label: "Valuation" },
];

type Key =
  | "rank"
  | "symbol"
  | "price"
  | "change1h"
  | "change24h"
  | "change7d"
  | "change30d"
  | "change1y"
  | "vsBtc"
  | "athChange"
  | "marketCap"
  | "fdv"
  | "mcFdv"
  | "volume"
  | "turnover"
  | "circulating"
  | "mentions7d"
  | "mentions30d"
  | "lean"
  | "peopleLong"
  | "peopleShort"
  | "openCalls"
  | "openReturn"
  | "hitRate"
  | "lastAt";

/** 30-day return against bitcoin's, in percentage points of relative performance. */
const relative = (c: CoinRow, btc: CoinRow | undefined) => (c.change30d === null || btc?.change30d == null ? null : ((1 + c.change30d / 100) / (1 + btc.change30d / 100) - 1) * 100);

function columns(btc: CoinRow | undefined): Record<Key, (c: CoinRow) => number | string | null> {
  return {
    rank: (c) => c.rank,
    symbol: (c) => c.symbol,
    price: (c) => c.price,
    change1h: (c) => c.change1h,
    change24h: (c) => c.change24h,
    change7d: (c) => c.change7d,
    change30d: (c) => c.change30d,
    change1y: (c) => c.change1y,
    vsBtc: (c) => relative(c, btc),
    athChange: (c) => c.athChange,
    marketCap: (c) => c.marketCap,
    fdv: (c) => c.fdv,
    mcFdv: (c) => (c.marketCap && c.fdv ? c.marketCap / c.fdv : null),
    volume: (c) => c.volume,
    turnover: (c) => (c.marketCap && c.volume ? c.volume / c.marketCap : null),
    circulating: (c) => c.circulatingShare,
    mentions7d: (c) => c.mentions7d,
    mentions30d: (c) => c.mentions30d,
    // Confluence: people over 7 days. The lean sorts by net share, then by how many people it rests on.
    lean: (c) => (c.peopleLong + c.peopleShort > 0 ? (c.peopleLong - c.peopleShort) / (c.peopleLong + c.peopleShort) + (c.peopleLong + c.peopleShort) / 1e4 : null),
    peopleLong: (c) => c.peopleLong || null,
    peopleShort: (c) => c.peopleShort || null,
    openCalls: (c) => c.openCalls,
    openReturn: (c) => c.openReturn,
    hitRate: (c) => c.hitRate,
    lastAt: (c) => c.lastAt,
  };
}

/** A count with a bar behind it, against the busiest coin in view. */
function Mentions({ n, max, on }: { n: number; max: number; on: boolean }) {
  if (!n) return <span className="text-faint">–</span>;
  return (
    <span className="inline-flex items-center justify-end gap-2.5">
      <span className="block h-[5px] w-12 overflow-hidden rounded-full bg-raised">
        <span className="block h-full rounded-full bg-accent/75" style={{ width: on ? `${(n / max) * 100}%` : 0, transition: "width 0.8s var(--ease)" }} />
      </span>
      <span className="w-6 text-right">{n}</span>
    </span>
  );
}

/** People on one side, with a bar against the most crowded side in view. The leading side reads stronger. */
function People({ n, max, side, lead, on }: { n: number; max: number; side: "long" | "short"; lead: boolean; on: boolean }) {
  if (!n) return <span className="text-faint">–</span>;
  return (
    <span className="inline-flex items-center justify-end gap-2.5">
      <span className="block h-[5px] w-10 overflow-hidden rounded-full bg-raised">
        <span className={`block h-full rounded-full ${side === "long" ? "bg-up" : "bg-down"} ${lead ? "" : "opacity-55"}`} style={{ width: on ? `${(n / max) * 100}%` : 0, transition: "width 0.8s var(--ease)" }} />
      </span>
      <span className={`w-5 text-right ${side === "long" ? "text-up" : "text-down"} ${lead ? "font-medium" : "opacity-75"}`}>{n}</span>
    </span>
  );
}

const ratio = (n: number | null) => (n === null ? "–" : `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`);

/**
 * Every coin in one table, read the way a research terminal reads it: pick the universe (the coins
 * your sources talk about, or the 250 largest), then a column set: an overview, what the sources
 * say, returns over time, or valuation. Any column sorts; any row opens the coin.
 */
const FIRST_ROWS = 24;

export function CoinsView({ initial }: { initial?: string } = {}) {
  const [universe, setUniverse] = useState<Universe>(initial === "pools" ? "pools" : "sources");
  const [preset, setPreset] = useState<Preset>("overview");
  const [q, setQ] = useState("");
  const { data, loading, failed } = useModule<CoinRow[]>("coins", { universe: universe === "top" ? "top" : "sources" }, 30);
  const router = useRouter();
  // Opening the tab draws the rows on screen first and the rest straight after, so the switch
  // itself is never held up by a long table.
  const [whole, setWhole] = useState(false);
  useEffect(() => startTransition(() => setWhole(true)), []);
  const now = useNow();
  const on = useGrown();
  const all = useMemo(() => data ?? [], [data]);
  const btc = all.find((c) => c.cgId === "bitcoin");
  const cols = useMemo(() => columns(btc), [btc]);
  const term = q.trim().toLowerCase();
  const shown = useMemo(() => (term ? all.filter((c) => c.symbol.toLowerCase().includes(term) || c.name.toLowerCase().includes(term)) : all), [all, term]);
  const { rows, sort, onSort, setSort } = useSorted<CoinRow, Key>(shown, cols, { key: "mentions30d", desc: true });

  function pickUniverse(next: Universe) {
    setUniverse(next);
    setSort(next === "top" ? { key: "rank", desc: false } : { key: "mentions30d", desc: true });
  }

  const h = <K extends Key>(id: K, label: string, sub?: string) => <Head id={id} label={label} sub={sub} sort={sort} onSort={onSort} />;
  const minWidth = preset === "sources" ? 1100 : preset === "valuation" ? 920 : 960;

  const cap = shown.reduce((a, c) => a + (c.marketCap ?? 0), 0);
  const moves = shown.filter((c) => c.change24h !== null);
  const avg = moves.length > 0 ? moves.reduce((a, c) => a + c.change24h!, 0) / moves.length : null;
  const up = moves.filter((c) => c.change24h! > 0).length;
  const week = shown.reduce((a, c) => a + c.mentions7d, 0);
  const maxMentions = Math.max(1, ...shown.map((c) => c.mentions30d));
  const maxPeople = Math.max(1, ...shown.map((c) => Math.max(c.peopleLong, c.peopleShort)));

  if (universe === "pools") {
    return (
      <>
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <Segmented options={UNIVERSES} value={universe} onChange={pickUniverse} />
        </div>
        <ScreenerView />
      </>
    );
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <Segmented options={UNIVERSES} value={universe} onChange={pickUniverse} />
        <div className="border-l border-line pl-4">
          <Tabs options={PRESETS} value={preset} onChange={setPreset} />
        </div>
        <Filter value={q} onChange={setQ} placeholder="Filter coins" />
      </div>
      {loading ? null : (
        <div className="mb-3 flex flex-wrap items-end gap-x-8 gap-y-2 px-0.5">
          {[
            ["Coins", String(shown.length)],
            ["Market cap", compactNum(cap)],
            ["Average 24h", <Delta key="a" value={avg} digits={2} />],
          ].map(([label, value]) => (
            <div key={label as string}>
              <p className="label">{label}</p>
              <p className="num mt-1 text-[22px] leading-none tracking-[-0.02em]">{value}</p>
            </div>
          ))}
          <div>
            <p className="label">Up · down, 24h</p>
            <div className="mt-1 flex items-center gap-2.5">
              <span className="num text-[22px] leading-none tracking-[-0.02em]">
                <span className="text-up">{up}</span>
                <span className="text-faint"> · </span>
                <span className="text-down">{moves.length - up}</span>
              </span>
              <span className="flex h-[5px] w-24 gap-px overflow-hidden rounded-full bg-raised">
                <span className="bg-up transition-[flex-grow] duration-700" style={{ flexGrow: on ? up : 0 }} />
                <span className="bg-down transition-[flex-grow] duration-700" style={{ flexGrow: on ? moves.length - up : 0 }} />
              </span>
            </div>
          </div>
          <div>
            <p className="label">Mentions, 7d</p>
            <p className="num mt-1 text-[22px] leading-none tracking-[-0.02em]">{week}</p>
          </div>
        </div>
      )}
      <DataTable
        minWidth={minWidth}
        tableKey={`${universe}-${preset}`}
        loading={loading}
        empty={rows.length === 0 ? (failed ? "Could not load coins" : term ? "No coin matches" : "No coins yet") : null}
        head={
          <>
            {/* On a phone the rank and the full name step aside, so the first numbers are in view. */}
            <Head id="rank" label="#" sort={sort} onSort={onSort} className="hidden w-12 !px-2 sm:table-cell" />
            <Head id="symbol" label="Coin" sort={sort} onSort={onSort} left sticky className="min-w-[112px] sm:min-w-[200px]" />
            {preset === "overview" ? (
              <>
                {h("price", "Price", "Latest")}
                {h("change24h", "Price", "Change 24h")}
                {h("change7d", "Price", "Change 7d")}
                {h("change30d", "Price", "Change 30d")}
                <Head label="Price" sub="View 7d" />
                {h("marketCap", "Market cap", "Latest")}
                {h("mentions30d", "Mentions", "30 days")}
                {h("lean", "Confluence", "People, 7d")}
              </>
            ) : preset === "sources" ? (
              <>
                {h("change24h", "Price", "Change 24h")}
                {h("mentions7d", "Mentions", "7 days")}
                {h("mentions30d", "Mentions", "30 days")}
                {h("peopleLong", "People long", "7 days")}
                {h("peopleShort", "People short", "7 days")}
                {h("openCalls", "Open calls", "Count")}
                {h("openReturn", "Open calls", "Avg return")}
                {h("hitRate", "Hit rate", "Resolved calls")}
                <Head label="Most active" sub="90 days" left />
                {h("lastAt", "Last call", "Ago")}
              </>
            ) : preset === "returns" ? (
              <>
                {h("change1h", "Return", "1h")}
                {h("change24h", "Return", "24h")}
                {h("change7d", "Return", "7d")}
                {h("change30d", "Return", "30d")}
                {h("change1y", "Return", "1y")}
                {h("vsBtc", "vs BTC", "30d")}
                {h("athChange", "From ATH", "Drawdown")}
              </>
            ) : (
              <>
                {h("price", "Price", "Latest")}
                {h("marketCap", "Market cap", "Circulating")}
                {h("fdv", "FDV", "Fully diluted")}
                {h("mcFdv", "MC / FDV", "Float")}
                {h("volume", "Volume", "24h")}
                {h("turnover", "Turnover", "Volume / MC")}
                {h("circulating", "Supply", "Circulating")}
              </>
            )}
          </>
        }
      >
        {(whole ? rows : rows.slice(0, FIRST_ROWS)).map((c, i) => {
          const href = coinHref(c);
          return (
            <tr key={c.cgId ?? c.assetId ?? i} className="row group cursor-pointer" onClick={() => router.push(href)}>
              <td className="num hidden h-11 w-12 px-2 text-center text-[12.5px] text-faint sm:table-cell">{c.rank ?? "–"}</td>
              <td className={`h-11 px-3 ${STICKY}`}>
                <Link href={href} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-2.5">
                  <AssetIcon src={c.image} symbol={c.symbol} size={20} />
                  <span className="text-[14px] font-semibold tracking-[-0.01em]">{c.symbol}</span>
                  <span className="hidden min-w-0 max-w-[150px] truncate text-[12.5px] text-muted sm:inline">{c.name}</span>
                </Link>
              </td>
              {preset === "overview" ? (
                <>
                  <td className={CELL}>{price(c.price)}</td>
                  <td className={CELL}>
                    <Delta value={c.change24h} />
                  </td>
                  <td className={CELL}>
                    <Delta value={c.change7d} />
                  </td>
                  <td className={CELL}>
                    <Delta value={c.change30d} />
                  </td>
                  <td className="h-11 px-3">
                    <span className="flex justify-end">{c.spark.length > 1 ? <Sparkline data={c.spark} width={104} height={28} fill /> : null}</span>
                  </td>
                  <td className={CELL}>{usd(c.marketCap)}</td>
                  <td className={CELL}>
                    <Mentions n={c.mentions30d} max={maxMentions} on={on} />
                  </td>
                  <td className={CELL}>
                    <LeanBar longs={c.peopleLong} shorts={c.peopleShort} on={on} what="people over 7 days" />
                  </td>
                </>
              ) : preset === "sources" ? (
                <>
                  <td className={CELL}>
                    <Delta value={c.change24h} />
                  </td>
                  <td className={`${CELL} ${c.mentions7d ? "" : "text-faint"}`}>{c.mentions7d || "–"}</td>
                  <td className={CELL}>
                    <Mentions n={c.mentions30d} max={maxMentions} on={on} />
                  </td>
                  <td className={CELL}>
                    <People n={c.peopleLong} max={maxPeople} side="long" lead={c.peopleLong >= c.peopleShort} on={on} />
                  </td>
                  <td className={CELL}>
                    <People n={c.peopleShort} max={maxPeople} side="short" lead={c.peopleShort > c.peopleLong} on={on} />
                  </td>
                  <td className={`${CELL} ${c.openCalls ? "" : "text-faint"}`}>{c.openCalls || "–"}</td>
                  <td className={CELL}>
                    <Delta value={c.openReturn} />
                  </td>
                  <td className={CELL}>
                    {c.hitRate === null ? (
                      <span className="text-faint">–</span>
                    ) : (
                      <span>
                        {c.hitRate.toFixed(0)}%<span className="ml-1 text-[11px] text-faint">of {c.resolved}</span>
                      </span>
                    )}
                  </td>
                  <td className="h-11 px-3">
                    {c.topCaller ? (
                      <span className="flex max-w-[170px] items-center gap-2">
                        <Avatar src={c.topCaller.avatar} name={c.topCaller.name} size={20} />
                        <span className="truncate text-[13.5px]">{c.topCaller.name}</span>
                        <span className="num text-[11px] text-faint">{c.topCaller.count}</span>
                      </span>
                    ) : (
                      <span className="text-faint">–</span>
                    )}
                  </td>
                  <td className={`${CELL} text-muted`}>{c.lastAt && now ? ago(c.lastAt, now) : "–"}</td>
                </>
              ) : preset === "returns" ? (
                <>
                  {[c.change1h, c.change24h, c.change7d, c.change30d, c.change1y].map((v, k) => (
                    <td key={k} className={CELL}>
                      <Delta value={v} />
                    </td>
                  ))}
                  <td className={CELL}>
                    <Delta value={relative(c, btc)} />
                  </td>
                  <td className={`${CELL} ${tone(c.athChange)}`}>{pct(c.athChange, 0)}</td>
                </>
              ) : (
                <>
                  <td className={CELL}>{price(c.price)}</td>
                  <td className={CELL}>{usd(c.marketCap)}</td>
                  <td className={`${CELL} text-muted`}>{usd(c.fdv)}</td>
                  <td className={CELL}>{ratio(c.marketCap && c.fdv ? c.marketCap / c.fdv : null)}</td>
                  <td className={CELL}>{usd(c.volume)}</td>
                  <td className={CELL}>{ratio(c.marketCap && c.volume ? c.volume / c.marketCap : null)}</td>
                  <td className={CELL}>
                    {c.circulatingShare === null ? (
                      <span className="text-faint">–</span>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <span className="block h-[5px] w-12 overflow-hidden rounded-full bg-raised">
                          <span className="block h-full rounded-full bg-fg/60" style={{ width: `${Math.min(100, c.circulatingShare)}%` }} />
                        </span>
                        {c.circulatingShare.toFixed(0)}%
                      </span>
                    )}
                  </td>
                </>
              )}
            </tr>
          );
        })}
      </DataTable>
      <SourceLine className="mt-3" />
    </>
  );
}
