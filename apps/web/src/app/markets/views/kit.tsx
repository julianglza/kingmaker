"use client";

import { useEffect, useState, type ReactNode } from "react";
import { pct, tone } from "@/lib/format";
import { GROW } from "./shared";

/**
 * Pieces shared by the redesigned Markets tabs: two-line sortable headers in the manner of a
 * research terminal ("Price" over "Change 30d"), signed percent cells, and the longs-against-shorts
 * bar that marks every coin the sources have talked about.
 */

/** The current time, read after mount and every minute, for "2h ago" labels. Zero until then. */
export function useNow(): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export const CELL = "num h-11 whitespace-nowrap px-3 text-right text-[13.5px]";
export const STICKY = "sticky left-0 z-[1] bg-surface group-hover:bg-hover transition-colors duration-150";

/** A column header with a quiet second line, sortable when given an id. */
export function Head<K extends string>({ id, label, sub, sort, onSort, left, sticky, className = "" }: { id?: K; label: string; sub?: string; sort?: { key: K; desc: boolean }; onSort?: (key: K) => void; left?: boolean; sticky?: boolean; className?: string }) {
  const active = id !== undefined && sort?.key === id;
  const inner = (
    <span className={`inline-flex flex-col leading-[1.25] ${left ? "items-start" : "items-end"}`}>
      <span className={`flex items-center gap-1 text-[11px] ${active ? "text-fg" : "text-muted"}`}>
        {left ? null : id ? <Caret active={active} desc={sort?.desc ?? true} /> : null}
        {label}
        {left && id ? <Caret active={active} desc={sort?.desc ?? true} /> : null}
      </span>
      {sub ? <span className="text-[11px] text-faint">{sub}</span> : null}
    </span>
  );
  return (
    <th className={`h-11 whitespace-nowrap px-3 align-middle font-normal ${left ? "text-left" : "text-right"} ${sticky ? "left-0 z-20" : ""} ${className}`} aria-sort={active ? (sort!.desc ? "descending" : "ascending") : undefined}>
      {id && onSort ? (
        <button type="button" onClick={() => onSort(id)} className="tap -my-1 rounded-md py-1 hover:text-fg">
          {inner}
        </button>
      ) : (
        inner
      )}
    </th>
  );
}

function Caret({ active, desc }: { active: boolean; desc: boolean }) {
  return (
    <svg width="7" height="9" viewBox="0 0 7 9" aria-hidden className={active ? "text-fg" : "opacity-0"}>
      <path d={desc ? "M3.5 8L0.5 4h6z" : "M3.5 1L6.5 5h-6z"} fill="currentColor" />
    </svg>
  );
}

/** A signed percent, green or red. */
export function Delta({ value, digits = 1, className = "" }: { value: number | null | undefined; digits?: number; className?: string }) {
  return <span className={`${tone(value)} ${className}`}>{pct(value, digits)}</span>;
}

/** Longs against shorts: the two counts either side of one thin bar. Empty when nobody has called it. */
export function LeanBar({ longs, shorts, on = true, width = 56, what = "over 30 days" }: { longs: number; shorts: number; on?: boolean; width?: number; what?: string }) {
  if (longs + shorts === 0) return <span className="text-faint">–</span>;
  return (
    <span className="num inline-flex items-center justify-end gap-1.5 text-[12.5px]" title={`${longs} long, ${shorts} short ${what}`}>
      <span className="w-5 text-right text-up">{longs}</span>
      <span className="block h-[5px] overflow-hidden rounded-full bg-raised" style={{ width }}>
        <span className={`flex h-full gap-px ${GROW}`} style={{ width: on ? "100%" : 0 }}>
          <span className="rounded-l-full bg-up" style={{ flex: longs }} />
          <span className="rounded-r-full bg-down" style={{ flex: shorts }} />
        </span>
      </span>
      <span className="w-5 text-left text-down">{shorts}</span>
    </span>
  );
}

/** A section title inside a tab, with an optional note and controls on the right. */
export function SectionHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-2.5 flex flex-wrap items-end gap-x-3 gap-y-2 px-0.5">
      <div className="min-w-0">
        <h2 className="text-[14px] font-semibold tracking-[-0.01em]">{title}</h2>
        {note ? <p className="mt-0.5 text-[12.5px] text-muted">{note}</p> : null}
      </div>
      {children ? <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

/** A quiet search field for filtering a table in place. */
export function Filter({ value, onChange, placeholder = "Filter" }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <label className="relative block w-full sm:w-56">
      <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint">
        <circle cx="5.5" cy="5.5" r="4" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8.6 8.6L12 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={placeholder}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        maxLength={40}
        className="tap h-8 w-full rounded-lg border border-line bg-bg pl-8 pr-2.5 text-[12.5px] outline-none placeholder:text-faint hover:border-line-strong focus:border-line-strong"
      />
    </label>
  );
}
