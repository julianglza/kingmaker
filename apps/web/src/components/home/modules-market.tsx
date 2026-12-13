"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { compactUsd, pct, price, tone } from "@/lib/format";
import type { CoinCard, Derivatives, Rwa, ScreenerPool, Stablecoins, Treasuries } from "@/lib/market";
import type { WatchRow } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { Segmented } from "../segmented";
import { Select } from "../select";
import { AssetIcon, Empty, Skeleton } from "../ui";
import { Frame, useConfig, type ModuleDef } from "./frame";
import { useModule } from "./use-module";
import { Attribution } from "../attribution";

// ── Shared pieces, also used by the market pages ─────────────────────────────

/** A large plain number: 1.28M, 852.5K, 44,000. */
export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e5) return `${(n / 1e3).toFixed(1)}K`;
  return n.toLocaleString("en-US", { maximumFractionDigits: abs < 100 ? 2 : 0 });
}

/** Dollars, compact, with trillions (the shared formatter stops at billions). */
export function usd(n: number | null | undefined): string {
  if (n !== null && n !== undefined && Number.isFinite(n) && Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  return compactUsd(n);
}

/** Funding as CoinGecko reports it: percent per funding interval, shown raw. */
export function fundingPct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return `${n > 0 ? "+" : ""}${n.toFixed(4)}%`;
}

/** Distance from the peg in basis points. */
export function bps(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  const r = Math.round(n);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)} bps`;
}

/** Peg colour: quiet inside ±10 bps, amber to ±50, red beyond. */
export function pegTone(n: number | null | undefined): string {
  if (n === null || n === undefined) return "text-faint";
  const abs = Math.abs(n);
  return abs > 50 ? "text-down" : abs > 10 ? "text-warn" : "text-muted";
}

/** How long ago a pool was created, from an ISO date. */
export function age(iso: string | null, now: number): string {
  if (!iso || !now) return "–";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 60) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 730) return `${Math.floor(s / (86400 * 30))}mo`;
  return `${(s / (86400 * 365)).toFixed(1)}y`;
}

/** Buys against sells as one thin two-colour bar. */
export function BuySell({ buys, sells, className = "w-16" }: { buys: number | null; sells: number | null; className?: string }) {
  const b = buys ?? 0;
  const s = sells ?? 0;
  if (b + s === 0) return <span className={`inline-block h-1 rounded-full bg-raised ${className}`} />;
  return (
    <span className={`inline-flex h-1 gap-px overflow-hidden rounded-full ${className}`} title={`${b.toLocaleString("en-US")} buys · ${s.toLocaleString("en-US")} sells`}>
      <span className="bg-up" style={{ flex: b }} />
      <span className="bg-down" style={{ flex: s }} />
    </span>
  );
}

/** A filled bar for one share of a whole. */
export function ShareBar({ value, max = 100, color = "var(--accent)" }: { value: number | null; max?: number; color?: string }) {
  const ratio = value === null || max <= 0 ? 0 : Math.min(1, Math.max(0, value / max));
  return (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-raised">
      <span className="block h-full rounded-full transition-[width] duration-700 ease-out-soft" style={{ width: `${ratio * 100}%`, background: color }} />
    </span>
  );
}

export const SCREENER_PRESETS = [
  { value: "h6_trending", label: "Trending" },
  { value: "h24_volume_usd_desc", label: "Top volume" },
  { value: "pool_created_at_desc", label: "New" },
  { value: "h24_price_change_percentage_desc", label: "Gainers" },
];

export const RWA_TABS = [
  { value: "stock", label: "Stocks" },
  { value: "commodity", label: "Commodities" },
  { value: "etf", label: "ETFs" },
];

export const TREASURY_TABS = ["BTC", "ETH", "SOL"].map((v) => ({ value: v, label: v }));

/** Table cells shared by the market pages: 40px rows, right-aligned numbers. */
export const TH = "label h-9 whitespace-nowrap px-3.5 text-right font-normal first:text-left";
export const TD = "num h-10 whitespace-nowrap px-3.5 text-right text-[12.5px]";

/** A column header that sorts the table when clicked. */
export function SortTh<K extends string>({ id, label, sort, onSort, left }: { id: K; label: string; sort: { key: K; desc: boolean }; onSort: (key: K) => void; left?: boolean }) {
  const active = sort.key === id;
  return (
    <th className={`${TH} ${left ? "text-left" : ""}`} aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button onClick={() => onSort(id)} className={`tap inline-flex items-center gap-1 ${active ? "text-fg" : "hover:text-muted"}`}>
        {label}
        <svg width="7" height="9" viewBox="0 0 7 9" aria-hidden className={active ? "" : "opacity-0"}>
          <path d={sort.desc ? "M3.5 8L0.5 4h6z" : "M3.5 1L6.5 5h-6z"} fill="currentColor" />
        </svg>
      </button>
    </th>
  );
}

/** Lets a wide control scroll inside a narrow frame's title bar instead of pushing the title out. */
function Fit({ children }: { children: ReactNode }) {
  return <div className="scroll-x min-w-0 rounded-lg">{children}</div>;
}

const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

/** False on the first frame, true after: marks start at zero and grow to their value. */
function useGrown(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return on;
}

/** The live size of an element, so a module can show exactly as much as fits. */
function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

const BODY = "flex h-full min-h-0 flex-col overflow-hidden";
const GROW = "transition-[width] duration-700 ease-out-soft";
const FADE = "transition-[filter] duration-[160ms] ease-out-soft";
const DIM = "[filter:opacity(0.4)]";
/** Dims a mark while a different one is under the pointer. A filter, because the entrance animation holds `opacity`. */
const dim = (hover: string | null, id: string) => (hover !== null && hover !== id ? DIM : "");
/** A wash of green or red whose strength follows the size of the move. */
const tint = (change: number | null, full: number, lo = 6, hi = 18) =>
  change === null || change === 0 ? "var(--raised)" : `color-mix(in srgb, var(${change > 0 ? "--up" : "--down"}) ${(lo + Math.min(1, Math.abs(change) / full) * (hi - lo)).toFixed(1)}%, transparent)`;

function Up({ down }: { down?: boolean }) {
  return (
    <svg width="7" height="6" viewBox="0 0 7 6" aria-hidden className={down ? "rotate-180" : ""}>
      <path d="M3.5 0.5L6.5 5.5h-6z" fill="currentColor" />
    </svg>
  );
}

// ── Coin profile ─────────────────────────────────────────────────────────────

/** A thin track with a filled part and a marker at `ratio` (0 to 1). */
function Track({ label, value, valueTone = "text-muted", ratio, left, right, on, ends }: { label: string; value: string; valueTone?: string; ratio: number | null; left?: string; right?: string; on: boolean; ends: boolean }) {
  const at = ratio === null ? 0 : Math.min(1, Math.max(0, ratio)) * 100;
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="label truncate">{label}</span>
        <span className={`num text-[12.5px] ${valueTone}`}>{value}</span>
      </div>
      <div className="relative h-1 rounded-full bg-raised">
        <span className={`absolute inset-y-0 left-0 rounded-full bg-line-strong ${GROW}`} style={{ width: `${on ? at : 0}%` }} />
        {ratio === null ? null : <span className="absolute top-1/2 h-2.5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg transition-[left] duration-700 ease-out-soft" style={{ left: `${on ? at : 0}%` }} />}
      </div>
      {ends ? (
        <div className="num mt-1 flex justify-between gap-2 text-[11px] text-faint">
          <span>{left}</span>
          <span>{right}</span>
        </div>
      ) : null}
    </div>
  );
}

function Ring({ ratio, size, on, label }: { ratio: number; size: number; on: boolean; label: string }) {
  const r = (size - 5) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title={label}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" strokeWidth="4" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent)" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${on ? c * ratio : 0} ${c}`} style={{ transition: "stroke-dasharray 0.7s var(--ease)" }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center leading-none">
        <div>
          <AnimatedNumber value={ratio * 100} format={(n) => `${n.toFixed(0)}%`} className={`num block ${size >= 100 ? "text-[20px]" : size >= 64 ? "text-[14px]" : "text-[12.5px]"}`} />
          {size >= 64 ? <span className="mt-1 block text-[11px] text-faint">Supply</span> : null}
        </div>
      </div>
    </div>
  );
}

function CoinBody({ data }: { data: CoinCard }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const on = useGrown();
  const cap = data.max ?? data.total;
  const supply = data.circulating && cap ? Math.min(1, data.circulating / cap) : null;
  const wide = w >= 520;
  const stats = wide || h >= 250;
  const range = data.price !== null && data.low24h !== null && data.high24h !== null && data.high24h > data.low24h ? (data.price - data.low24h) / (data.high24h - data.low24h) : null;
  const cells: [string, string, string?][] = [
    ["Market cap", usd(data.marketCap)],
    ["FDV", usd(data.fdv)],
    ["Volume", usd(data.volume)],
    ["7d", pct(data.change7d), tone(data.change7d)],
    ["30d", pct(data.change30d), tone(data.change30d)],
    ["1y", pct(data.change1y), tone(data.change1y)],
  ];
  // The ring takes what the tracks leave: it shrinks before anything is clipped.
  const middle = h - 60 - (stats && !wide ? 98 : 0);
  const ring = Math.round(Math.min(w < 300 ? 64 : wide ? 112 : 84, Math.max(44, middle - 24)));
  return (
    <div ref={ref} className={`${BODY} @[520px]:flex-row`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Link href={`/asset/${data.assetId}`} className="row flex h-[60px] shrink-0 items-center gap-2.5 px-4">
          <AssetIcon src={data.image} symbol={data.symbol} size={28} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold leading-5">{data.name}</span>
            <span className="num mt-0.5 block truncate text-[12.5px] leading-5 text-faint">
              {data.symbol}
              {data.rank ? ` · #${data.rank}` : ""}
            </span>
          </span>
          <span className="text-right">
            <AnimatedNumber value={data.price} format={price} className="num block text-[22px] leading-none tracking-[-0.02em]" />
            <span className={`num mt-1 block text-[12.5px] ${tone(data.change24h)}`}>{pct(data.change24h, 2)}</span>
          </span>
        </Link>
        <div className="flex min-h-0 flex-1 items-center gap-4 px-4 pb-2">
          <div className={`flex min-w-0 flex-1 flex-col ${middle >= 200 ? "gap-7" : middle >= 120 ? "gap-4" : "gap-2.5"}`}>
            <Track label="24h range" value={range === null ? "–" : `${(Math.min(1, Math.max(0, range)) * 100).toFixed(0)}%`} ratio={range} left={price(data.low24h)} right={price(data.high24h)} on={on} ends={middle >= 96} />
            <Track label="From ATH" value={pct(data.athChange)} valueTone={tone(data.athChange)} ratio={data.price !== null && data.ath ? data.price / data.ath : null} left="" right={price(data.ath)} on={on} ends={middle >= 96} />
          </div>
          {supply === null ? null : <Ring ratio={supply} size={ring} on={on} label={`${compact(data.circulating)} of ${compact(cap)} in circulation`} />}
        </div>
      </div>
      {stats ? (
        <div className="grid shrink-0 grid-cols-2 gap-px border-t border-line bg-line @[420px]:grid-cols-4 @[520px]:w-[42%] @[520px]:grid-cols-2 @[520px]:border-l @[520px]:border-t-0">
          {cells.slice(0, wide ? 6 : 4).map(([label, value, color], i) => (
            <div key={label} className="stagger flex min-w-0 flex-col justify-center bg-surface px-4 py-2" style={{ ...stagger(i), minHeight: 48 }}>
              <p className="label truncate">{label}</p>
              <p className={`num mt-1 truncate text-[13.5px] ${color ?? "text-fg/90"}`}>{value}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Coin() {
  const [cfg, setCfg] = useConfig("coin", { asset: "BTC" });
  const { data: watch, failed } = useModule<WatchRow[]>("watchlist", {}, 15);
  const { data, loading } = useModule<CoinCard | null>("coin", { asset: cfg.asset }, 120);
  const symbols = [...new Set(["BTC", "ETH", "SOL", "HYPE", cfg.asset, ...(watch ?? []).map((a) => a.symbol)])].slice(0, 31);
  return (
    <Frame failed={failed}
      id="coin"
      title="Coin profile"
      href={data ? `/asset/${data.assetId}` : undefined}
      controls={
        <Select size="sm" align="right" label="Asset" value={cfg.asset} onChange={(asset) => setCfg({ asset })} options={symbols.map((s) => ({ value: s, label: s }))} className="w-[76px]" />
      }
    >
      {loading ? <Skeleton rows={5} shape="text" /> : !data ? <Empty title="No profile for this asset" /> : <CoinBody key={data.id} data={data} />}
    </Frame>
  );
}

// ── Onchain screener ─────────────────────────────────────────────────────────

/** Buys against sells, drawn in from the left. */
function Pressure({ buys, sells, on, className }: { buys: number | null; sells: number | null; on: boolean; className: string }) {
  const b = buys ?? 0;
  const s = sells ?? 0;
  return (
    <span className={`block h-1 shrink-0 overflow-hidden rounded-full bg-raised ${className}`} title={`${b.toLocaleString("en-US")} buys · ${s.toLocaleString("en-US")} sells`}>
      {b + s > 0 ? (
        <span className={`flex h-full gap-px overflow-hidden rounded-full ${GROW}`} style={{ width: on ? "100%" : 0 }}>
          <span className="bg-up" style={{ flex: b }} />
          <span className="bg-down" style={{ flex: s }} />
        </span>
      ) : null}
    </span>
  );
}

function ScreenerBody({ pools }: { pools: ScreenerPool[] }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const heat = useMemo(() => [...pools].filter((p) => p.change24h !== null).sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0)).slice(0, 8), [pools]);
  const cols = w >= 420 ? 8 : 4;
  const strip = heat.length >= 4 && h >= (cols === 8 ? 230 : 280);
  const stripH = strip ? (cols === 8 ? 40 : 82) + 24 : 0;
  // 40px of the body is the GeckoTerminal credit at the foot.
  const count = Math.max(1, Math.min(pools.length, Math.floor((h - stripH - 40) / 52)));
  return (
    <div ref={ref} className={BODY} onMouseLeave={() => setHover(null)}>
      {strip ? (
        <div className="grid shrink-0 gap-1 px-4 pb-3 pt-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {heat.map((p, i) => (
            <a
              key={p.address}
              href={`https://www.geckoterminal.com/${p.network}/pools/${p.address}`}
              target="_blank"
              rel="noreferrer"
              onMouseEnter={() => setHover(p.address)}
              title={`${p.name} · ${pct(p.change24h)}`}
              className={`stagger flex h-[40px] min-w-0 flex-col justify-center rounded-lg px-1.5 leading-tight ${FADE} ${dim(hover, p.address)}`}
              style={{ ...stagger(i), background: tint(p.change24h, 60, 8, 26) }}
            >
              <span className="truncate text-[12.5px] font-semibold">{p.symbol ?? p.name}</span>
              <span className={`num truncate text-[12.5px] ${tone(p.change24h)}`}>{pct(p.change24h, Math.abs(p.change24h ?? 0) >= 100 ? 0 : 1)}</span>
            </a>
          ))}
        </div>
      ) : null}
      <ul className={`flex min-h-0 flex-1 flex-col ${strip ? "border-t border-line" : ""}`}>
        {pools.slice(0, count).map((p, i) => (
          <li key={p.address} className={`stagger min-h-0 flex-1 ${FADE} ${dim(hover, p.address)}`} style={stagger(i)} onMouseEnter={() => setHover(p.address)}>
            <a href={`https://www.geckoterminal.com/${p.network}/pools/${p.address}`} target="_blank" rel="noreferrer" className={`row flex h-full items-center gap-2.5 px-4 ${i < count - 1 ? "border-b border-line" : ""}`}>
              <AssetIcon src={p.image} symbol={p.symbol ?? p.name} size={20} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold leading-5">{p.symbol ?? p.name}</span>
                <span className="num mt-0.5 block truncate text-[12.5px] leading-5 text-faint">{usd(p.liquidity)} liq</span>
              </span>
              <span className="num hidden w-20 text-right text-[13.5px] text-fg/90 @[520px]:block">{price(p.price)}</span>
              <span className="num hidden w-16 text-right text-[13.5px] text-muted @[420px]:block">{usd(p.volume24h)}</span>
              <Pressure buys={p.buys24h} sells={p.sells24h} on={on} className="w-9 @[300px]:w-12 @[420px]:w-16" />
              <span className={`num w-[62px] text-right text-[14px] font-medium ${tone(p.change24h)}`}>{pct(p.change24h, Math.abs(p.change24h ?? 0) >= 100 ? 0 : 1)}</span>
            </a>
          </li>
        ))}
      </ul>
      <div className="shrink-0 border-t border-line px-4 py-2">
        <Attribution source="geckoterminal" height={14} />
      </div>
    </div>
  );
}

function Screener() {
  const [cfg, setCfg] = useConfig("screener", { sort: "h6_trending" });
  const { data, loading, failed } = useModule<ScreenerPool[]>("screener", { network: "solana", sort: cfg.sort, liquidity: "100000" }, 120);
  const rows = data ?? [];
  return (
    <Frame failed={failed}
      id="screener"
      title="Solana pools"
      href="/markets?tab=onchain"
      controls={
        <Fit>
          <Segmented size="sm" options={SCREENER_PRESETS.map((p) => (p.value === "h24_volume_usd_desc" ? { ...p, label: "Volume" } : p))} value={cfg.sort} onChange={(sort) => setCfg({ sort })} />
        </Fit>
      }
    >
      {loading ? <Skeleton rows={8} height={32} shape="list" /> : rows.length === 0 ? <Empty title="No pools match" /> : <ScreenerBody key={cfg.sort} pools={rows} />}
    </Frame>
  );
}

// ── Treasuries ───────────────────────────────────────────────────────────────

function TreasuryBody({ data }: { data: Treasuries }) {
  const [ref, { h }] = useBox<HTMLDivElement>();
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const count = Math.max(1, Math.min(data.companies.length, 12, Math.floor((h - 68) / 42)));
  const rows = data.companies.slice(0, count);
  const max = rows[0]?.holdings || 1;
  return (
    <div ref={ref} className={BODY}>
      <div className="flex h-[68px] shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <div className="min-w-0">
          <p className="truncate leading-none">
            <AnimatedNumber value={data.totalHoldings} format={compact} className="num text-[22px] tracking-[-0.02em]" />
            <span className="ml-1.5 text-[12.5px] text-muted">{data.coin}</span>
          </p>
          <p className="num mt-1.5 truncate text-[12.5px] text-faint">{usd(data.totalValue)}</p>
        </div>
        <div className="shrink-0 text-right">
          <AnimatedNumber value={data.supplyShare} format={(n) => `${n.toFixed(2)}%`} className="num block text-[14px] font-medium leading-none" />
          <p className="label mt-1.5">of supply</p>
        </div>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col py-1" onMouseLeave={() => setHover(null)}>
        {rows.map((c, i) => {
          const id = `${c.name}${c.symbol}`;
          const gain = c.entryValue && c.currentValue !== null ? ((c.currentValue - c.entryValue) / c.entryValue) * 100 : null;
          return (
            <li
              key={id}
              className={`stagger flex min-h-0 flex-1 flex-col justify-center gap-1.5 px-4 ${FADE} ${dim(hover, id)}`}
              style={stagger(i)}
              onMouseEnter={() => setHover(id)}
              title={`${c.name}${c.symbol ? ` (${c.symbol})` : ""} · ${usd(c.currentValue)}${c.supplyShare === null ? "" : ` · ${c.supplyShare.toFixed(2)}% of supply`}`}
            >
              <div className="flex items-baseline gap-2.5">
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{c.name}</span>
                <span className="num hidden w-20 truncate text-right text-[12.5px] text-faint @[520px]:block">{c.symbol}</span>
                <span className="num hidden w-20 text-right text-[13.5px] text-muted @[420px]:block">{hover === id && c.supplyShare !== null ? `${c.supplyShare.toFixed(2)}%` : usd(c.currentValue)}</span>
                <span className="num text-right text-[13.5px] text-fg/90">{compact(c.holdings)}</span>
                <span className={`num hidden w-[60px] text-right text-[13.5px] @[280px]:block ${tone(gain)}`}>{pct(gain, Math.abs(gain ?? 0) >= 100 ? 0 : 1)}</span>
              </div>
              <span className="block h-[3px] overflow-hidden rounded-full bg-raised">
                <span className={`block h-full rounded-full bg-accent ${GROW}`} style={{ width: on ? `max(2px, ${(c.holdings / max) * 100}%)` : 0, transitionDelay: `${Math.min(i, 12) * 22}ms` }} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TreasuryModule() {
  const [cfg, setCfg] = useConfig("treasuries", { coin: "BTC" });
  const { data, loading, failed } = useModule<Treasuries>("treasuries", { coin: cfg.coin }, 3600);
  return (
    <Frame failed={failed} id="treasuries" title="Treasuries" href="/markets?tab=treasuries" controls={<Segmented size="sm" options={TREASURY_TABS} value={cfg.coin} onChange={(coin) => setCfg({ coin })} />}>
      {loading ? <Skeleton rows={8} height={32} shape="list" /> : !data || data.companies.length === 0 ? <Empty title="No treasury data" /> : <TreasuryBody key={cfg.coin} data={data} />}
    </Frame>
  );
}

// ── Funding and open interest ────────────────────────────────────────────────

function DerivativesBody({ data }: { data: Derivatives }) {
  const [ref, { h }] = useBox<HTMLDivElement>();
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const total = data.rows.reduce((s, r) => s + (r.openInterest ?? 0), 0);
  const positive = data.rows.filter((r) => (r.funding ?? 0) > 0).length;
  const negative = data.rows.filter((r) => (r.funding ?? 0) < 0).length;
  const count = Math.max(1, Math.min(data.rows.length, 14, Math.floor((h - 72) / 32)));
  const rows = data.rows.slice(0, count);
  const max = Math.max(...rows.map((r) => Math.abs(r.funding ?? 0)), 1e-9);
  return (
    <div ref={ref} className={BODY}>
      <div className="flex h-[68px] shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <div className="min-w-0">
          <AnimatedNumber value={total} format={usd} className="num block truncate text-[22px] leading-none tracking-[-0.02em]" />
          <p className="label mt-1.5 truncate">Open interest</p>
        </div>
        <div className="shrink-0 text-right leading-tight" title={`${positive} assets pay positive funding, ${negative} negative`}>
          <p className="num flex items-center justify-end gap-2 text-[13.5px]">
            <span className="flex items-center gap-1 text-up">
              <Up />
              {positive}
            </span>
            <span className="flex items-center gap-1 text-down">
              <Up down />
              {negative}
            </span>
          </p>
          <span className="mt-1 flex h-[3px] w-[72px] gap-px overflow-hidden rounded-full bg-raised">
            <span className={`flex h-full gap-px ${GROW}`} style={{ width: on ? "100%" : 0 }}>
              <span className="bg-up" style={{ flex: positive }} />
              <span className="bg-down" style={{ flex: negative }} />
            </span>
          </span>
          <p className="label mt-0.5">Funding</p>
        </div>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col py-0.5" onMouseLeave={() => setHover(null)}>
        {rows.map((r, i) => {
          const f = r.funding ?? 0;
          const width = `${on ? Math.max(f === 0 ? 0 : 1.5, (Math.abs(f) / max) * 50) : 0}%`;
          return (
            <li key={r.id} className={`stagger flex min-h-0 flex-1 items-center gap-2.5 px-4 ${FADE} ${dim(hover, r.id)}`} style={stagger(i)} onMouseEnter={() => setHover(r.id)} title={`${r.name} · funding ${fundingPct(r.funding)} · open interest ${usd(r.openInterest)}`}>
              <span className="w-14 shrink-0 truncate text-[13.5px] font-semibold">{r.symbol}</span>
              <span className="relative h-full min-w-6 flex-1">
                <span className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
                <span
                  className={`absolute top-1/2 h-[5px] -translate-y-1/2 ${GROW} ${f >= 0 ? "left-1/2 rounded-r-full bg-up" : "right-1/2 rounded-l-full bg-down"}`}
                  style={{ width, transitionDelay: `${Math.min(i, 12) * 22}ms` }}
                />
              </span>
              <span className={`num w-[74px] shrink-0 text-right text-[13.5px] ${tone(r.funding)}`}>{fundingPct(r.funding)}</span>
              <span className="num hidden w-[64px] shrink-0 text-right text-[13.5px] text-muted @[300px]:block">{usd(r.openInterest)}</span>
              <span className={`num hidden w-14 shrink-0 text-right text-[12.5px] @[400px]:block ${tone(r.oiChange24h)}`}>{pct(r.oiChange24h)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Hyperliquid alone: who pays whom, as an annualized rate either side of zero. */
function HyperliquidFunding() {
  const { data, loading } = useModule<FundingRow[]>("funding", {}, 600);
  if (loading) return <Skeleton rows={8} height={24} shape="list" />;
  if (!data || data.length === 0) return <Empty title="No funding data" />;
  return <FundingBody data={data} />;
}

interface FundingRow {
  coin: string;
  apr: number;
  openInterest: number;
}

function FundingBody({ data }: { data: FundingRow[] }) {
  const on = useGrown();
  const [ref, { h }] = useBox<HTMLUListElement>();
  const rows = data.slice(0, Math.min(14, Math.max(1, Math.floor(h / 32))));
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.apr)));
  return (
    // Shorts pay left of the line, longs pay right; bar length is the annualized rate.
    <ul ref={ref} className="flex h-full min-h-0 flex-col py-0.5">
      {rows.map((f, i) => (
        <li key={f.coin} className="stagger flex min-h-0 flex-1 items-center gap-2.5 px-4" style={stagger(i)} title={`${f.coin} · ${pct(f.apr)} a year · open interest ${usd(f.openInterest)}`}>
          <span className="w-14 shrink-0 truncate text-[13.5px] font-semibold">{f.coin}</span>
          <span className="flex h-[5px] flex-1 items-center">
            <span className="flex h-full w-1/2 justify-end">{f.apr < 0 ? <span className={`h-full rounded-l-full bg-down ${GROW}`} style={{ width: on ? `${(Math.abs(f.apr) / max) * 100}%` : 0 }} /> : null}</span>
            <span className="h-3 w-px bg-line-strong" />
            <span className="flex h-full w-1/2">{f.apr > 0 ? <span className={`h-full rounded-r-full bg-up ${GROW}`} style={{ width: on ? `${(f.apr / max) * 100}%` : 0 }} /> : null}</span>
          </span>
          <span className={`num w-[64px] shrink-0 text-right text-[13.5px] ${tone(f.apr)}`}>{pct(f.apr)}</span>
          <span className="num hidden w-[64px] shrink-0 text-right text-[13.5px] text-muted @[300px]:block">{usd(f.openInterest)}</span>
        </li>
      ))}
    </ul>
  );
}

const VENUES = [
  { value: "all", label: "All venues" },
  { value: "hyperliquid", label: "Hyperliquid" },
];

/** Perpetuals: open interest and funding across every venue, or Hyperliquid's own annualized funding. */
function DerivativesModule() {
  const [cfg, setCfg] = useConfig("derivatives", { venue: "all" });
  const hl = cfg.venue === "hyperliquid";
  const { data, loading, failed } = useModule<Derivatives>("derivatives", {}, 300);
  return (
    <Frame failed={failed} id="derivatives" title="Perps" href="/markets?tab=derivatives" controls={<Segmented size="sm" options={VENUES} value={cfg.venue} onChange={(venue) => setCfg({ venue })} />}>
      {hl ? <HyperliquidFunding /> : loading ? <Skeleton rows={8} height={32} shape="list" /> : !data || data.rows.length === 0 ? <Empty title="No derivatives data" /> : <DerivativesBody data={data} />}
    </Frame>
  );
}

// ── Stablecoins ──────────────────────────────────────────────────────────────

const SHARE_STEPS = [100, 70, 50, 36, 26, 19, 14];

/** Each coin as a dot on a scale centred on $1: position is the deviation, size is the market cap. */
function PegStrip({ coins, hover, setHover, on }: { coins: Stablecoins["coins"]; hover: string | null; setHover: (id: string | null) => void; on: boolean }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const worst = Math.max(...coins.map((c) => Math.abs(c.pegBps ?? 0)), 0);
  const range = Math.min(100, Math.max(20, Math.ceil((worst * 1.15) / 10) * 10));
  const dots = useMemo(() => {
    const top = Math.max(...coins.map((c) => c.marketCap ?? 0), 1);
    const placed: { x: number; y: number; r: number }[] = [];
    return [...coins]
      .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
      .map((c) => {
        const r = (3 + 5 * Math.sqrt((c.marketCap ?? 0) / top)) * Math.min(2, Math.max(1, h / 70));
        const x = w / 2 + Math.min(1, Math.max(-1, (c.pegBps ?? 0) / range)) * (w / 2 - 9);
        const room = Math.max(0, h / 2 - r - 1);
        let y = 0;
        // Step outward from the centre line until the dot touches no other.
        for (let k = 0; k <= 40; k++) {
          const candidate = (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 3;
          if (Math.abs(candidate) > room) continue;
          if (placed.every((p) => (p.x - x) ** 2 + (p.y - candidate) ** 2 >= (p.r + r + 1.5) ** 2)) {
            y = candidate;
            break;
          }
        }
        placed.push({ x, y, r });
        return { c, x, y, r };
      });
  }, [coins, w, h, range]);
  const band = (10 / range) * (w / 2 - 9);
  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">
      <div ref={ref} className="relative min-h-[26px] flex-1" style={{ maxHeight: 190 }}>
        {w > 0 ? (
          <>
            <span className="absolute inset-y-0 rounded-md bg-raised/60" style={{ left: w / 2 - band, width: band * 2 }} />
            <span className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
            {/* The coins away from the peg are named beside their dot; the rest are named on hover. */}
            {dots
              .filter(({ c }) => Math.abs(c.pegBps ?? 0) > 10)
              .sort((a, b) => Math.abs(b.c.pegBps ?? 0) - Math.abs(a.c.pegBps ?? 0))
              .slice(0, 3)
              // A name that would sit on top of one already placed is left to the hover instead.
              .filter(({ c, x, y, r }, i, all) => {
                const box = (d: (typeof all)[number]) => {
                  const width = d.c.symbol.length * 6.4;
                  const start = d.x > w / 2 ? d.x - d.r - 4 - width : d.x + d.r + 4;
                  return { start, end: start + width, y: d.y };
                };
                const mine = box({ c, x, y, r });
                return all.slice(0, i).every((other) => {
                  const theirs = box(other);
                  return mine.end + 4 < theirs.start || theirs.end + 4 < mine.start || Math.abs(mine.y - theirs.y) > 11;
                });
              })
              .map(({ c, x, y, r }) => (
                <span
                  key={`l-${c.id}`}
                  className={`num pointer-events-none absolute -translate-y-1/2 whitespace-nowrap text-[10px] ${pegTone(c.pegBps)} transition-opacity duration-500 ${on ? "opacity-100" : "opacity-0"}`}
                  style={x > w / 2 ? { right: w - x + r + 4, top: h / 2 + y } : { left: x + r + 4, top: h / 2 + y }}
                >
                  {c.symbol}
                </span>
              ))}
            {dots.map(({ c, x, y, r }) => (
              <span
                key={c.id}
                onMouseEnter={() => setHover(c.id)}
                title={`${c.symbol} · ${c.price === null ? "–" : `$${c.price.toFixed(4)}`} · ${bps(c.pegBps)}`}
                className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ${pegTone(c.pegBps)} ${dim(hover, c.id)} ${hover === c.id ? "ring-2 ring-fg/30" : ""}`}
                style={{ left: on ? x : w / 2, top: h / 2 + y, width: r * 2, height: r * 2, transition: "left 0.7s var(--ease), filter 0.16s var(--ease)" }}
              />
            ))}
          </>
        ) : null}
      </div>
      <div className="num mt-1 flex shrink-0 justify-between text-[11px] text-faint">
        <span>−{range} bps</span>
        <span title="Each dot is one stablecoin: its place is how far it trades from $1, its size is its supply">$1.0000</span>
        <span>+{range} bps</span>
      </div>
    </div>
  );
}

function StablesBody({ data }: { data: Stablecoins }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const on = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const top = data.coins.slice(0, SHARE_STEPS.length);
  const other = Math.max(0, 100 - top.reduce((s, c) => s + (c.share ?? 0), 0));
  const pegged = useMemo(() => data.coins.filter((c) => c.pegBps !== null).slice(0, 14), [data.coins]);
  const shown = hover ? data.coins.find((c) => c.id === hover) : undefined;
  const wide = w >= 520;
  // Beside the chart when wide; under it when tall; otherwise the chart alone and numbers on hover.
  const listed = data.coins.slice(0, wide ? Math.max(1, Math.min(12, Math.floor((h - 8) / 34))) : Math.max(0, Math.min(6, Math.floor((h - 216) / 32))));
  return (
    <div ref={ref} className={`${BODY} @[520px]:flex-row`} onMouseLeave={() => setHover(null)}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-[60px] shrink-0 items-center justify-between gap-3 px-4">
          <div className="min-w-0">
            <AnimatedNumber value={data.totalMarketCap} format={usd} className="num block truncate text-[22px] leading-none tracking-[-0.02em]" />
            <p className="label mt-1.5">Supply</p>
          </div>
          <div className="shrink-0 text-right">
            <span className={`num block text-[13.5px] leading-none ${tone(data.marketCapChange24h)}`}>{pct(data.marketCapChange24h, 2)}</span>
            <p className="label mt-1.5">24h</p>
          </div>
        </div>
        <div className="shrink-0 px-4 pb-2.5">
          <div className="h-2.5 overflow-hidden rounded-full bg-raised">
            <div className={`flex h-full gap-px ${GROW}`} style={{ width: on ? "100%" : 0 }}>
              {top.map((c, i) => (
                <span
                  key={c.id}
                  onMouseEnter={() => setHover(c.id)}
                  className={`h-full ${FADE} ${dim(hover, c.id)}`}
                  style={{ flex: `${c.share ?? 0} 0 0`, background: `color-mix(in srgb, var(--accent) ${SHARE_STEPS[i]}%, var(--raised))` }}
                />
              ))}
              {other > 0.05 ? <span className={`h-full bg-hover ${FADE} ${hover ? DIM : ""}`} style={{ flex: `${other} 0 0` }} /> : null}
            </div>
          </div>
          <p className="num mt-2 flex h-5 items-center gap-x-2.5 overflow-hidden whitespace-nowrap text-[12.5px] text-muted">
            {shown ? (
              <>
                <span className="font-sans font-semibold text-fg">{shown.symbol}</span>
                <span>{shown.share === null ? "–" : `${shown.share.toFixed(1)}%`}</span>
                <span className="text-faint">{usd(shown.marketCap)}</span>
                <span className={`ml-auto ${pegTone(shown.pegBps)}`}>{shown.pegBps === null ? "" : bps(shown.pegBps)}</span>
              </>
            ) : (
              top.slice(0, w < 250 ? 2 : 3).map((c, i) => (
                <span key={c.id} className="flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: `color-mix(in srgb, var(--accent) ${SHARE_STEPS[i]}%, var(--raised))` }} />
                  <span className="font-sans text-faint">{c.symbol}</span>
                  {c.share === null ? "–" : `${c.share.toFixed(1)}%`}
                </span>
              ))
            )}
          </p>
        </div>
        <PegStrip coins={pegged} hover={hover} setHover={setHover} on={on} />
      </div>
      <ul className={`shrink-0 flex-col border-line py-1 ${listed.length === 0 ? "hidden" : "flex"} ${wide ? "w-[260px] border-l" : "border-t"}`}>
        {listed.map((c, i) => (
          <li key={c.id} className={`stagger flex items-center gap-2.5 px-4 ${wide ? "min-h-0 flex-1" : "h-8"} ${FADE} ${dim(hover, c.id)}`} style={stagger(i)} onMouseEnter={() => setHover(c.id)}>
            <AssetIcon src={c.image} symbol={c.symbol} size={18} />
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{c.symbol}</span>
            <span className="num text-right text-[13.5px] text-muted">{usd(c.marketCap)}</span>
            <span className={`num w-[64px] shrink-0 whitespace-nowrap text-right text-[13.5px] ${pegTone(c.pegBps)}`}>{bps(c.pegBps)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stables() {
  const { data, loading, failed } = useModule<Stablecoins>("stables", {}, 300);
  return (
    <Frame failed={failed} id="stables" title="Stablecoins" href="/markets?tab=stablecoins">
      {loading ? <Skeleton rows={8} height={32} shape="list" /> : !data || data.coins.length === 0 ? <Empty title="No stablecoin data" /> : <StablesBody data={data} />}
    </Frame>
  );
}

// ── Tokenized real-world assets ──────────────────────────────────────────────

function RwaBody({ data }: { data: Rwa }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const list = w < 300;
  const room = h - 60;
  const cols = Math.max(2, Math.floor((w - 32 + 6) / 110));
  const lines = Math.max(1, Math.floor((room - 12 + 6) / 72));
  const rows = data.rows.slice(0, list ? Math.max(1, Math.floor((room - 4) / 34)) : cols * lines);
  const shown = hover ? data.rows.find((r) => r.id === hover) : undefined;
  const up = data.rows.filter((r) => (r.change24h ?? 0) > 0).length;
  const down = data.rows.filter((r) => (r.change24h ?? 0) < 0).length;
  return (
    <div ref={ref} className={BODY} onMouseLeave={() => setHover(null)}>
      <div className="flex h-[60px] shrink-0 items-center justify-between gap-3 px-4">
        <div className="min-w-0">
          <AnimatedNumber value={shown ? shown.marketCap : data.totalMarketCap} format={usd} className="num block truncate text-[22px] leading-none tracking-[-0.02em]" />
          <p className="label mt-1.5 truncate">{shown ? shown.name : "Market cap"}</p>
        </div>
        <p className="num flex shrink-0 items-center gap-2 text-[13.5px]" title={`${up} up, ${down} down in 24h`}>
          <span className="flex items-center gap-1 text-up">
            <Up />
            {up}
          </span>
          <span className="flex items-center gap-1 text-down">
            <Up down />
            {down}
          </span>
        </p>
      </div>
      {list ? (
        <ul className="flex min-h-0 flex-1 flex-col pb-1">
          {rows.map((r, i) => (
            <li key={r.id} className={`stagger flex min-h-0 flex-1 items-center gap-2.5 px-4 ${FADE} ${dim(hover, r.id)}`} style={stagger(i)} onMouseEnter={() => setHover(r.id)}>
              <AssetIcon src={r.image} symbol={r.symbol} size={18} />
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{r.symbol}</span>
              <span className="num text-right text-[13.5px] text-muted">{price(r.price)}</span>
              <span className={`num w-[58px] shrink-0 text-right text-[13.5px] ${tone(r.change24h)}`}>{pct(r.change24h)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid min-h-0 flex-1 gap-1.5 px-4 pb-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${lines}, minmax(0, 1fr))` }}>
          {rows.map((r, i) => (
            <div
              key={r.id}
              onMouseEnter={() => setHover(r.id)}
              className={`stagger flex min-h-0 min-w-0 flex-col justify-between overflow-hidden rounded-[10px] px-2.5 py-2 ${FADE} ${dim(hover, r.id)}`}
              style={{ ...stagger(i), background: tint(r.change24h, 4) }}
            >
              <div className="flex items-center gap-1.5">
                <AssetIcon src={r.image} symbol={r.symbol} size={16} />
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{r.symbol}</span>
              </div>
              <div className="flex items-baseline justify-between gap-1 leading-tight">
                <span className="num truncate text-[13.5px] text-fg/90">{price(r.price)}</span>
                <span className={`num shrink-0 text-[12.5px] ${tone(r.change24h)}`}>{pct(r.change24h)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RwaModule() {
  const [cfg, setCfg] = useConfig("rwa", { type: "stock" });
  const { data, loading, failed } = useModule<Rwa>("rwa", { type: cfg.type }, 300);
  return (
    <Frame failed={failed}
      id="rwa"
      title="RWA"
      href="/markets?tab=rwa"
      controls={
        <Fit>
          <Segmented size="sm" options={RWA_TABS} value={cfg.type} onChange={(type) => setCfg({ type })} />
        </Fit>
      }
    >
      {loading ? <Skeleton rows={8} height={32} shape="list" /> : !data || data.rows.length === 0 ? <Empty title="Nothing tokenized here yet" /> : <RwaBody key={cfg.type} data={data} />}
    </Frame>
  );
}

/** Market-data modules for the home screen. Sizes are in grid units (12 columns). */
export const MARKET_MODULES: Record<string, ModuleDef> = {
  coin: { title: "Coin profile", about: "Price, where it sits in its range, distance from the high and supply for one coin", component: Coin, w: 3, h: 7, minW: 2, minH: 5 },
  screener: { title: "Solana pools", about: "Trending, busiest, newest and fastest-rising pools on Solana", component: Screener, w: 3, h: 9, minW: 2, minH: 4 },
  treasuries: { title: "Treasuries", about: "Public companies holding the most BTC, ETH or SOL", component: TreasuryModule, w: 3, h: 8, minW: 2, minH: 5 },
  derivatives: { title: "Perps", about: "Open interest and funding across venues, or Hyperliquid funding on its own", component: DerivativesModule, w: 4, h: 8, minW: 2, minH: 5 },
  stables: { title: "Stablecoins", about: "Largest stablecoins and how far each sits from its peg", component: Stables, w: 3, h: 7, minW: 2, minH: 5 },
  rwa: { title: "RWA", about: "Tokenized stocks, commodities and ETFs by market cap", component: RwaModule, w: 4, h: 8, minW: 2, minH: 5 },
};
