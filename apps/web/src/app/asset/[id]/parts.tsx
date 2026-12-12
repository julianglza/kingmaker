"use client";

import { useMemo, useState, type ReactNode } from "react";
import { SidesList } from "@/components/home/confluence";
import { FeedRow } from "@/components/home/feed-row";
import { Segmented, Tabs } from "@/components/segmented";
import { Empty } from "@/components/ui";
import { compactUsd } from "@/lib/format";
import type { AssetConfluence, AssetSides, FeedItem } from "@/lib/types";
import { useModule } from "@/components/home/use-module";
import { useGrown } from "../../sources/controls";
import { useNow } from "../../markets/views/kit";

const GROW = "transition-[flex-grow] duration-700 ease-out-soft";

type Filter = "all" | "calls" | "takes" | "long" | "short";
const PAGE = 15;

/**
 * What the sources said about this asset: all of it, or only the calls, the takes, the longs or
 * the shorts. Fifteen at a time, with more on request, so the page stays a page. Every row is
 * about this asset, so none repeats its ticker.
 */
export function AssetFeed({ items }: { items: FeedItem[] }) {
  const [now] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(PAGE);
  const match = (i: FeedItem, f: Filter) => (f === "calls" ? i.kind === "call" : f === "takes" ? i.kind === "take" : f === "long" || f === "short" ? i.direction === f : true);
  const tabs = (
    [
      ["all", "All"],
      ["calls", "Calls"],
      ["takes", "Takes"],
      ["long", "Long"],
      ["short", "Short"],
    ] as const
  )
    .map(([value, label]) => ({ value, label, count: items.filter((i) => match(i, value)).length }))
    .filter((t) => t.value === "all" || t.count > 0);
  const shown = useMemo(() => items.filter((i) => match(i, filter)), [items, filter]);
  return (
    <div className="@container">
      <div className="flex items-center border-b border-line pl-4 pr-2.5">
        <Tabs
          options={tabs}
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setLimit(PAGE);
          }}
        />
      </div>
      {shown.length === 0 ? (
        <Empty title="Nothing yet" />
      ) : (
        <div key={filter} className="settle">
          {shown.slice(0, limit).map((item, i) => (
            <FeedRow key={item.id} item={item} now={now} index={Math.max(0, i - (limit - PAGE))} hideAsset />
          ))}
        </div>
      )}
      {shown.length > limit ? (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="tap flex h-11 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
          Show more <span className="num ml-1.5 text-faint">{shown.length - limit}</span>
        </button>
      ) : null}
    </div>
  );
}

const PERIODS = [
  { value: "24", label: "24H" },
  { value: "168", label: "7D" },
];

/** One split as a bar with its two figures: people for talk, dollars for money. */
function Split({ label, long, short, text, on }: { label: string; long: number; short: number; text: [string, string]; on: boolean }) {
  return (
    <div className="min-w-0">
      <p className="num mb-1.5 flex items-baseline justify-between text-[12.5px]">
        <span className="text-up">{text[0]}</span>
        <span className="font-sans text-[11px] text-faint">{label}</span>
        <span className="text-down">{text[1]}</span>
      </p>
      <span className="flex h-[6px] gap-px overflow-hidden rounded-full bg-raised">
        <span className={`bg-up ${GROW}`} style={{ flexGrow: on ? Math.max(long, 0.001) : 0.001 }} />
        <span className={`bg-down ${GROW}`} style={{ flexGrow: on ? Math.max(short, 0.001) : 0.001 }} />
      </span>
    </div>
  );
}

/**
 * Confluence on one asset: how many people stand long and short, how what they say sits against
 * what tracked wallets hold, and who they are. The window switches between the last day and week.
 */
export function AssetConfluencePanel({ assetId, symbol, initial }: { assetId: string; symbol: string; initial: { board: AssetConfluence | null; sides: AssetSides } }) {
  const [hours, setHours] = useState("168");
  const on = useGrown();
  const now = useNow();
  const [all, setAll] = useState(false);
  // The week's is sent with the page; the day's is fetched when asked for.
  const day = hours === "24";
  const { data: boardDay } = useModule<AssetConfluence[]>("confluence", { hours: "24", assets: assetId }, 120);
  const { data: sidesDay, loading } = useModule<AssetSides | null>("confluence-asset", { asset: assetId, hours: "24" }, 120);
  const board = day ? (boardDay?.[0] ?? null) : initial.board;
  const sides = day ? sidesDay : initial.sides;
  const longs = sides?.long.length ?? 0;
  const shorts = sides?.short.length ?? 0;
  const money = board ? board.money.long + board.money.short : 0;
  const cut = (list: AssetSides["long"]) => (all ? list : list.slice(0, 5));
  const hidden = sides ? Math.max(0, longs - 5) + Math.max(0, shorts - 5) : 0;
  return (
    <section className="panel @container overflow-hidden">
      <div className="flex h-11 items-center gap-3 border-b border-line px-4">
        <h2 className="text-[14px] font-semibold">Confluence</h2>
        <span className="ml-auto">
          <Segmented size="sm" options={PERIODS} value={hours} onChange={setHours} />
        </span>
      </div>
      {day && loading ? (
        <div className="h-[120px]" aria-busy />
      ) : longs + shorts === 0 ? (
        <p className="px-4 py-5 text-[13px] text-muted">Nobody has taken a side on {symbol} in the last {day ? "24 hours" : "7 days"}.</p>
      ) : (
        <div key={hours} className="settle">
          <div className={`grid gap-x-8 gap-y-4 px-4 py-4 ${money > 0 ? "@[620px]:grid-cols-2" : ""}`}>
            <Split label="people" long={longs} short={shorts} text={[`${longs} long`, `${shorts} short`]} on={on} />
            {board && money > 0 ? (
              <Split
                label={`tracked money · ${board.money.wallets} ${board.money.wallets === 1 ? "wallet" : "wallets"}`}
                long={board.money.long}
                short={board.money.short}
                text={[compactUsd(board.money.long), compactUsd(board.money.short)]}
                on={on}
              />
            ) : null}
          </div>
          <div className="border-t border-line px-2 pb-2 pt-1">
            <SidesList sides={sides ? { long: cut(sides.long), short: cut(sides.short) } : null} now={now} more={all || !sides ? undefined : { long: Math.max(0, longs - 5), short: Math.max(0, shorts - 5) }} />
            {hidden > 0 && !all ? (
              <button type="button" onClick={() => setAll(true)} className="tap mx-2 mt-1 flex h-8 w-[calc(100%-16px)] items-center justify-center rounded-lg text-[12.5px] text-muted hover:bg-raised hover:text-fg">
                Show everyone
              </button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The market figures beside the chart. On a phone they fold away under one button, so the chart
 * and what the sources said come first; on a wide screen they are always open.
 */
export function Rail({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <aside className="panel order-2 self-start overflow-hidden lg:sticky lg:top-3 lg:order-1">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="tap flex h-11 w-full items-center justify-between px-4 text-[13.5px] font-medium hover:bg-hover/60 lg:hidden">
        Market, returns and supply
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`text-faint transition-transform duration-300 ease-out-soft ${open ? "rotate-180" : ""}`}>
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {/* Folds open and shut like every other row on a phone; on a wide screen it is always open. */}
      <div className="expand lg:!grid-rows-[1fr] lg:!opacity-100" data-open={open}>
        <div>
          <div className="divide-y divide-line border-t border-line lg:border-t-0">{children}</div>
        </div>
      </div>
    </aside>
  );
}
