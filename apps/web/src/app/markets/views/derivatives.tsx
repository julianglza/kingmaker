"use client";

import { useMemo, useState } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { fundingPct, usd } from "@/components/home/modules-market";
import { CELL, Head } from "./kit";
import { useModule } from "@/components/home/use-module";
import { AssetIcon, Skeleton } from "@/components/ui";
import { pct, price, tone } from "@/lib/format";
import type { DerivativeRow, Derivatives } from "@/lib/market";
import { Breadth, DataTable, dim, FADE, Figure, GROW, Lead, stagger, useGrown, useSorted } from "./shared";
import { SourceLine } from "@/components/attribution";

type Key = "symbol" | "price" | "change24h" | "openInterest" | "oiChange1h" | "oiChange24h" | "funding" | "volume";

const COLUMNS: Record<Key, (r: DerivativeRow) => number | string | null> = {
  symbol: (r) => r.symbol,
  price: (r) => r.price,
  change24h: (r) => r.change24h,
  openInterest: (r) => r.openInterest,
  oiChange1h: (r) => r.oiChange1h,
  oiChange24h: (r) => r.oiChange24h,
  funding: (r) => r.funding,
  volume: (r) => r.volume,
};

/** Funding for the largest markets as bars either side of zero: who is paying to hold which side. */
function FundingBars({ rows }: { rows: DerivativeRow[] }) {
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  // One market with funding far beyond the rest would shrink every other bar to a dot. The scale is
  // set by the rest, and a bar past it runs to the edge with a break in it: off the chart, and marked so.
  const sizes = rows.map((r) => Math.abs(r.funding ?? 0)).sort((a, b) => b - a);
  const rest = sizes.find((v, i) => i > 0 && v > 0 && v * 2.5 < sizes[i - 1]!) ?? null;
  const max = Math.max(rest !== null && sizes[0]! > rest * 2.5 ? rest : (sizes[0] ?? 0), 1e-9);
  return (
    <ul className="grid grid-cols-1 gap-x-8 border-t border-line px-4 py-2 @[760px]:grid-cols-2" onMouseLeave={() => setHover(null)}>
      {rows.map((r, i) => {
        const f = r.funding ?? 0;
        const beyond = Math.abs(f) > max * 1.001;
        const width = `${on ? Math.max(f === 0 ? 0 : 1.5, Math.min(1, Math.abs(f) / max) * 50) : 0}%`;
        // The break sits near the bar's outer end, on whichever side it grows toward.
        const cut = beyond ? `linear-gradient(${f >= 0 ? "90deg" : "270deg"}, #000 78%, transparent 78%, transparent 84%, #000 84%)` : undefined;
        return (
          <li key={r.id} className={`stagger flex h-8 min-w-0 items-center gap-2.5 ${FADE} ${dim(hover, r.id)}`} style={stagger(i)} onMouseEnter={() => setHover(r.id)} title={beyond ? `${r.name}: far beyond the others, so its bar is cut short` : r.name}>
            <span className="flex w-[76px] shrink-0 items-center gap-2">
              <AssetIcon src={r.image} symbol={r.symbol} size={16} />
              <span className="truncate text-[13.5px] font-semibold">{r.symbol}</span>
            </span>
            <span className="relative h-full min-w-6 flex-1">
              <span className="absolute inset-y-1 left-1/2 w-px bg-line-strong" />
              <span className={`absolute top-1/2 h-[5px] -translate-y-1/2 ${GROW} ${f >= 0 ? "left-1/2 rounded-r-full bg-up" : "right-1/2 rounded-l-full bg-down"}`} style={{ width, transitionDelay: `${Math.min(i, 12) * 22}ms`, maskImage: cut }} />
            </span>
            <span className={`num w-[70px] shrink-0 text-right text-[13.5px] ${tone(r.funding)}`}>{fundingPct(r.funding)}</span>
            <span className="num w-[64px] shrink-0 text-right text-[12.5px] text-muted">{usd(r.openInterest)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function DerivativesView({ embedded = false }: { embedded?: boolean }) {
  const { data, loading, failed } = useModule<Derivatives>("derivatives", {}, 300);
  const all = useMemo(() => data?.rows ?? [], [data]);
  const { rows, sort, onSort } = useSorted<DerivativeRow, Key>(all, COLUMNS, { key: "openInterest", desc: true });
  const on = useGrown();
  const stats = useMemo(() => {
    const funded = all.filter((r) => r.funding !== null && (r.openInterest ?? 0) > 0);
    const weight = funded.reduce((s, r) => s + r.openInterest!, 0);
    return {
      oi: all.reduce((s, r) => s + (r.openInterest ?? 0), 0),
      funding: weight > 0 ? funded.reduce((s, r) => s + r.funding! * r.openInterest!, 0) / weight : null,
      positive: all.filter((r) => (r.funding ?? 0) > 0).length,
      negative: all.filter((r) => (r.funding ?? 0) < 0).length,
    };
  }, [all]);
  const largest = useMemo(() => [...all].sort((a, b) => (b.openInterest ?? 0) - (a.openInterest ?? 0)).slice(0, 16), [all]);
  const hasChange = data?.source === "underlyings";
  return (
    <>
      {loading ? (
        <section className="panel mb-3 overflow-hidden">
          <Skeleton rows={8} height={30} shape="list" />
        </section>
      ) : all.length === 0 ? null : (
        <Lead>
          {embedded ? null : (
            <div className="flex flex-wrap items-center gap-x-9 gap-y-3 px-4 py-3.5">
              <Figure label="Open interest">
                <AnimatedNumber value={stats.oi} format={usd} />
              </Figure>
              <Figure label="Avg funding" small color={tone(stats.funding)}>
                {fundingPct(stats.funding)}
              </Figure>
              <span className="ml-auto">
                <Breadth up={stats.positive} down={stats.negative} label="Funding" on={on} />
              </span>
            </div>
          )}
          <div className={embedded ? "-mt-px" : ""}>
            <FundingBars rows={largest} />
          </div>
        </Lead>
      )}
      <DataTable
        minWidth={860}
        loading={loading}
        empty={all.length === 0 ? (failed ? "Could not load derivatives" : "No derivatives data") : null}
        head={
          <>
            <Head id="symbol" label="Asset" sort={sort} onSort={onSort} left />
            <Head id="price" label="Price" sort={sort} onSort={onSort} />
            <Head id="change24h" label="24h" sort={sort} onSort={onSort} />
            <Head id="openInterest" label="Open interest" sort={sort} onSort={onSort} />
            <Head id="oiChange1h" label="OI 1h" sort={sort} onSort={onSort} />
            <Head id="oiChange24h" label="OI 24h" sort={sort} onSort={onSort} />
            <Head id="funding" label="Funding" sort={sort} onSort={onSort} />
            <Head id="volume" label="Volume" sort={sort} onSort={onSort} />
          </>
        }
      >
        {rows.map((r) => (
          <tr key={r.id} className="row">
            <td className="h-11 px-3">
              <span className="flex items-center gap-2.5">
                <AssetIcon src={r.image} symbol={r.symbol} size={20} />
                <span className="text-[14px] font-semibold">{r.symbol}</span>
                <span className="hidden max-w-[160px] truncate text-[12.5px] text-faint sm:inline">{r.name === r.symbol ? "" : r.name}</span>
              </span>
            </td>
            <td className={CELL}>{price(r.price)}</td>
            <td className={`${CELL} ${tone(r.change24h)}`}>{pct(r.change24h)}</td>
            <td className={CELL}>{usd(r.openInterest)}</td>
            <td className={`${CELL} ${tone(r.oiChange1h)}`}>{hasChange ? pct(r.oiChange1h, 2) : "–"}</td>
            <td className={`${CELL} ${tone(r.oiChange24h)}`}>{hasChange ? pct(r.oiChange24h, 2) : "–"}</td>
            <td className={`${CELL} ${tone(r.funding)}`} title="Per funding interval, not annualized">
              {fundingPct(r.funding)}
            </td>
            <td className={`${CELL} text-muted`}>{usd(r.volume)}</td>
          </tr>
        ))}
      </DataTable>
      <SourceLine className="mt-3" />
    </>
  );
}
