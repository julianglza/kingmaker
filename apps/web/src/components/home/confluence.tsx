"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { ago } from "@/lib/format";
import type { AssetSides, Confluence, ConfluencePerson } from "@/lib/types";
import { Avatar, Bone, Skeleton } from "../ui";

/**
 * The shared pieces of Confluence, the same wherever it shows: a stack of faces, one person's row,
 * the list of who else is on a call's side, and the two sides of an asset.
 */

/**
 * Faces overlapped into a stack. `spread` fans them apart (a stack that opens); `sides` rings each
 * face green or red by the side its person is on; `enter` makes them arrive one by one.
 */
export function Faces({
  people,
  max = 5,
  size = 16,
  spread = false,
  sides = false,
  enter = false,
  reverse = false,
}: {
  people: ConfluencePerson[];
  max?: number;
  size?: number;
  spread?: boolean;
  sides?: boolean;
  enter?: boolean;
  /** Stack from the right, so the stack grows leftward toward what it belongs to. */
  reverse?: boolean;
}) {
  const faces = people.slice(0, max);
  const lap = -Math.round(size * 0.36);
  return (
    <span className={`flex items-center ${reverse ? "flex-row-reverse" : ""}`} aria-hidden>
      {faces.map((p, i) => (
        <span
          key={`${p.id}${i}`}
          className={`rounded-full ring-2 ring-surface transition-[margin] duration-300 ease-out-soft ${enter ? "face-in" : ""}`}
          style={{ [reverse ? "marginRight" : "marginLeft"]: i === 0 ? 0 : spread ? 3 : lap, zIndex: faces.length - i, "--i": i } as CSSProperties}
          title={p.who}
        >
          <Avatar src={p.whoAvatar} name={p.who} size={size} ring={sides ? (p.side === "long" ? "up" : "down") : null} />
        </span>
      ))}
    </span>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className={`shrink-0 text-faint transition-transform duration-300 ease-out-soft ${open ? "rotate-180" : ""}`}>
      <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * "Confluence" and the faces of everyone else on the same side of the same asset around the same
 * time. Pressed, the faces fan out and the list below opens.
 */
export function ConfluenceChip({ data, open, onToggle, controls }: { data: Confluence; open: boolean; onToggle: () => void; controls: string }) {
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
      <Faces people={data.people} spread={open} />
      <span className="num text-fg/80">{data.total}</span>
      <Chevron open={open} />
    </button>
  );
}

function sideWord(p: ConfluencePerson): string {
  if (p.kind === "take") return p.side === "long" ? "Bullish" : "Bearish";
  const word = p.side === "long" ? "Long" : "Short";
  return p.leverage && p.leverage > 1 ? `${word} ${p.leverage}x` : word;
}

/** One person: their byline as the feed shows it, the side they took, and when. Opens their page. */
export function PersonRow({ p, now, focusable = true }: { p: ConfluencePerson; now: number; focusable?: boolean }) {
  return (
    <Link href={`/source/${p.id}`} tabIndex={focusable ? 0 : -1} title={p.headline ?? undefined} className="tap row flex h-10 min-w-0 items-center gap-2.5 rounded-lg px-2 hover:bg-raised">
      <Avatar src={p.avatar} name={p.name} size={22} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {/* The name gives way first, so the label beside it stays readable. */}
        <span className="max-w-[58%] shrink-0 truncate text-[13px] font-semibold text-fg">{p.name}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-faint">{p.context}</span>
      </span>
      <span className={`shrink-0 text-[12px] font-medium ${p.side === "long" ? "text-up" : "text-down"}`}>{sideWord(p)}</span>
      <span className="num w-8 shrink-0 text-right text-[11.5px] text-faint">{ago(p.calledAt, now)}</span>
    </Link>
  );
}

/** Who else is on a call's side, each a link to their page, nearest in time to the call first. */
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
              <PersonRow p={p} now={now} focusable={open} />
            </li>
          ))}
        </ul>
        {data.total > data.people.length ? <p className="mt-1 px-2 text-[11.5px] text-faint">and {data.total - data.people.length} more</p> : null}
      </div>
    </div>
  );
}

/**
 * The two sides of one asset, longs beside shorts (stacked when narrow), latest first. `more` is
 * how many people on each side the list leaves out.
 */
export function SidesList({
  sides,
  now,
  open = true,
  loading = false,
  more,
  expect,
  stacked = false,
}: {
  sides: Pick<AssetSides, "long" | "short"> | null | undefined;
  now: number;
  open?: boolean;
  loading?: boolean;
  more?: { long: number; short: number };
  /** How many people each side will list, when already known: the list is that tall while it loads. */
  expect?: { long: number; short: number };
  /** Always one column: for narrow modules. */
  stacked?: boolean;
}) {
  const layout = `grid gap-x-4 gap-y-1 ${stacked || (expect ? expect.long === 0 || expect.short === 0 : false) ? "" : "@[560px]:grid-cols-2"}`;
  if (loading || !sides) {
    if (!expect) return <Skeleton rows={3} height={40} shape="people" />;
    // The row already says how many stand on each side, so the list takes its full height at
    // once and what sits under it moves one time, with the opening, not again when the names land.
    return (
      <div className={layout} aria-hidden>
        {(["long", "short"] as const)
          .filter((side) => expect[side] > 0)
          .map((side) => (
            <div key={side} className="min-w-0">
              <p className={`px-2 pb-0.5 pt-1.5 text-[11px] font-medium ${side === "long" ? "text-up" : "text-down"}`}>
                {side === "long" ? "Long" : "Short"} <span className="num">{expect[side]}</span>
              </p>
              {Array.from({ length: expect[side] }, (_, i) => (
                <div key={i} className="flex h-10 items-center gap-2.5 px-2">
                  <Bone className="h-[22px] w-[22px] shrink-0 !rounded-full" />
                  <Bone className="h-2.5" style={{ width: `${28 + ((i * 17) % 30)}%` }} />
                  <span className="flex-1" />
                  <Bone className="h-2.5 w-9 shrink-0" />
                </div>
              ))}
            </div>
          ))}
      </div>
    );
  }
  const groups = (
    [
      ["long", "Long", sides.long],
      ["short", "Short", sides.short],
    ] as const
  ).filter(([, , list]) => list.length > 0);
  return (
    <div key={String(open)} className={`grid gap-x-4 gap-y-1 ${stacked || groups.length < 2 ? "" : "@[560px]:grid-cols-2"}`}>
      {groups.map(([side, label, list], g) => (
        <div key={side} className="min-w-0">
          <p className={`px-2 pb-0.5 pt-1.5 text-[11px] font-medium ${side === "long" ? "text-up" : "text-down"}`}>
            {label} <span className="num">{list.length + (more?.[side] ?? 0)}</span>
          </p>
          <ul>
            {list.map((p, i) => (
              <li key={`${p.id}${i}`} className={open ? "stagger" : ""} style={{ "--i": i + g * 2 } as CSSProperties}>
                <PersonRow p={p} now={now} focusable={open} />
              </li>
            ))}
          </ul>
          {more?.[side] ? <p className="px-2 pb-1 text-[11.5px] text-faint">and {more[side]} more</p> : null}
        </div>
      ))}
    </div>
  );
}
