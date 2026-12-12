"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { compactUsd } from "@/lib/format";
import type { AssetConfluence, AssetSides } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { AssetIcon, Empty, Skeleton } from "../ui";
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

/** People on one side: the count, with how many of them are new today under it when looking at a week. */
function Count({ n, joined, side, lead }: { n: number; joined: number; side: "long" | "short"; lead: boolean }) {
  const color = side === "long" ? "text-up" : "text-down";
  return (
    <span className={`flex w-[26px] shrink-0 flex-col leading-none ${side === "long" ? "items-end" : "items-start"}`}>
      <AnimatedNumber value={n} format={(v) => (v < 0.5 ? "" : String(Math.round(v)))} intro={false} className={`num text-[13px] ${color} ${lead ? "font-semibold" : "opacity-80"}`} />
      {joined > 0 ? (
        <span className={`num mt-[3px] text-[9.5px] ${color} opacity-70`} title={`${joined} joined in the last 24 hours`}>
          +{joined}
        </span>
      ) : null}
    </span>
  );
}

/** One asset: longs gathered left, shorts right. Opens to show who. Shared with the Markets front page. */
export function ConfluenceRow({ a, i, open, onToggle, hours, now }: { a: AssetConfluence; i: number; open: boolean; onToggle: () => void; hours: string; now: number }) {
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
        className={`tap press-row flex h-11 w-full items-center gap-2 px-3 text-left ${open ? "bg-raised/45" : "hover:bg-hover/60"}`}
        style={{ "--face-wait": `${120 + i * 26}ms` } as CSSProperties}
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
      <SidesList sides={data} loading={loading} now={now} open={open} stacked />
      <Link href={`/asset/${a.assetId}`} tabIndex={open ? 0 : -1} className="tap mx-2 mt-1 flex h-8 items-center justify-center rounded-lg text-[12px] text-muted hover:bg-raised hover:text-fg">
        Open {a.symbol}
      </Link>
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
  const { data, loading } = useModule<AssetConfluence[]>("confluence", { hours: period.value, rank: rank.value, limit: "10" }, 60);
  const now = useNow();
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = data ?? [];
  const list = useFlip<HTMLUListElement>(rows.map((a) => a.assetId).join(), `${openId}`);
  const next = <T extends { value: string }>(all: T[], current: T) => all[(all.indexOf(current) + 1) % all.length]!;
  return (
    <Frame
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
      {loading ? (
        <Skeleton rows={5} height={30} />
      ) : rows.length === 0 ? (
        <Empty title={rank.value === "forming" ? "Nobody took a new side today" : "No one has taken a side yet"}>{rank.value === "strongest" ? `Nothing in ${period.words}.` : "Try Strongest."}</Empty>
      ) : (
        // Keyed on what is being ranked, so a new ranking settles in; within one, rows slide.
        <ul ref={list} key={`${period.value}${rank.value}`} className="settle">
          {rows.map((a, i) => (
            <ConfluenceRow key={a.assetId} a={a} i={i} hours={period.value} now={now} open={openId === a.assetId} onToggle={() => setOpenId((id) => (id === a.assetId ? null : a.assetId))} />
          ))}
        </ul>
      )}
    </Frame>
  );
}
