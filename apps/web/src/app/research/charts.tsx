"use client";

import { useEffect, useState } from "react";
import { AssetChart } from "@/components/asset-chart";

export type ChartSpec =
  | { kind: "price"; title: string; asset: string; days: number }
  | { kind: "compare"; title: string; days: number; series: { label: string; points: number[] }[] }
  | { kind: "bars"; title: string; unit: string; items: { label: string; value: number }[] };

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
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[180px] w-full" preserveAspectRatio="none" aria-hidden>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        {series.map((s, i) => (
          <polyline
            key={s.label}
            pathLength={1}
            className="draw"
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

/** A chart the research agent asked for, drawn in the conversation. */
export function AgentChart({ chart }: { chart: ChartSpec }) {
  return (
    <figure className="settle my-3 overflow-hidden rounded-xl border border-line bg-bg/40">
      <figcaption className="flex items-baseline justify-between px-4 pb-2 pt-3">
        <span className="text-[12.5px] font-medium">{chart.title}</span>
        {chart.kind !== "bars" ? <span className="label">{chart.days}d</span> : null}
      </figcaption>
      {chart.kind === "price" ? <AssetChart asset={chart.asset} initialDays={chart.days} height={240} header={false} /> : chart.kind === "compare" ? <Compare series={chart.series} /> : <Bars items={chart.items} unit={chart.unit} />}
    </figure>
  );
}
