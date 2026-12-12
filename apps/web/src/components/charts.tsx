"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pct, tone } from "@/lib/format";
import { AssetIcon } from "./ui";

/**
 * The chart kit for the research pages: stacked areas with a legend table beside them, indexed
 * lines, a donut for true part-to-whole, leaderboards with value bars and plain bar lists. Series
 * colours come from the validated --s1..--s8 tokens in fixed order; a ninth series always folds
 * into "Other". Every plotted chart has a hover layer, and identity never rests on colour alone:
 * each one sits beside a legend that names and values its series.
 */

export const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)", "var(--s7)", "var(--s8)"];
export const OTHER = "var(--s-other)";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** False on the first frame, true after, so marks can grow in. */
function useOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return on;
}

/** Round, readable axis steps: 1, 2, 2.5 or 5 times a power of ten. */
function niceTicks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 0.001; v += step) out.push(Number(v.toPrecision(12)));
  if (out[out.length - 1]! < hi) out.push(out[out.length - 1]! + step);
  return out;
}

export function compactNum(n: number | null | undefined, prefix = "$"): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const fmt = (v: number, s: string) => `${sign}${prefix}${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)}${s}`;
  if (abs >= 1e12) return fmt(abs / 1e12, "T");
  if (abs >= 1e9) return fmt(abs / 1e9, "B");
  if (abs >= 1e6) return fmt(abs / 1e6, "M");
  if (abs >= 1e3) return fmt(abs / 1e3, "K");
  return `${sign}${prefix}${abs.toFixed(abs < 10 ? 2 : 0)}`;
}

const monthDay = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthYear = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });

/** X-axis labels spread evenly, formatted for the span shown. */
function timeTicks(times: number[], width: number): { i: number; label: string }[] {
  if (times.length < 2) return [];
  const span = times[times.length - 1]! - times[0]!;
  const count = Math.max(2, Math.min(6, Math.floor(width / 110)));
  const fmt = span > 120 * 86_400_000 ? monthYear : monthDay;
  return Array.from({ length: count }, (_, k) => {
    const i = Math.round((k / (count - 1)) * (times.length - 1));
    return { i, label: fmt(times[i]!) };
  });
}

export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
  image?: string | null;
}

interface Hover {
  i: number;
  x: number;
}

/** The floating readout for a hovered column: the date, then every series top to bottom. */
function Tooltip({ x, width, title, rows, footer }: { x: number; width: number; title: string; rows: { key: string; color: string; label: string; value: string }[]; footer?: ReactNode }) {
  const left = x > width / 2;
  return (
    <div className="pointer-events-none absolute top-2 z-20 min-w-[180px] rounded-xl border border-line-strong bg-raised/95 px-3 py-2.5 shadow-2xl shadow-black/50 backdrop-blur-md" style={left ? { right: width - x + 12 } : { left: x + 12 }}>
      <p className="num mb-1.5 text-[11px] text-muted">{title}</p>
      {rows.map((r) => (
        <p key={r.key} className="flex items-center gap-2 py-[2px] text-[12.5px]">
          <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: r.color }} />
          <span className="min-w-0 flex-1 truncate text-fg/85">{r.label}</span>
          <span className="num pl-3 text-fg">{r.value}</span>
        </p>
      ))}
      {footer}
    </div>
  );
}

/**
 * Stacked areas over time, the largest series at the bottom. Hovering shows a crosshair and every
 * layer's value for that day. `format` writes values for the axis and the readout.
 */
export function StackedArea({ times, series, height = 260, format = (n: number) => compactNum(n), onHover }: { times: number[]; series: Series[]; height?: number; format?: (n: number) => string; onHover?: (i: number | null) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<Hover | null>(null);
  const on = useOn();
  const padL = 52;
  const padB = 22;
  const padT = 8;
  const plotW = Math.max(0, width - padL);
  const plotH = height - padB - padT;
  const n = times.length;
  const totals = useMemo(() => times.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0)), [times, series]);
  const max = Math.max(1, ...totals);
  const ticks = niceTicks(0, max, 4);
  const top = ticks[ticks.length - 1]!;
  const x = (i: number) => padL + (n <= 1 ? 0 : (i / (n - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const layers = useMemo(() => {
    const base = new Array(n).fill(0) as number[];
    return series.map((s) => {
      const lower = [...base];
      s.values.forEach((v, i) => (base[i] = base[i]! + (v ?? 0)));
      const upper = [...base];
      return { s, lower, upper };
    });
  }, [series, n]);

  function move(e: React.MouseEvent<SVGRectElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const i = Math.max(0, Math.min(n - 1, Math.round((px / box.width) * (n - 1))));
    setHover({ i, x: x(i) });
    onHover?.(i);
  }

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && n > 1 ? (
        <svg width={width} height={height} className="block overflow-visible" role="img" aria-label={`Stacked area: ${series.map((s) => s.label).join(", ")}`}>
          <defs>
            <clipPath id={`grow-${series.map((s) => s.key).join("").slice(0, 24)}`}>
              <rect x={0} y={0} height={height} width={on ? width : padL} style={{ transition: "width 0.9s var(--ease)" }} />
            </clipPath>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
              <text x={padL - 8} y={y(t)} dy="0.32em" textAnchor="end" className="num fill-faint text-[11px]">
                {format(t)}
              </text>
            </g>
          ))}
          <g clipPath={`url(#grow-${series.map((s) => s.key).join("").slice(0, 24)})`}>
            {layers.map(({ s, lower, upper }) => {
              const d =
                upper.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("") +
                lower
                  .map((v, i) => [i, v] as const)
                  .reverse()
                  .map(([i, v]) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`)
                  .join("") +
                "Z";
              // A soft fill under a crisp top line, like every other area in the app: the bands read
              // by their edges, and the chart does not turn into slabs of solid colour.
              const top = upper.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
              return (
                <g key={s.key}>
                  <path d={d} fill={s.color} fillOpacity={hover ? 0.34 : 0.26} />
                  <path d={top} fill="none" stroke={s.color} strokeWidth={1.25} strokeLinejoin="round" strokeOpacity={0.95} />
                </g>
              );
            })}
          </g>
          {timeTicks(times, plotW).map(({ i, label }, k, all) => (
            <text key={i} x={x(i)} y={height - 4} textAnchor={k === 0 ? "start" : k === all.length - 1 ? "end" : "middle"} className="num fill-faint text-[11px]">
              {label}
            </text>
          ))}
          {hover ? <line x1={hover.x} x2={hover.x} y1={padT} y2={padT + plotH} stroke="var(--line-strong)" strokeWidth={1} /> : null}
          <rect x={padL} y={0} width={plotW} height={padT + plotH} fill="transparent" onMouseMove={move} onMouseLeave={() => (setHover(null), onHover?.(null))} />
        </svg>
      ) : null}
      {hover ? (
        <Tooltip
          x={hover.x}
          width={width}
          title={monthDay(times[hover.i]!) + " " + new Date(times[hover.i]!).getUTCFullYear()}
          rows={[...series].reverse().map((s) => ({ key: s.key, color: s.color, label: s.label, value: format(s.values[hover.i] ?? 0) }))}
          footer={
            <p className="mt-1.5 flex justify-between border-t border-line pt-1.5 text-[12.5px]">
              <span className="text-muted">Total</span>
              <span className="num">{format(totals[hover.i] ?? 0)}</span>
            </p>
          }
        />
      ) : null}
    </div>
  );
}

/**
 * Several series indexed to 0% at the start of the window, so very different sizes read on one
 * axis. The zero line is drawn stronger; each line ends in a ringed dot.
 */
export function IndexedLines({ times, series, height = 260, highlight, onHighlight }: { times: number[]; series: Series[]; height?: number; highlight?: string | null; onHighlight?: (key: string | null) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<Hover | null>(null);
  const on = useOn();
  const padL = 44;
  const padR = 10;
  const padB = 22;
  const padT = 10;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padB - padT;
  const n = times.length;
  const all = series.flatMap((s) => s.values).filter(Number.isFinite);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all), 4);
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const x = (i: number) => padL + (n <= 1 ? 0 : (i / (n - 1)) * plotW);
  const y = (v: number) => padT + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
  const clip = `lines-${series.map((s) => s.key).join("").slice(0, 24)}`;

  function move(e: React.MouseEvent<SVGRectElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - box.left) / box.width) * (n - 1))));
    setHover({ i, x: x(i) });
  }

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && n > 1 ? (
        <svg width={width} height={height} className="block overflow-visible" role="img" aria-label={`Indexed performance: ${series.map((s) => s.label).join(", ")}`}>
          <defs>
            <clipPath id={clip}>
              <rect x={0} y={-10} height={height + 20} width={on ? width : padL} style={{ transition: "width 1s var(--ease)" }} />
            </clipPath>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--line-strong)" : "var(--line)"} strokeWidth={1} />
              <text x={padL - 8} y={y(t)} dy="0.32em" textAnchor="end" className="num fill-faint text-[11px]">
                {t > 0 ? "+" : ""}
                {t}%
              </text>
            </g>
          ))}
          <g clipPath={`url(#${clip})`}>
            {series.map((s) => {
              const dim = highlight && highlight !== s.key;
              const d = s.values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
              const last = s.values[s.values.length - 1] ?? 0;
              return (
                <g key={s.key} style={{ opacity: dim ? 0.18 : 1, transition: "opacity 0.2s var(--ease)" }}>
                  <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  <circle cx={x(n - 1)} cy={y(last)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
                </g>
              );
            })}
          </g>
          {timeTicks(times, plotW).map(({ i, label }, k, ticksX) => (
            <text key={i} x={x(i)} y={height - 4} textAnchor={k === 0 ? "start" : k === ticksX.length - 1 ? "end" : "middle"} className="num fill-faint text-[11px]">
              {label}
            </text>
          ))}
          {hover ? (
            <>
              <line x1={hover.x} x2={hover.x} y1={padT} y2={padT + plotH} stroke="var(--line-strong)" strokeWidth={1} />
              {series.map((s) => (
                <circle key={s.key} cx={hover.x} cy={y(s.values[hover.i] ?? 0)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} style={{ opacity: highlight && highlight !== s.key ? 0.2 : 1 }} />
              ))}
            </>
          ) : null}
          <rect x={padL} y={0} width={plotW} height={padT + plotH} fill="transparent" onMouseMove={move} onMouseLeave={() => (setHover(null), onHighlight?.(null))} />
        </svg>
      ) : null}
      {hover ? (
        <Tooltip
          x={hover.x}
          width={width}
          title={`${monthDay(times[hover.i]!)} ${new Date(times[hover.i]!).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" })} UTC`}
          rows={[...series]
            .sort((a, b) => (b.values[hover.i] ?? 0) - (a.values[hover.i] ?? 0))
            .map((s) => ({ key: s.key, color: s.color, label: s.label, value: pct(s.values[hover.i] ?? 0, 2) }))}
        />
      ) : null}
    </div>
  );
}

export interface LegendRow {
  key: string;
  label: string;
  color: string;
  value: string;
  change?: number | null;
  image?: string | null;
  href?: string;
}

/**
 * The table beside a chart: swatch, name, latest value and (optionally) its change. It is the
 * identity channel for the chart's colours and the readable fallback for every value.
 */
export function LegendTable({ rows, valueHead = "Latest", changeHead, highlight, onHighlight, footer }: { rows: LegendRow[]; valueHead?: string; changeHead?: string; highlight?: string | null; onHighlight?: (key: string | null) => void; footer?: ReactNode }) {
  return (
    <div className="min-w-0 text-[14px]">
      <div className="label flex items-center gap-2.5 pb-2">
        <span className="flex-1">Name</span>
        <span className="w-[72px] text-right">{valueHead}</span>
        {changeHead ? <span className="w-[56px] text-right">{changeHead}</span> : null}
      </div>
      {rows.map((r) => {
        const body = (
          <>
            <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: r.color }} />
            {r.image ? <AssetIcon src={r.image} symbol={r.label} size={16} /> : null}
            <span className="min-w-0 flex-1 truncate text-fg/90">{r.label}</span>
            <span className="num w-[72px] text-right text-[13.5px] text-fg">{r.value}</span>
            {changeHead ? <span className={`num w-[56px] text-right text-[13.5px] ${tone(r.change)}`}>{pct(r.change)}</span> : null}
          </>
        );
        const cls = `flex h-8 items-center gap-2.5 rounded-md px-1 -mx-1 transition-[background-color,opacity] duration-150 ${highlight && highlight !== r.key ? "opacity-40" : ""} hover:bg-hover`;
        return r.href ? (
          <Link key={r.key} href={r.href} className={cls} onMouseEnter={() => onHighlight?.(r.key)} onMouseLeave={() => onHighlight?.(null)}>
            {body}
          </Link>
        ) : (
          <div key={r.key} className={cls} onMouseEnter={() => onHighlight?.(r.key)} onMouseLeave={() => onHighlight?.(null)}>
            {body}
          </div>
        );
      })}
      {footer}
    </div>
  );
}

/** A true part-to-whole: segments with a 2px surface gap and the total in the middle. */
export function Donut({ parts, size = 200, center, sub }: { parts: { key: string; label: string; color: string; value: number }[]; size?: number; center: string; sub: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const on = useOn();
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const r = size / 2 - 4;
  const inner = r * 0.64;
  let angle = -Math.PI / 2;
  const arcs = parts.map((p) => {
    const sweep = (p.value / total) * Math.PI * 2;
    const a0 = angle;
    const a1 = angle + sweep;
    angle = a1;
    const pt = (rad: number, a: number) => `${(size / 2 + rad * Math.cos(a)).toFixed(2)},${(size / 2 + rad * Math.sin(a)).toFixed(2)}`;
    const large = sweep > Math.PI ? 1 : 0;
    const d = `M${pt(r, a0)}A${r},${r} 0 ${large} 1 ${pt(r, a1)}L${pt(inner, a1)}A${inner},${inner} 0 ${large} 0 ${pt(inner, a0)}Z`;
    return { ...p, d, share: p.value / total };
  });
  const shown = arcs.find((a) => a.key === hover);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} role="img" aria-label={`Share: ${parts.map((p) => p.label).join(", ")}`} style={{ transform: on ? "rotate(0deg) scale(1)" : "rotate(-25deg) scale(0.94)", opacity: on ? 1 : 0, transition: "transform 0.9s var(--ease), opacity 0.5s var(--ease)" }}>
        {arcs.map((a) => (
          <path key={a.key} d={a.d} fill={a.color} fillOpacity={0.9} stroke="var(--surface)" strokeWidth={2} strokeLinejoin="round" style={{ opacity: hover && hover !== a.key ? 0.35 : 1, transition: "opacity 0.15s var(--ease)" }} onMouseEnter={() => setHover(a.key)} onMouseLeave={() => setHover(null)} />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="num text-[22px] font-medium leading-none tracking-[-0.02em]">{shown ? `${(shown.share * 100).toFixed(1)}%` : center}</p>
          <p className="mt-1 max-w-[110px] truncate text-[12.5px] text-muted">{shown ? shown.label : sub}</p>
        </div>
      </div>
    </div>
  );
}

export interface BoardRow {
  key: string;
  label: string;
  sub?: string;
  image?: string | null;
  href?: string;
  value: number;
  valueText: string;
  change?: number | null;
  changeText?: string;
}

/**
 * A ranked list in the manner of a research terminal: rank, icon, name, value, change, and a thin
 * bar under each row whose length is the value against the leader's.
 */
export function Leaderboard({ rows, valueHead, changeHead, limit = 10 }: { rows: BoardRow[]; valueHead: string; changeHead?: string; limit?: number }) {
  const on = useOn();
  const shown = rows.slice(0, limit);
  const max = Math.max(...shown.map((r) => Math.abs(r.value)), 1);
  return (
    <div className="text-[14px]">
      <div className="label flex items-center gap-2.5 px-4 pb-1.5">
        <span className="flex-1">Name</span>
        <span className="w-[76px] text-right">{valueHead}</span>
        {changeHead ? <span className="w-[62px] text-right">{changeHead}</span> : null}
      </div>
      {shown.map((r, i) => {
        const body = (
          <>
            <span className="flex h-10 items-center gap-2.5">
              <span className="num w-4 text-[11px] text-faint">{i + 1}</span>
              {r.image !== undefined ? <AssetIcon src={r.image} symbol={r.label} size={18} /> : null}
              <span className="min-w-0 flex-1 truncate">
                <span className="text-fg/90">{r.label}</span>
                {r.sub ? <span className="ml-1.5 text-[12.5px] text-faint">{r.sub}</span> : null}
              </span>
              <span className="num w-[76px] text-right text-[13.5px]">{r.valueText}</span>
              {changeHead ? <span className={`num w-[62px] text-right text-[13.5px] ${tone(r.change)}`}>{r.changeText ?? pct(r.change)}</span> : null}
            </span>
            <span className="absolute bottom-0 left-4 right-4 h-[2px] overflow-hidden rounded-full bg-line/60">
              <span className="block h-full rounded-full bg-accent/70" style={{ width: on ? `${(Math.abs(r.value) / max) * 100}%` : 0, transition: `width 0.8s var(--ease) ${i * 30}ms` }} />
            </span>
          </>
        );
        const cls = "row relative block px-4";
        return r.href ? (
          <Link key={r.key} href={r.href} className={cls}>
            {body}
          </Link>
        ) : (
          <div key={r.key} className={cls}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Horizontal bars for sizes that do not add up to a whole: label, bar, value. When one value
 * dwarfs the rest (more than three times the runner-up), the scale follows the runner-up and the
 * outlier's bar runs to the end with a break in it, so the others stay readable.
 */
export function BarList({ rows, format = (n: number) => compactNum(n) }: { rows: { key: string; label: string; value: number; color?: string }[]; format?: (n: number) => string }) {
  const on = useOn();
  const sorted = rows.map((r) => r.value).sort((a, b) => b - a);
  const broken = sorted.length > 1 && sorted[0]! > sorted[1]! * 3;
  const scale = broken ? sorted[1]! * 1.25 : Math.max(sorted[0] ?? 1, 1);
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const over = r.value > scale;
        return (
          <div key={r.key} className="grid grid-cols-[minmax(0,120px)_minmax(0,1fr)_64px] items-center gap-3 text-[13.5px]">
            <span className="truncate text-fg/85">{r.label}</span>
            <span className="relative flex h-[10px] items-center">
              <span className="h-full rounded-l-[1px] rounded-r-[4px]" style={{ width: on ? `${Math.min(1, r.value / scale) * 100}%` : 0, background: r.color ?? "var(--s1)", transition: `width 0.8s var(--ease) ${i * 30}ms` }} />
              {over ? (
                <svg width="10" height="16" viewBox="0 0 10 16" role="img" aria-label="off scale" className="absolute right-[22%] text-surface">
                  <path d="M2 0 L7 8 L3 8 L8 16" fill="none" stroke="currentColor" strokeWidth="2.5" />
                </svg>
              ) : null}
            </span>
            <span className="num text-right text-fg/90">{format(r.value)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The card every chart sits in: title, the headline figure and its change, controls on the right. */
export function ChartCard({ title, figure, change, changeLabel, controls, children, className = "" }: { title: string; figure?: string; change?: number | null; changeLabel?: string; controls?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel min-w-0 overflow-hidden ${className}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pb-1 pt-3.5">
        <h3 className="text-[14px] font-semibold tracking-[-0.01em]">{title}</h3>
        {figure ? <span className="num text-[14px] text-muted">· {figure}</span> : null}
        {change !== undefined && change !== null ? (
          <span className={`num inline-flex h-[22px] items-center gap-1 rounded-md px-1.5 text-[12.5px] ${change >= 0 ? "bg-up-soft text-up" : "bg-down-soft text-down"}`}>
            <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden className={change < 0 ? "rotate-180" : ""}>
              <path d="M5 1.5l3.5 4.5h-2.3V8.5H3.8V6H1.5L5 1.5z" fill="currentColor" />
            </svg>
            {Math.abs(change).toFixed(1)}%{changeLabel ? <span className="opacity-70">{changeLabel}</span> : null}
          </span>
        ) : null}
        {controls ? <div className="ml-auto flex items-center gap-2">{controls}</div> : null}
      </header>
      {children}
    </section>
  );
}
