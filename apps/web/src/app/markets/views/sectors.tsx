"use client";

import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { BarList, ChartCard, IndexedLines, Leaderboard, LegendTable, OTHER, SERIES, compactNum } from "@/components/charts";
import { useModule } from "@/components/home/use-module";
import { Segmented } from "@/components/segmented";
import { AssetIcon, Empty, PageSkeleton, Sparkline } from "@/components/ui";
import { pct, price, tone } from "@/lib/format";
import type { SectorBoard, SectorRow } from "@/lib/sector-types";
import { coinHref } from "@/lib/screener-types";
import { CELL, Delta, Head, LeanBar } from "./kit";
import { DataTable, GROW, stagger, useGrown, useSorted } from "./shared";
import { SourceLine } from "@/components/attribution";

export type SectorPeriod = "24h" | "7d" | "30d";
export const SECTOR_PERIODS: { value: SectorPeriod; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
];
const ret = (s: SectorRow, p: SectorPeriod) => (p === "24h" ? s.change24h : p === "7d" ? s.change7d : s.change30d);
const color = (s: SectorRow) => (s.slot === null ? OTHER : SERIES[s.slot]!);

/** The sectors as one ranked, diverging bar chart; the zero line sits where the data puts it. */
export function SectorBars({ data, period, onOpen }: { data: SectorRow[]; period: SectorPeriod; onOpen?: () => void }) {
  const on = useGrown();
  const rows = data.map((s) => ({ s, v: ret(s, period) })).sort((a, b) => (b.v ?? -Infinity) - (a.v ?? -Infinity));
  const values = rows.map((r) => r.v ?? 0);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100;
  return (
    <ul className="flex flex-col gap-1">
      {rows.map(({ s, v }) => {
        const w = v === null ? 0 : (Math.abs(v) / span) * 100;
        return (
          <li key={s.id}>
            <button type="button" onClick={onOpen} className="tap press-row group grid w-full grid-cols-[112px_minmax(0,1fr)_60px] items-center gap-3 rounded-md px-1 py-1.5 text-left hover:bg-hover">
              <span className="truncate text-[13.5px] text-fg/85 group-hover:text-fg">{s.name}</span>
              <span className="relative h-[12px]">
                <span className="absolute inset-y-[-3px] w-px bg-line-strong" style={{ left: `${zero}%` }} />
                <span
                  className={`absolute inset-y-0 ${GROW} ${v !== null && v >= 0 ? "rounded-r-[4px] bg-up/85" : "rounded-l-[4px] bg-down/85"}`}
                  style={v !== null && v >= 0 ? { left: `${zero}%`, width: on ? `${w}%` : 0 } : { right: `${100 - zero}%`, width: on ? `${w}%` : 0 }}
                />
              </span>
              <Delta value={v} digits={2} className="num text-right text-[13.5px]" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type Key = "name" | "marketCap" | "change24h" | "change7d" | "change30d" | "volume" | "lean";
const COLUMNS: Record<Key, (s: SectorRow) => number | string | null> = {
  name: (s) => s.name,
  marketCap: (s) => s.marketCap,
  change24h: (s) => s.change24h,
  change7d: (s) => s.change7d,
  change30d: (s) => s.change30d,
  volume: (s) => s.volume,
  lean: (s) => (s.longs + s.shorts > 0 ? s.longs + s.shorts : null),
};

/**
 * Where your sources lean, sector by sector: the people standing long gather left of the centre
 * line and the people standing short right of it, so the shape is the lean. Each person counts
 * once per side in a sector, whatever coins they are on. The icons are the coins driving it.
 */
function SectorLean({ sectors, onOpen }: { sectors: SectorRow[]; onOpen: (id: string) => void }) {
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const rows = sectors.filter((s) => s.longs + s.shorts > 0).sort((a, b) => b.longs + b.shorts - (a.longs + a.shorts));
  const max = Math.max(1, ...rows.map((s) => Math.max(s.longs, s.shorts)));
  if (rows.length === 0) return <p className="px-4 pb-4 pt-2 text-[12.5px] text-faint">Nobody took a side on a coin in these sectors this week.</p>;
  const half = Math.ceil(rows.length / 2);
  return (
    <div className="grid gap-x-10 px-4 pb-4 pt-2 lg:grid-cols-2" onMouseLeave={() => setHover(null)}>
      {[rows.slice(0, half), rows.slice(half)].map((col, k) => (
        <ul key={k}>
          {col.map((s, i) => {
            const net = s.longs - s.shorts;
            return (
              <li key={s.id} className="stagger" style={{ ...stagger(k * half + i), opacity: hover && hover !== s.id ? 0.4 : 1, transition: "opacity 0.16s var(--ease)" }} onMouseEnter={() => setHover(s.id)}>
                <button
                  type="button"
                  onClick={() => onOpen(s.id)}
                  title={`${s.name}: ${s.longs} ${s.longs === 1 ? "person" : "people"} long, ${s.shorts} short over 7 days`}
                  className="tap press-row grid h-9 w-full grid-cols-[minmax(0,118px)_minmax(0,1fr)_minmax(0,1fr)_64px] items-center gap-2 rounded-md px-1 text-left hover:bg-hover"
                >
                  <span className="truncate text-[13px] text-fg/85">{s.name}</span>
                  <span className="flex items-center justify-end gap-1.5 border-r border-line-strong pr-1">
                    <span className={`num text-[12px] text-up ${net >= 0 ? "font-medium" : "opacity-75"}`}>{s.longs || ""}</span>
                    <span className={`h-[9px] rounded-l-full bg-up ${net >= 0 ? "" : "opacity-55"} ${GROW}`} style={{ width: on ? `${(s.longs / max) * 100}%` : 0 }} />
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className={`h-[9px] rounded-r-full bg-down ${net < 0 ? "" : "opacity-55"} ${GROW}`} style={{ width: on ? `${(s.shorts / max) * 100}%` : 0 }} />
                    <span className={`num text-[12px] text-down ${net < 0 ? "font-medium" : "opacity-75"}`}>{s.shorts || ""}</span>
                  </span>
                  <span className="flex items-center justify-end" style={{ "--face-wait": `${420 + (k * half + i) * 26}ms` } as React.CSSProperties}>
                    {s.leaders.map((c, n) => (
                      <span key={c.symbol} title={`${c.symbol}: ${c.longs} long, ${c.shorts} short`} className={`face-in rounded-full ring-2 ring-surface ${n > 0 ? "-ml-1.5" : ""}`} style={{ zIndex: 3 - n, "--i": n } as React.CSSProperties}>
                        <AssetIcon src={c.image} symbol={c.symbol} size={18} />
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ))}
    </div>
  );
}

/** The ten largest coins of a sector, opened under its row. */
function Members({ sector }: { sector: SectorRow }) {
  return (
    <div className="settle grid gap-x-6 px-4 pb-3 pt-1 md:grid-cols-2">
      {sector.coins.slice(0, 10).map((c) => (
        <Link key={c.cgId} href={coinHref(c)} className="row flex h-10 items-center gap-2.5 rounded-md px-2 text-[13.5px]">
          <AssetIcon src={c.image} symbol={c.symbol} size={18} />
          <span className="text-[14px] font-semibold">{c.symbol}</span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-faint">{c.name}</span>
          {c.longs + c.shorts > 0 ? <LeanBar longs={c.longs} shorts={c.shorts} width={28} what="people over 7 days" /> : null}
          <span className="num w-[72px] text-right text-muted">{price(c.price)}</span>
          <span className="num w-[56px] text-right">
            <Delta value={c.change7d} />
          </span>
        </Link>
      ))}
    </div>
  );
}

/**
 * Sectors as CoinGecko classifies them, each measured by its 25 largest coins weighted by market
 * cap: a week of performance on one chart, sizes beside the week's movers, and a table that opens
 * each sector onto its coins.
 */
export function SectorsView() {
  const { data, loading, failed } = useModule<SectorBoard>("sectors-board", {}, 600);
  const [focus, setFocus] = useState<string | null>(null);
  const [side, setSide] = useState<"gainers" | "losers">("gainers");
  const [open, setOpen] = useState<string | null>(null);
  const sectors = useMemo(() => data?.sectors ?? [], [data]);
  const { rows, sort, onSort } = useSorted<SectorRow, Key>(sectors, COLUMNS, { key: "change7d", desc: true });
  const plotted = sectors.filter((s) => s.slot !== null && s.week.length > 1);
  const movers = useMemo(() => {
    const seen = new Map<string, { c: SectorRow["coins"][number]; sector: string }>();
    for (const s of sectors) for (const c of s.coins) if (!seen.has(c.cgId) && c.change7d !== null && (c.marketCap ?? 0) > 5e7) seen.set(c.cgId, { c, sector: s.name });
    const list = [...seen.values()].sort((a, b) => (side === "gainers" ? b.c.change7d! - a.c.change7d! : a.c.change7d! - b.c.change7d!));
    return list.slice(0, 8).map(({ c, sector }) => ({ key: c.cgId, label: c.symbol, sub: sector, image: c.image, href: coinHref(c), value: Math.abs(c.change7d!), valueText: price(c.price), change: c.change7d }));
  }, [sectors, side]);

  if (loading) return <PageSkeleton chart={300} pair rows={10} />;
  if (!data || sectors.length === 0) return <Empty title={failed ? "Could not load sectors" : "No sector data"} />;

  return (
    <div className="flex flex-col gap-3">
      <ChartCard title="Sector performance" figure="last 7 days">
        <div className="grid gap-x-6 gap-y-3 px-4 pb-4 pt-3 lg:grid-cols-[minmax(0,1fr)_280px]">
          <IndexedLines times={data.times} series={plotted.map((s) => ({ key: s.id, label: s.name, color: color(s), values: s.week }))} height={300} highlight={focus} />
          <LegendTable
            valueHead="7d"
            changeHead="30d"
            highlight={focus}
            onHighlight={setFocus}
            rows={[...plotted].sort((a, b) => (b.change7d ?? -Infinity) - (a.change7d ?? -Infinity)).map((s) => ({ key: s.id, label: s.name, color: color(s), value: pct(s.change7d, 2), change: s.change30d }))}
          />
        </div>
      </ChartCard>

      <div className="grid gap-3 lg:grid-cols-2">
        <ChartCard title="Market cap by sector">
          <div className="px-4 pb-5 pt-3">
            <BarList rows={[...sectors].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0)).map((s) => ({ key: s.id, label: s.name, value: s.marketCap ?? 0, color: color(s) }))} />
          </div>
        </ChartCard>
        <ChartCard
          title="Biggest movers this week"
          controls={
            <Segmented
              size="sm"
              options={[
                { value: "gainers", label: "Gainers" },
                { value: "losers", label: "Losers" },
              ]}
              value={side}
              onChange={setSide}
            />
          }
        >
          <div key={side} className="settle pb-2 pt-2">
            <Leaderboard rows={movers} valueHead="Price" changeHead="7d" limit={8} />
          </div>
        </ChartCard>
      </div>

      <ChartCard title="Lean by sector" figure="people long · short, last 7 days">
        <SectorLean
          sectors={sectors}
          onOpen={(id) => {
            setOpen(id);
            // The sector's row opens in the table below; bring it into view.
            requestAnimationFrame(() => document.getElementById(`sector-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
          }}
        />
      </ChartCard>

      <DataTable
        minWidth={940}
        head={
          <>
            <Head id="name" label="Sector" sort={sort} onSort={onSort} left className="min-w-[230px]" />
            <Head id="marketCap" label="Market cap" sub="Latest" sort={sort} onSort={onSort} />
            <Head id="change24h" label="Return" sub="24h" sort={sort} onSort={onSort} />
            <Head id="change7d" label="Return" sub="7d" sort={sort} onSort={onSort} />
            <Head id="change30d" label="Return" sub="30d" sort={sort} onSort={onSort} />
            <Head label="Index" sub="7 days" />
            <Head id="volume" label="Volume" sub="24h" sort={sort} onSort={onSort} />
            <Head id="lean" label="Confluence" sub="People, 7d" sort={sort} onSort={onSort} />
          </>
        }
      >
        {rows.map((s) => {
          const isOpen = open === s.id;
          return (
            <Fragment key={s.id}>
              <tr id={`sector-${s.id}`} className={`row group cursor-pointer ${isOpen ? "bg-raised/50" : ""}`} onClick={() => setOpen(isOpen ? null : s.id)} aria-expanded={isOpen}>
                <td className="h-11 px-3">
                  <span className="flex items-center gap-3">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color(s) }} />
                    <span className="flex shrink-0 items-center">
                      {s.icons.map((src, k) => (
                        <span key={k} className={`rounded-full ring-2 ring-surface ${k > 0 ? "-ml-1.5" : ""}`} style={{ zIndex: 3 - k }}>
                          <AssetIcon src={src} symbol={s.name} size={18} />
                        </span>
                      ))}
                    </span>
                    <span className="text-[14px] font-semibold">{s.name}</span>
                    <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className={`text-faint transition-transform duration-300 ease-out-soft ${isOpen ? "rotate-180" : ""}`}>
                      <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </td>
                <td className={CELL}>{compactNum(s.marketCap)}</td>
                <td className={`${CELL} ${tone(s.change24h)}`}>{pct(s.change24h, 2)}</td>
                <td className={`${CELL} ${tone(s.change7d)}`}>{pct(s.change7d, 2)}</td>
                <td className={`${CELL} ${tone(s.change30d)}`}>{pct(s.change30d, 2)}</td>
                <td className="h-11 px-3">
                  <span className="flex justify-end">{s.week.length > 1 ? <Sparkline data={s.week} width={96} height={24} /> : null}</span>
                </td>
                <td className={`${CELL} text-muted`}>{compactNum(s.volume)}</td>
                <td className={CELL}>
                  <LeanBar longs={s.longs} shorts={s.shorts} what="people over 7 days" />
                </td>
              </tr>
              {isOpen ? (
                <tr>
                  <td colSpan={8} className="bg-raised/30 p-0">
                    <Members sector={s} />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
      </DataTable>
      <SourceLine note="Returns are weighted by market cap across each sector's 25 largest coins." />
    </div>
  );
}
