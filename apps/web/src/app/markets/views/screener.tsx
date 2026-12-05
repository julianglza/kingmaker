"use client";

import { useEffect, useMemo, useState } from "react";
import { age, BuySell, SCREENER_PRESETS, usd } from "@/components/home/modules-market";
import { CELL, Head } from "./kit";
import { useModule } from "@/components/home/use-module";
import { Segmented } from "@/components/segmented";
import { AssetIcon, Skeleton } from "@/components/ui";
import { pct, price, tone } from "@/lib/format";
import type { ScreenerPool } from "@/lib/market";
import { Breadth, DataTable, dim, FADE, Figure, Lead, Split, stagger, tint, useGrown, useSorted } from "./shared";
import { SourceLine } from "@/components/attribution";

const NETWORKS = [
  { value: "solana", label: "Solana" },
  { value: "base", label: "Base" },
  { value: "eth", label: "Ethereum" },
];

const LIQUIDITY = [
  { value: "10000", label: "$10K+" },
  { value: "100000", label: "$100K+" },
  { value: "1000000", label: "$1M+" },
];

/** "listed" keeps the order the chosen preset returned. */
type Key = "listed" | "name" | "price" | "change1h" | "change24h" | "volume24h" | "liquidity" | "fdv" | "pressure" | "createdAt";

const COLUMNS: Partial<Record<Key, (p: ScreenerPool) => number | string | null>> = {
  name: (p) => p.name,
  price: (p) => p.price,
  change1h: (p) => p.change1h,
  change24h: (p) => p.change24h,
  volume24h: (p) => p.volume24h,
  liquidity: (p) => p.liquidity,
  fdv: (p) => p.fdv,
  pressure: (p) => ((p.buys24h ?? 0) + (p.sells24h ?? 0) > 0 ? (p.buys24h ?? 0) / ((p.buys24h ?? 0) + (p.sells24h ?? 0)) : null),
  createdAt: (p) => (p.createdAt ? new Date(p.createdAt).getTime() : null),
};

const link = (p: ScreenerPool) => `https://www.geckoterminal.com/${p.network}/pools/${p.address}`;
const move = (n: number | null) => pct(n, Math.abs(n ?? 0) >= 100 ? 0 : 1);

export function ScreenerView() {
  const [preset, setPreset] = useState("h6_trending");
  const [network, setNetwork] = useState("solana");
  const [liquidity, setLiquidity] = useState("100000");
  const { data, loading, failed } = useModule<ScreenerPool[]>("screener", { network, sort: preset, liquidity }, 120);
  // Pool age is measured on the client so a cached response never shows a stale age.
  const [now, setNow] = useState(0);
  useEffect(() => setNow(Date.now()), [data]);
  const all = useMemo(() => data ?? [], [data]);
  const { rows, sort, onSort, setSort } = useSorted<ScreenerPool, Key>(all, COLUMNS, { key: "listed", desc: true });
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const query = `${network}${preset}${liquidity}`;
  // A new preset is a new list: show it in the order it came.
  useEffect(() => setSort({ key: "listed", desc: true }), [query, setSort]);
  const heat = useMemo(() => [...all].filter((p) => p.change24h !== null).sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0)).slice(0, 8), [all]);
  const volume = all.reduce((s, p) => s + (p.volume24h ?? 0), 0);
  const up = all.filter((p) => (p.change24h ?? 0) > 0).length;
  const down = all.filter((p) => (p.change24h ?? 0) < 0).length;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="scroll-x min-w-0 rounded-lg">
          <Segmented options={SCREENER_PRESETS} value={preset} onChange={setPreset} />
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Segmented options={NETWORKS} value={network} onChange={setNetwork} />
          <Segmented options={LIQUIDITY} value={liquidity} onChange={setLiquidity} />
        </div>
      </div>
      <Split
        wide
        lead={
          <>
      {loading ? (
        <div className="mb-3">
          <Skeleton rows={1} height={120} />
        </div>
      ) : all.length === 0 ? null : (
        <Lead>
          <div className="flex flex-wrap items-center gap-x-9 gap-y-3 px-4 py-3.5">
            <Figure label="Volume">{usd(volume)}</Figure>
            <Figure label="Pools" small>
              {all.length}
            </Figure>
            <span className="ml-auto">
              <Breadth up={up} down={down} label="24h" on={on} />
            </span>
          </div>
          {heat.length >= 4 ? (
            <div key={query} className="grid grid-cols-2 gap-1.5 px-3 pb-3 @[420px]:grid-cols-4 @[760px]:grid-cols-8" onMouseLeave={() => setHover(null)}>
              {heat.map((p, i) => (
                <a
                  key={p.address}
                  href={link(p)}
                  target="_blank"
                  rel="noreferrer"
                  onMouseEnter={() => setHover(p.address)}
                  title={p.name}
                  className={`stagger tap flex h-[46px] min-w-0 flex-col justify-center rounded-[10px] px-2.5 leading-tight ${FADE} ${dim(hover, p.address)}`}
                  style={{ ...stagger(i), background: tint(p.change24h, 60, 8, 26) }}
                >
                  <span className="truncate text-[12.5px] font-semibold">{p.symbol ?? p.name}</span>
                  <span className={`num truncate text-[12.5px] ${tone(p.change24h)}`}>{move(p.change24h)}</span>
                </a>
              ))}
            </div>
          ) : null}
        </Lead>
      )}
          </>
        }
      >
      <DataTable
        minWidth={920}
        tableKey={query}
        loading={loading}
        empty={all.length === 0 ? (failed ? "Could not load pools" : "No pools match") : null}
        head={
          <>
            <Head id="name" label="Pool" sort={sort} onSort={onSort} left />
            <Head id="price" label="Price" sort={sort} onSort={onSort} />
            <Head id="change1h" label="1h" sort={sort} onSort={onSort} />
            <Head id="change24h" label="24h" sort={sort} onSort={onSort} />
            <Head id="volume24h" label="Volume" sort={sort} onSort={onSort} />
            <Head id="liquidity" label="Liquidity" sort={sort} onSort={onSort} />
            <Head id="fdv" label="FDV" sort={sort} onSort={onSort} />
            <Head id="pressure" label="Buys / sells" sort={sort} onSort={onSort} />
            <Head id="createdAt" label="Age" sort={sort} onSort={onSort} />
          </>
        }
      >
        {rows.map((p) => (
          <tr key={p.address} className="row">
            <td className="h-11 px-3">
              <a href={link(p)} target="_blank" rel="noreferrer" className="tap flex items-center gap-2.5">
                <AssetIcon src={p.image} symbol={p.symbol ?? p.name} size={20} />
                <span className="max-w-[220px] truncate text-[14px] font-semibold">{p.name}</span>
              </a>
            </td>
            <td className={CELL}>{price(p.price)}</td>
            <td className={`${CELL} ${tone(p.change1h)}`}>{move(p.change1h)}</td>
            <td className={`${CELL} ${tone(p.change24h)}`}>{move(p.change24h)}</td>
            <td className={CELL}>{usd(p.volume24h)}</td>
            <td className={`${CELL} text-muted`}>{usd(p.liquidity)}</td>
            <td className={`${CELL} text-muted`}>{usd(p.fdv)}</td>
            <td className={CELL}>
              <span className="inline-flex items-center justify-end gap-2">
                <span className="text-[12.5px] text-faint">
                  {(p.buys24h ?? 0).toLocaleString("en-US")} / {(p.sells24h ?? 0).toLocaleString("en-US")}
                </span>
                <BuySell buys={p.buys24h} sells={p.sells24h} />
              </span>
            </td>
            <td className={`${CELL} text-muted`}>{age(p.createdAt, now)}</td>
          </tr>
        ))}
      </DataTable>
      </Split>
      <SourceLine source="geckoterminal" className="mt-3" />
    </>
  );
}
