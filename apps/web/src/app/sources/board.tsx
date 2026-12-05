"use client";

import Link from "next/link";
import { useMemo, useState, type CSSProperties } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { Segmented } from "@/components/segmented";
import { Avatar, Empty } from "@/components/ui";
import { ago, pct, tone } from "@/lib/format";
import type { Mark, SourceRow } from "@/lib/sources";
import { MuteSwitch, useGrown } from "./controls";
import { KIND } from "./kinds";


/** A source needs this many resolved calls before its hit rate is ranked above the rest. */
const ENOUGH = 3;

const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

/** Hit rate as a ring. Drawn quieter until there are enough resolved calls to mean something. */
export function HitRing({ hits, resolved, size = 38, on }: { hits: number; resolved: number; size?: number; on: boolean }) {
  const stroke = size >= 64 ? 5 : 3;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const ratio = resolved > 0 ? hits / resolved : 0;
  const firm = resolved >= ENOUGH;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title={`${hits} of ${resolved} hit`}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={firm ? "var(--accent)" : "var(--faint)"}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${on ? c * ratio : 0} ${c}`}
          style={{ transition: "stroke-dasharray 0.7s var(--ease)" }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <AnimatedNumber value={ratio * 100} format={(n) => (size >= 64 ? `${n.toFixed(0)}%` : n.toFixed(0))} className={`num leading-none ${size >= 64 ? "text-[19px]" : "text-[11.5px]"} ${firm ? "" : "text-muted"}`} />
      </div>
    </div>
  );
}

/** Resolved calls in order, oldest first: hits rise above the line, misses fall below it. */
export function Run({ marks, slots = 10, on, large }: { marks: Mark[]; slots?: number; on: boolean; large?: boolean }) {
  const shown = marks.slice(-slots);
  const empty = Math.max(0, slots - shown.length);
  const half = large ? 14 : 9;
  const width = large ? 7 : 5;
  return (
    <div className="relative flex shrink-0 items-center" style={{ height: half * 2 + 2, gap: large ? 3 : 2 }} role="img" aria-label={`${shown.filter((m) => m.hit).length} hits in the last ${shown.length} resolved calls`}>
      <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-line" />
      {Array.from({ length: empty }, (_, i) => (
        <span key={`e${i}`} className="relative rounded-full bg-raised" style={{ width, height: 3 }} />
      ))}
      {shown.map((m, i) => (
        <span key={m.id} className="relative" style={{ width, height: half * 2 + 2 }} title={`${m.symbol ?? "Call"} ${pct(m.returnPct)}`}>
          <span
            className={`absolute inset-x-0 rounded-[2px] transition-[height] duration-500 ease-out-soft ${m.hit ? "bottom-1/2 mb-px bg-up" : "top-1/2 mt-px bg-down"}`}
            style={{ height: on ? half : 0, transitionDelay: `${i * 28}ms` }}
          />
        </span>
      ))}
    </div>
  );
}

type Sort = "rate" | "calls" | "return";

const SORTS: { value: Sort; label: string }[] = [
  { value: "rate", label: "Hit rate" },
  { value: "calls", label: "Resolved" },
  { value: "return", label: "Return" },
];

function Head({ title, count, children }: { title: string; count?: number; children?: React.ReactNode }) {
  return (
    <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
      <h2 className="text-[12.5px] font-medium">{title}</h2>
      {count !== undefined ? <span className="num text-[11px] text-faint">{count}</span> : null}
      <span className="ml-auto flex min-w-0 items-center gap-2.5">{children}</span>
    </div>
  );
}

/** Scored sources ranked by how their calls turned out. */
export function Leaderboard({ rows, canMute = false }: { rows: SourceRow[]; canMute?: boolean }) {
  const [sort, setSort] = useState<Sort>("rate");
  const on = useGrown();
  const ranked = useMemo(() => {
    const rate = (s: SourceRow) => (s.resolved ? (s.hits ?? 0) / s.resolved : 0);
    return [...rows].sort((a, b) => {
      if (sort === "calls") return (b.resolved ?? 0) - (a.resolved ?? 0) || rate(b) - rate(a);
      if (sort === "return") return (b.avgReturn ?? -Infinity) - (a.avgReturn ?? -Infinity);
      const firm = Number((b.resolved ?? 0) >= ENOUGH) - Number((a.resolved ?? 0) >= ENOUGH);
      return firm || rate(b) - rate(a) || (b.resolved ?? 0) - (a.resolved ?? 0) || (b.avgReturn ?? 0) - (a.avgReturn ?? 0);
    });
  }, [rows, sort]);
  return (
    <section className="panel mb-4 overflow-hidden">
      <Head title="Leaderboard" count={rows.length}>
        <Segmented size="sm" options={SORTS} value={sort} onChange={setSort} />
      </Head>
      {ranked.length === 0 ? (
        <Empty title="No resolved calls" />
      ) : (
        <>
          <div className="label hidden h-8 items-center gap-3 border-b border-line px-3.5 sm:flex">
            <span className="w-5" />
            <span className="min-w-0 flex-1">Source</span>
            <span className="w-[38px] text-center">Hit</span>
            <span className="w-[68px]">Last 10</span>
            <span className="w-14 text-right">Resolved</span>
            <span className="w-16 text-right">Avg return</span>
            <span className="w-[30px]" />
          </div>
          <ul key={sort}>
            {ranked.map((s, i) => (
              <li key={s.id} className="stagger row flex items-center gap-3 border-b border-line px-3.5 last:border-0" style={stagger(i)}>
                <Link href={`/source/${s.id}`} className={`flex min-h-[56px] min-w-0 flex-1 items-center gap-3 py-2 transition-opacity duration-300 ${s.muted ? "opacity-45" : ""}`}>
                  <span className="num w-5 shrink-0 text-[11px] text-faint">{i + 1}</span>
                  <Avatar src={s.avatar} name={s.name} size={30} />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-[13px] font-medium">{s.name}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-faint">
                      {KIND[s.kind] ?? s.kind}
                    </span>
                  </span>
                  <HitRing hits={s.hits ?? 0} resolved={s.resolved ?? 0} on={on} />
                  <span className="hidden w-[68px] sm:block">
                    <Run marks={s.record} on={on} />
                  </span>
                  <span className="num hidden w-14 text-right text-[12.5px] text-muted sm:block">{s.resolved}</span>
                  <span className={`num w-16 text-right text-[12.5px] ${tone(s.avgReturn)}`}>{pct(s.avgReturn)}</span>
                </Link>
                {canMute ? <MuteSwitch id={s.id} name={s.name} muted={s.muted} /> : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Sources listed by activity only: scored kinds with nothing resolved yet, or X accounts, which are never scored. */
export function ActivityList({ title, note, rows, now, canMute = false }: { title: string; note?: string; rows: SourceRow[]; now: number; canMute?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <section className="panel mb-4 overflow-hidden">
      <Head title={title} count={rows.length}>
        {note ? <span className="label truncate">{note}</span> : null}
      </Head>
      <ul className="-mb-px -mr-px grid sm:grid-cols-2 xl:grid-cols-3">
        {rows.map((s, i) => (
          <li key={s.id} className="stagger row flex items-center gap-3 border-b border-r border-line px-3.5" style={stagger(i)}>
            <Link href={`/source/${s.id}`} className={`flex h-[52px] min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-300 ${s.muted ? "opacity-45" : ""}`}>
              <Avatar src={s.avatar} name={s.name} size={28} />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-[12.5px] font-medium">{s.name}</span>
                <span className="num mt-0.5 block truncate text-[11px] text-faint">
                  <span className="font-sans">{s.kind === "x_account" && s.handle ? `@${s.handle}` : (KIND[s.kind] ?? s.kind)}</span> · {s.calls} <span className="font-sans">{s.calls === 1 ? "call" : "calls"}</span> · {s.signals - s.calls}{" "}
                  <span className="font-sans">{s.signals - s.calls === 1 ? "take" : "takes"}</span>
                </span>
              </span>
              <span className="num shrink-0 text-[11px] text-faint">{s.lastAt ? ago(s.lastAt, now) : "–"}</span>
            </Link>
            {canMute ? <MuteSwitch id={s.id} name={s.name} muted={s.muted} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
