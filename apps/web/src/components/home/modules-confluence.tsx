"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { compactUsd } from "@/lib/format";
import type { AssetConfluence, AssetSides } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { AssetIcon, Bone, Empty } from "../ui";
import { Faces, SidesList } from "./confluence";
import { Frame, useConfig, useNow } from "./frame";
import { useModule } from "./use-module";

const PERIODS = [
  { value: "24", label: "24H", words: "the last 24 hours" },
  { value: "168", label: "7D", words: "the last 7 days" },
];

const RANKS = [
  { value: "strongest", label: "Strongest", about: "Most people on one side" },
  { value: "forming", label: "Forming", about: "Most people who took a side in the last 24 hours" },
  { value: "split", label: "Split", about: "Most evenly divided" },
];

/**
 * Rows that change order slide to their new place instead of jumping (FLIP): each child marked
 * data-flip is measured after every render, and moved from where it was when `order` changes.
 */
function useFlip<T extends HTMLElement>(order: string, layout: string) {
  const ref = useRef<T>(null);
  const tops = useRef(new Map<string, number>());
  const last = useRef(order);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const moved = last.current !== order;
    last.current = order;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, number>();
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const key = child.dataset.flip;
      if (!key) continue;
      next.set(key, child.offsetTop);
      const before = tops.current.get(key);
      if (moved && !still && before !== undefined && before !== child.offsetTop) {
        child.animate([{ transform: `translateY(${before - child.offsetTop}px)` }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
      }
    }
    tops.current = next;
  }, [order, layout]);
  return ref;
}

const MARK = 13;

/**
 * People on one side: the count, with how many of them are new today raised on its right, the way
 * a change is written after a number. It is part of the count, so it sits against the digits and
 * away from the faces, where a "+2" would read as two more faces. The mark has its own slot on
 * both sides, and the short side is set in by the same width, so the two counts stay on one line
 * and at the same distance from the asset whether or not anyone joined.
 */
function Count({ n, joined, side, lead }: { n: number; joined: number; side: "long" | "short"; lead: boolean }) {
  const color = side === "long" ? "text-up" : "text-down";
  const long = side === "long";
  return (
    <span className="flex shrink-0 items-center leading-none" style={{ width: 20 + MARK, marginLeft: long ? 0 : MARK }}>
      <AnimatedNumber value={n} format={(v) => (v < 0.5 ? "" : String(Math.round(v)))} intro={false} className={`num text-[13px] ${long ? "w-[20px] text-right" : ""} ${color} ${lead ? "font-semibold" : "opacity-80"}`} />
      <span className={`num ml-px -translate-y-[5px] whitespace-nowrap text-[9px] font-medium leading-none ${color}`} title={joined > 0 ? `${joined} joined in the last 24 hours` : undefined}>
        {joined > 0 ? `+${joined}` : ""}
      </span>
    </span>
  );
}

// A row with room to breathe: the module shows as many of these as fit whole.
const ROW = 56;

/** How many whole rows fit in the module's body and how tall each then is, kept current as it is resized. */
function useWholeRows<T extends HTMLElement>(): [React.RefObject<T | null>, number | null, number] {
  const ref = useRef<T>(null);
  const [fit, setFit] = useState<number | null>(null);
  const [height, setHeight] = useState(ROW);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const rows = Math.max(1, Math.floor(el.clientHeight / ROW));
      setFit(rows);
      setHeight(Math.max(44, el.clientHeight / rows));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  return [ref, fit, height];
}

/** One asset: longs gathered left, shorts right. Opens to show who. Shared with the Markets front page. */
export function ConfluenceRow({ a, i, open, onToggle, hours, now, height }: { a: AssetConfluence; i: number; open: boolean; onToggle: () => void; hours: string; now: number; /** The row's height where the list sets it; 44px otherwise. */ height?: number }) {
  // The people are fetched the first time the row opens.
  const [built, setBuilt] = useState(false);
  const week = hours === "168";
  return (
    <li data-flip={a.assetId} className="stagger border-b border-line last:border-b-0" style={{ "--i": i } as CSSProperties}>
      <button
        type="button"
        onClick={() => {
          setBuilt(true);
          onToggle();
        }}
        aria-expanded={open}
        aria-controls={`confluence-row-${a.assetId}`}
        title={`${a.symbol}: ${a.longs} long, ${a.shorts} short`}
        className={`tap press-row flex h-11 w-full items-center gap-1.5 px-3 text-left ${open ? "bg-raised/45" : "hover:bg-hover/60"}`}
        style={{ "--face-wait": `${120 + i * 26}ms`, height } as CSSProperties}
      >
        {/* Longs gather left of the asset and shorts right, so the lean is the shape of the row. */}
        <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          <span className="@[380px]:hidden">
            <Faces people={a.faces.long} max={3} size={20} reverse enter spread={open} />
          </span>
          <span className="hidden @[380px]:block">
            <Faces people={a.faces.long} max={5} size={20} reverse enter spread={open} />
          </span>
          <Count n={a.longs} joined={week ? a.joined.long : 0} side="long" lead={a.longs >= a.shorts} />
        </span>
        <span className="flex w-[74px] shrink-0 items-center justify-center gap-1.5 text-[12.5px] font-semibold">
          <span className="relative">
            <AssetIcon src={a.image} symbol={a.symbol} size={18} />
            {a.fresh ? <span title="Someone took a side in the last hour" className="pulse-dot absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent ring-2 ring-surface" /> : null}
          </span>
          <span className="truncate">{a.symbol}</span>
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Count n={a.shorts} joined={week ? a.joined.short : 0} side="short" lead={a.shorts > a.longs} />
          <span className="@[380px]:hidden">
            <Faces people={a.faces.short} max={3} size={20} enter spread={open} />
          </span>
          <span className="hidden @[380px]:block">
            <Faces people={a.faces.short} max={5} size={20} enter spread={open} />
          </span>
        </span>
      </button>
      <div id={`confluence-row-${a.assetId}`} className="expand" data-open={open} aria-hidden={!open}>
        <div>{built ? <Detail a={a} hours={hours} open={open} now={now} /> : null}</div>
      </div>
    </li>
  );
}

/** One asset opened: how talk and tracked money split, then everyone on each side. */
function Detail({ a, hours, open, now }: { a: AssetConfluence; hours: string; open: boolean; now: number }) {
  const { data, loading } = useModule<AssetSides | null>("confluence-asset", { asset: a.assetId, hours }, 120);
  const money = a.money.long + a.money.short;
  return (
    <div className="border-t border-line bg-raised/30 px-1.5 pb-2 pt-1.5">
      {money > 0 ? (
        <div className="px-2 pb-1.5 pt-1">
          <p className="num flex items-baseline justify-between text-[11.5px]">
            <span className="text-up">{compactUsd(a.money.long)}</span>
            <span className="font-sans text-faint">
              tracked money · {a.money.wallets} {a.money.wallets === 1 ? "wallet" : "wallets"}
            </span>
            <span className="text-down">{compactUsd(a.money.short)}</span>
          </p>
          <span className="mt-1 flex h-1 gap-px overflow-hidden rounded-full">
            <span className="grow-x origin-left bg-up" style={{ flexGrow: Math.max(a.money.long, money * 0.005) }} />
            <span className="grow-x origin-right bg-down" style={{ flexGrow: Math.max(a.money.short, money * 0.005) }} />
          </span>
        </div>
      ) : null}
      <SidesList sides={data} loading={loading} now={now} open={open} expect={{ long: a.longs, short: a.shorts }} stacked />
      <Link href={`/asset/${a.assetId}`} tabIndex={open ? 0 : -1} className="tap mx-2 mt-1 flex h-8 items-center justify-center rounded-lg text-[12px] text-muted hover:bg-raised hover:text-fg">
        Open {a.symbol}
      </Link>
    </div>
  );
}

/** The module while it loads: faces either side of an asset, as the rows will be. */
function SidesSkeleton({ rows }: { rows: number }) {
  return (
    <div className="flex h-full flex-col" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-0 flex-1 items-center gap-2 border-b border-line px-3 last:border-b-0" style={{ maxHeight: 56 }}>
          <span className="flex flex-1 items-center justify-end gap-1.5">
            <Bone className="h-5 !rounded-full" style={{ width: 28 + ((i * 17) % 30) }} />
            <Bone className="h-2.5 w-4" />
          </span>
          <span className="flex w-[74px] items-center justify-center gap-1.5">
            <Bone className="h-[18px] w-[18px] !rounded-full" />
            <Bone className="h-2.5 w-8" />
          </span>
          <span className="flex flex-1 items-center gap-1.5">
            <Bone className="h-2.5 w-4" />
            <Bone className="h-5 !rounded-full" style={{ width: 24 + ((i * 23) % 30) }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Where your sources stand, asset by asset: people, each counted once, longs to the left and
 * shorts to the right. Open a row to see who.
 */
export function ConfluenceModule() {
  const [cfg, setCfg] = useConfig("confluence", { hours: "168", rank: "strongest" });
  const period = PERIODS.find((p) => p.value === cfg.hours) ?? PERIODS[1]!;
  const rank = RANKS.find((r) => r.value === cfg.rank) ?? RANKS[0]!;
  const { data, loading, failed } = useModule<AssetConfluence[]>("confluence", { hours: period.value, rank: rank.value, limit: "10" }, 60);
  const now = useNow();
  const [openId, setOpenId] = useState<string | null>(null);
  // Only whole rows are shown, sharing the module's height between them: a row cut in half at the
  // bottom edge reads as a glitch. With a row open the list scrolls instead.
  const [body, fit, rowHeight] = useWholeRows<HTMLDivElement>();
  // The list stays loose, every row and scrolling, until a row that was closed has finished folding.
  const [folding, setFolding] = useState(false);
  useEffect(() => {
    if (openId) {
      setFolding(true);
      return;
    }
    const t = setTimeout(() => setFolding(false), 460);
    return () => clearTimeout(t);
  }, [openId]);
  const loose = openId !== null || folding;
  const all = data ?? [];
  const rows = loose || fit === null ? all : all.slice(0, fit);
  const list = useFlip<HTMLUListElement>(rows.map((a) => a.assetId).join(), `${loose}`);
  const next = <T extends { value: string }>(all: T[], current: T) => all[(all.indexOf(current) + 1) % all.length]!;
  return (
    <Frame failed={failed}
      id="confluence"
      title="Confluence"
      href="/markets"
      controls={
        <>
          <button
            onClick={() => setCfg({ rank: next(RANKS, rank).value })}
            title={`${rank.about}. Click for ${next(RANKS, rank).label.toLowerCase()}.`}
            aria-label={`Ranked by ${rank.label}. Switch to ${next(RANKS, rank).label}.`}
            className="tap flex h-6 items-center rounded-md px-1.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg"
          >
            {rank.label}
          </button>
          <button
            onClick={() => setCfg({ hours: next(PERIODS, period).value })}
            aria-label={`Period: ${period.label}. Switch to ${next(PERIODS, period).label}.`}
            className="tap num flex h-6 items-center rounded-md px-1.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg"
          >
            {period.label}
          </button>
        </>
      }
    >
      <div ref={body} className="h-full">
      {loading ? (
        <SidesSkeleton rows={fit ?? 5} />
      ) : rows.length === 0 ? (
        <Empty title={rank.value === "forming" ? "Nobody took a new side today" : "No one has taken a side yet"}>{rank.value === "strongest" ? `Nothing in ${period.words}.` : "Try Strongest."}</Empty>
      ) : (
        // Keyed on what is being ranked, so a new ranking settles in; within one, rows slide.
        <ul ref={list} key={`${period.value}${rank.value}`} className={`settle ${loose ? "" : "flex h-full flex-col [&>li]:min-h-0 [&>li]:flex-1 [&>li>button]:!h-full"}`}>
          {rows.map((a, i) => (
            <ConfluenceRow key={a.assetId} a={a} i={i} hours={period.value} now={now} height={rowHeight - 1} open={openId === a.assetId} onToggle={() => setOpenId((id) => (id === a.assetId ? null : a.assetId))} />
          ))}
        </ul>
      )}
      </div>
    </Frame>
  );
}
