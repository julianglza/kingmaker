"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Empty, Skeleton } from "@/components/ui";

/** False on the first frame, true after: marks start at zero and grow to their value. */
export function useGrown(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return on;
}

/** The live width of an element. */
export function useWidth<T extends HTMLElement>() {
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

export const GROW = "transition-[width] duration-700 ease-out-soft";
export const FADE = "transition-[filter] duration-[160ms] ease-out-soft";
/** Dims a mark while a different one is under the pointer. A filter, because the entrance animation holds `opacity`. */
export const dim = (hover: string | null, id: string) => (hover !== null && hover !== id ? "[filter:opacity(0.4)]" : "");
/** A wash of green or red whose strength follows the size of the move. */
export const tint = (change: number | null, full: number, lo = 6, hi = 18) =>
  change === null || change === 0 ? "var(--raised)" : `color-mix(in srgb, var(${change > 0 ? "--up" : "--down"}) ${(lo + Math.min(1, Math.abs(change) / full) * (hi - lo)).toFixed(1)}%, transparent)`;
export const stagger = (i: number) => ({ "--i": Math.min(i, 14) }) as CSSProperties;

export interface SortState<K extends string> {
  key: K;
  desc: boolean;
}

/**
 * One sorting behaviour for every market table: click a column to sort by it, largest first
 * (A to Z for text); click again to reverse. Missing values always sit at the bottom.
 */
export function useSorted<T, K extends string>(rows: T[], columns: Partial<Record<K, (row: T) => number | string | null | undefined>>, initial: SortState<K>) {
  const [sort, setSort] = useState<SortState<K>>(initial);
  const sorted = useMemo(() => {
    const pick = columns[sort.key];
    if (!pick) return rows;
    const dir = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = pick(a);
      const y = pick(b);
      const noX = x === null || x === undefined || (typeof x === "number" && !Number.isFinite(x));
      const noY = y === null || y === undefined || (typeof y === "number" && !Number.isFinite(y));
      if (noX || noY) return noX === noY ? 0 : noX ? 1 : -1;
      if (typeof x === "string" || typeof y === "string") return String(x).localeCompare(String(y)) * dir;
      return (x - y) * dir;
    });
    // The column readers are constant per table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort]);
  const onSort = (key: K) =>
    setSort((s) => {
      if (s.key === key) return { key, desc: !s.desc };
      const sample = rows.map((r) => columns[key]?.(r)).find((v) => v !== null && v !== undefined);
      return { key, desc: typeof sample !== "string" };
    });
  return { rows: sorted, sort, onSort, setSort };
}

/**
 * The layout of a market view on a wide screen: the picture on the left, the table beside it, so
 * neither is stretched across the whole window. On a narrow screen they stack.
 */
export function Split({ lead, children, wide = false }: { lead: ReactNode; children: ReactNode; wide?: boolean }) {
  // A table with many columns gets more of the row, so it does not have to scroll sideways.
  return (
    <div className={`grid items-start gap-x-3 ${wide ? "xl:grid-cols-[minmax(0,3fr)_minmax(0,9fr)]" : "xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"}`}>
      <div className="min-w-0 xl:sticky xl:top-3">{lead}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** The lead panel of a tab: the one thing to read first. */
export function Lead({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`panel @container mb-3 overflow-hidden ${className}`}>{children}</section>;
}

/** A headline figure with its one-word label underneath. */
export function Figure({ label, children, color, small }: { label: string; children: ReactNode; color?: string; small?: boolean }) {
  return (
    <div className="min-w-0 leading-tight">
      <p className={`num truncate ${small ? "text-[14px] font-medium" : "text-[22px] tracking-[-0.02em]"} ${color ?? ""}`}>{children}</p>
      <p className="label mt-1 truncate">{label}</p>
    </div>
  );
}

/** How many are up against how many are down, as two counts over one thin bar. */
export function Breadth({ up, down, label, on }: { up: number; down: number; label: string; on: boolean }) {
  return (
    <div className="shrink-0 leading-tight" title={`${up} up, ${down} down`}>
      <p className="num flex items-center gap-2.5 text-[14px] font-medium">
        <span className="flex items-center gap-1 text-up">
          <Arrow />
          {up}
        </span>
        <span className="flex items-center gap-1 text-down">
          <Arrow down />
          {down}
        </span>
      </p>
      <span className="mt-1.5 flex h-[3px] w-[88px] overflow-hidden rounded-full bg-raised">
        <span className={`flex h-full gap-px ${GROW}`} style={{ width: on ? "100%" : 0 }}>
          <span className="bg-up" style={{ flex: up }} />
          <span className="bg-down" style={{ flex: down }} />
        </span>
      </span>
      <p className="label mt-1">{label}</p>
    </div>
  );
}

export function Arrow({ down }: { down?: boolean }) {
  return (
    <svg width="7" height="6" viewBox="0 0 7 6" aria-hidden className={down ? "rotate-180" : ""}>
      <path d="M3.5 0.5L6.5 5.5h-6z" fill="currentColor" />
    </svg>
  );
}

/**
 * The reference table of a tab. It scrolls inside its own frame in both directions and keeps its
 * header in view, so a long table never loses its columns and a wide one never pushes the page.
 */
export function DataTable({ minWidth, loading, empty, head, children, tableKey }: { minWidth: number; loading?: boolean; empty?: string | null; head: ReactNode; children: ReactNode; tableKey?: string }) {
  return (
    <section className="panel overflow-hidden">
      {loading ? (
        <Skeleton rows={14} height={44} shape="table" />
      ) : empty ? (
        <Empty title={empty} />
      ) : (
        <div className="scroll-x max-h-[min(72vh,760px)] overflow-y-auto overscroll-contain">
          <table
            key={tableKey}
            className="w-full border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0 [&_td]:border-b [&_td]:border-line [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:border-b [&_thead_th]:border-line [&_thead_th]:bg-surface"
            style={{ minWidth }}
          >
            <thead>
              <tr>{head}</tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A plain column header, for columns that cannot be sorted. */
export function Th({ children, left }: { children?: ReactNode; left?: boolean }) {
  return <th className={`label h-11 whitespace-nowrap px-3 font-normal ${left ? "text-left" : "text-right"}`}>{children}</th>;
}
