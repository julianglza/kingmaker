"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { ago } from "@/lib/format";
import type { Confluence } from "@/lib/types";
import { Avatar } from "../ui";

const STACK = 5;

/**
 * "Confluence" and the faces of everyone else on the same side of the same asset around the same
 * time. Pressed, the faces fan out and the list below opens.
 */
export function ConfluenceChip({ data, open, onToggle, controls }: { data: Confluence; open: boolean; onToggle: () => void; controls: string }) {
  const faces = data.people.slice(0, STACK);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      title={`${data.total} others on the same side within ${data.days} days of this call`}
      className={`settle tap inline-flex h-7 items-center gap-2 rounded-full px-2.5 text-[12.5px] hover:bg-raised hover:text-fg ${open ? "bg-raised text-fg" : "text-muted"}`}
    >
      Confluence
      <span className="flex items-center" aria-hidden>
        {faces.map((p, i) => (
          <span
            key={`${p.id}${i}`}
            className="rounded-full ring-2 ring-surface transition-[margin] duration-300 ease-out-soft"
            style={{ marginLeft: i === 0 ? 0 : open ? 3 : -6, zIndex: faces.length - i }}
          >
            <Avatar src={p.avatar} name={p.name} size={16} />
          </span>
        ))}
      </span>
      <span className="num text-fg/80">{data.total}</span>
      <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className={`-ml-0.5 text-faint transition-transform duration-300 ease-out-soft ${open ? "rotate-180" : ""}`}>
        <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function side(p: Confluence["people"][number], direction: "long" | "short"): string {
  if (p.kind === "take") return direction === "long" ? "Bullish" : "Bearish";
  const word = direction === "long" ? "Long" : "Short";
  return p.leverage && p.leverage > 1 ? `${word} ${p.leverage}x` : word;
}

/** Who they are, each a link to their page, nearest in time to this call first. */
export function ConfluenceList({ id, data, open, direction, symbol, now }: { id: string; data: Confluence; open: boolean; direction: "long" | "short"; symbol: string | null; now: number }) {
  return (
    <div id={id} className="expand" data-open={open} aria-hidden={!open}>
      <div>
        <p className="label mt-3 px-0.5">
          {data.total} {data.total === 1 ? "other" : "others"} {direction === "long" ? "long" : "short"} {symbol ?? "this"} within {data.days} days
        </p>
        {/* Keyed on open, so the rows rise in again each time the list opens. */}
        <ul key={String(open)} className="mt-1.5 grid gap-x-3 @[720px]:grid-cols-2">
          {data.people.map((p, i) => (
            <li key={`${p.id}${i}`} className={open ? "stagger" : ""} style={{ "--i": i } as CSSProperties}>
              <Link href={`/source/${p.id}`} tabIndex={open ? 0 : -1} className="tap row flex h-10 min-w-0 items-center gap-2.5 rounded-lg px-2 hover:bg-raised">
                <Avatar src={p.avatar} name={p.name} size={22} />
                <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                  {/* The name gives way first, so the label beside it stays readable. */}
                  <span className="max-w-[58%] shrink-0 truncate text-[13px] font-semibold text-fg">{p.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-faint">{p.context}</span>
                </span>
                <span className={`shrink-0 text-[12px] font-medium ${direction === "long" ? "text-up" : "text-down"}`}>{side(p, direction)}</span>
                <span className="num w-8 shrink-0 text-right text-[11.5px] text-faint">{ago(p.calledAt, now)}</span>
              </Link>
            </li>
          ))}
        </ul>
        {data.total > data.people.length ? <p className="mt-1 px-2 text-[11.5px] text-faint">and {data.total - data.people.length} more</p> : null}
      </div>
    </div>
  );
}
