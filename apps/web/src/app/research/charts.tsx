"use client";

import { useEffect, useState } from "react";
import { AssetChart } from "@/components/asset-chart";
import { Avatar } from "@/components/ui";

export type ChartSpec =
  | { kind: "price"; title: string; asset: string; days: number }
  | { kind: "compare"; title: string; days: number; series: { label: string; points: number[] }[] }
  | { kind: "bars"; title: string; unit: string; items: { label: string; value: number }[] }
  | { kind: "sides"; title: string; asset: string; days: number; long: SidePerson[]; short: SidePerson[]; money: { long: number; short: number } };

interface SidePerson {
  name: string;
  avatar: string | null;
  size: number | null;
}

const LINE = ["var(--accent)", "var(--up)", "var(--warn)", "var(--down)", "var(--muted)"];

function useGrown(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const f = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(f);
  }, []);
  return grown;
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;

/** Percent performance of a few assets over the same period, on one scale. */
function Compare({ series }: { series: { label: string; points: number[] }[] }) {
  const [hover, setHover] = useState<string | null>(null);
  const all = series.flatMap((s) => s.points);
  const min = Math.min(0, ...all);
  const max = Math.max(0, ...all);
  const span = max - min || 1;
  const W = 600;
  const H = 180;
  const y = (v: number) => 8 + (1 - (v - min) / span) * (H - 16);
  return (
    <div className="px-4 pb-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="reveal-x h-[180px] w-full" preserveAspectRatio="none" aria-hidden>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        {series.map((s, i) => (
          <polyline
            key={s.label}
            points={s.points.map((v, j) => `${((j / (s.points.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}
            fill="none"
            stroke={LINE[i % LINE.length]}
            strokeWidth={hover === s.label ? 2.4 : 1.6}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            style={{ opacity: hover && hover !== s.label ? 0.25 : 1, transition: "opacity 0.16s var(--ease)" }}
          />
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1" onMouseLeave={() => setHover(null)}>
        {series.map((s, i) => {
          const last = s.points[s.points.length - 1]!;
          return (
            <span key={s.label} onMouseEnter={() => setHover(s.label)} className="flex cursor-default items-center gap-1.5 text-[12px]">
              <span className="h-2 w-2 rounded-full" style={{ background: LINE[i % LINE.length] }} />
              <span className="font-medium">{s.label}</span>
              <span className={`num ${last >= 0 ? "text-up" : "text-down"}`}>{signed(last)}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function Bars({ items, unit }: { items: { label: string; value: number }[]; unit: string }) {
  const grown = useGrown();
  const max = Math.max(1e-9, ...items.map((i) => Math.abs(i.value)));
  const hasNegative = items.some((i) => i.value < 0);
  const fmt = (v: number) => `${Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(Math.abs(v) < 10 ? 2 : 1)}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`;
  return (
    <ul className="flex flex-col gap-1.5 px-4 pb-3.5">
      {items.map((item, i) => (
        <li key={item.label} className="stagger flex h-6 items-center gap-2.5" style={{ "--i": i } as React.CSSProperties}>
          <span className="w-[30%] truncate text-[12px]">{item.label}</span>
          <span className="flex h-2 flex-1 items-center">
            {hasNegative ? <span className="flex h-full w-1/2 justify-end">{item.value < 0 ? <span className="h-full rounded-l-full bg-down transition-[width] duration-700 ease-out-soft" style={{ width: grown ? `${(Math.abs(item.value) / max) * 100}%` : 0 }} /> : null}</span> : null}
            <span className={`flex h-full ${hasNegative ? "w-1/2" : "w-full"}`}>{item.value >= 0 ? <span className={`h-full rounded-r-full ${hasNegative ? "bg-up" : "rounded-l-full bg-accent"} transition-[width] duration-700 ease-out-soft`} style={{ width: grown ? `${(item.value / max) * 100}%` : 0 }} /> : null}</span>
          </span>
          <span className={`num w-[76px] text-right text-[12px] ${hasNegative ? (item.value >= 0 ? "text-up" : "text-down") : ""}`}>{fmt(item.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(0)}K` : `$${n.toFixed(0)}`);

/** One side of an asset: faces and names, biggest tracked positions first. */
function SideColumn({ people, tone, align }: { people: SidePerson[]; tone: "up" | "down"; align: "left" | "right" }) {
  return (
    <ul className={`flex min-w-0 flex-col gap-1.5 ${align === "right" ? "items-end text-right" : ""}`}>
      {people.slice(0, 8).map((p, i) => (
        <li key={p.name} className={`stagger flex min-w-0 max-w-full items-center gap-2 ${align === "right" ? "flex-row-reverse" : ""}`} style={{ "--i": i } as React.CSSProperties}>
          <Avatar src={p.avatar} name={p.name} size={18} />
          <span className="truncate text-[12.5px] text-fg/90">{p.name.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").trim()}</span>
          {p.size ? <span className={`num shrink-0 text-[11px] ${tone === "up" ? "text-up" : "text-down"}`}>{usd(p.size)}</span> : null}
        </li>
      ))}
      {people.length > 8 ? <li className="text-[11.5px] text-faint">+{people.length - 8} more</li> : null}
    </ul>
  );
}

/** Who is long and who is short one asset, and how tracked money splits. */
function Sides({ chart }: { chart: Extract<ChartSpec, { kind: "sides" }> }) {
  const money = chart.money.long + chart.money.short;
  return (
    <div className="px-4 pb-4">
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="num text-up">{chart.long.length} long</span>
        <span className="text-[11px] text-faint">people</span>
        <span className="num text-down">{chart.short.length} short</span>
      </div>
      <div className="mt-1.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-hover">
        {chart.long.length > 0 ? <span className="grow-in bg-up" style={{ flexGrow: chart.long.length }} /> : null}
        {chart.short.length > 0 ? <span className="grow-in bg-down" style={{ flexGrow: chart.short.length }} /> : null}
      </div>
      {money > 0 ? (
        <>
          <div className="mt-3 flex items-baseline justify-between text-[12px]">
            <span className="num text-up">{usd(chart.money.long)}</span>
            <span className="text-[11px] text-faint">tracked money</span>
            <span className="num text-down">{usd(chart.money.short)}</span>
          </div>
          <div className="mt-1.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-hover">
            {chart.money.long > 0 ? <span className="grow-in bg-up" style={{ flexGrow: chart.money.long }} /> : null}
            {chart.money.short > 0 ? <span className="grow-in bg-down" style={{ flexGrow: chart.money.short }} /> : null}
          </div>
        </>
      ) : null}
      <div className="mt-4 grid grid-cols-2 gap-6">
        <SideColumn people={chart.long} tone="up" align="left" />
        <SideColumn people={chart.short} tone="down" align="right" />
      </div>
    </div>
  );
}

/** A chart the research agent asked for, drawn in the conversation. */
export function AgentChart({ chart }: { chart: ChartSpec }) {
  return (
    <figure className="settle my-4 overflow-hidden rounded-xl bg-raised/45">
      <figcaption className="flex items-baseline justify-between px-4 pb-2 pt-3">
        <span className="text-[12.5px] font-medium">{chart.title}</span>
        {chart.kind !== "bars" ? <span className="num text-[11px] text-faint">{chart.days}d</span> : null}
      </figcaption>
      {chart.kind === "sides" ? <Sides chart={chart} /> : chart.kind === "price" ? <AssetChart asset={chart.asset} initialDays={chart.days} height={240} header={false} /> : chart.kind === "compare" ? <Compare series={chart.series} /> : <Bars items={chart.items} unit={chart.unit} />}
    </figure>
  );
}
