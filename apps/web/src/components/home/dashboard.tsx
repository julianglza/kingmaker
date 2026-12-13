"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { openSignIn } from "@/components/account/open";
import { SourceLine } from "@/components/attribution";
import ReactGridLayout, { useContainerWidth } from "react-grid-layout";
import { getCompactor } from "react-grid-layout/core";
import type { HomeState, LayoutItem } from "@/lib/types";
import { ConfigCtx, EditCtx, StackedCtx, configStore } from "./frame";
import { Refresh } from "./refresh";
import { MODULES as CORE_MODULES } from "./modules";
import { MARKET_MODULES } from "./modules-market";
import { PERSONAL_MODULES } from "./modules-personal";
import type { ModuleDef } from "./frame";

/** Every module that can be placed: the feed and source modules plus the market ones. */
const MODULES: Record<string, ModuleDef> = { ...CORE_MODULES, ...PERSONAL_MODULES, ...MARKET_MODULES };

const COLS = 12;
/** The default screen is this many rows tall, and the rows are sized so that fills the window exactly. */
const ROWS = 24;
/** The height of a module added below the first screen: one size for all, so they tile. */
const TILE_ROWS = 10;
/** Room kept under the first screen for the data credit, so it shows without scrolling. */
const CREDIT = 30;
const GAP = 10;
const STORE = "kingmaker.home.v3";

/**
 * Feed in the middle. Left: today's brief and your coins. Right: what your sources are getting
 * right, who stands where on each asset, and the wallets' real positions. One screen, no scrolling.
 */
export const DEFAULT_LAYOUT: LayoutItem[] = [
  { i: "brief", x: 0, y: 0, w: 3, h: 14 },
  { i: "watchlist", x: 0, y: 14, w: 3, h: 10 },
  { i: "feed", x: 3, y: 0, w: 6, h: 24 },
  // The leaderboard fits its top three, or the single best call in full; Confluence shows four assets.
  { i: "top", x: 9, y: 0, w: 3, h: 8 },
  { i: "confluence", x: 9, y: 8, w: 3, h: 8 },
  { i: "positions", x: 9, y: 16, w: 3, h: 8 },
];

/** Earlier defaults, by their modules. A layout that is still exactly one of them moves to the current default. */
const OLD_DEFAULTS = [
  ["watchlist", "global", "feargreed", "feed", "top", "positions", "etf"],
  ["brief", "watchlist", "global", "feed", "top", "discussed", "positions"],
];
const isOldDefault = (layout: LayoutItem[] | undefined) => !!layout && OLD_DEFAULTS.some((old) => layout.length === old.length && old.every((k) => layout.some((l) => l.i === k)));

/**
 * Defaults that shipped before this one, slot for slot: Most discussed where Confluence now is, and
 * Confluence in the shorter slot under a taller leaderboard. Only a layout still exactly as it
 * shipped moves to the current default; one its owner rearranged is left as they made it.
 */
const SHIPPED_DEFAULTS: LayoutItem[][] = (
  [
    ["discussed", 9],
    ["confluence", 9],
    ["confluence", 7],
  ] as const
).map(([third, top]) => [
  { i: "brief", x: 0, y: 0, w: 3, h: 14 },
  { i: "watchlist", x: 0, y: 14, w: 3, h: 10 },
  { i: "feed", x: 3, y: 0, w: 6, h: 24 },
  { i: "top", x: 9, y: 0, w: 3, h: top },
  { i: third, x: 9, y: top, w: 3, h: 16 - top },
  { i: "positions", x: 9, y: 16, w: 3, h: 8 },
]);
const isUntouchedDefault = (layout: LayoutItem[] | undefined) =>
  !!layout && SHIPPED_DEFAULTS.some((old) => layout.length === old.length && old.every((d) => layout.some((l) => l.i === d.i && l.x === d.x && l.y === d.y && l.w === d.w && l.h === d.h)));

/** Where each module sits in the "Add module" menu. */
const GROUPS: { title: string; keys: string[] }[] = [
  { title: "Your sources", keys: ["feed", "brief", "top", "confluence", "discussed", "positions", "scorecard", "chart"] },
  { title: "Yours", keys: ["watchlist", "holdings", "alerts"] },
  { title: "Market", keys: ["global", "movers", "trending", "sectors", "news", "etf", "liquidations", "derivatives", "coin", "screener", "stables", "rwa", "treasuries"] },
];

/**
 * Each module, remembered: the grid redraws on every drag, resize and width change, and a module
 * has nothing to redraw for any of them.
 */
const remembered = new Map<string, ComponentType>();
function moduleOf(key: string): ComponentType {
  let found = remembered.get(key);
  if (!found) {
    found = memo(MODULES[key]!.component);
    remembered.set(key, found);
  }
  return found;
}

/** Modules stay exactly where they are put: nothing is pushed or pulled up automatically. */
const FREE = getCompactor(null, true);

const overlaps = (a: LayoutItem, b: LayoutItem) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const overlapArea = (a: LayoutItem, b: LayoutItem) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * Where a dragged module ends up. Dropped on empty space it stays there. Dropped on another
 * module the two trade places, each taking the other's slot, so nothing is ever pushed down.
 */
export function settleDrag(before: LayoutItem[], moved: LayoutItem, mins: (key: string) => { minW: number; minH: number }): LayoutItem[] {
  const origin = before.find((l) => l.i === moved.i);
  const others = before.filter((l) => l.i !== moved.i);
  const hits = others.filter((l) => overlaps(l, moved));
  if (!origin) return hits.length === 0 ? [...others, moved] : before;
  if (hits.length === 0) return [...others, moved];
  const target = hits.reduce((best, l) => (overlapArea(l, moved) > overlapArea(best, moved) ? l : best));
  const { minW, minH } = mins(target.i);
  const own = mins(moved.i);
  // A swap only happens when each module still fits the slot it would move into.
  if (origin.w < minW || origin.h < minH || target.w < own.minW || target.h < own.minH) return before;
  return others.map((l) => (l.i === target.i ? { ...l, x: origin.x, y: origin.y, w: origin.w, h: origin.h } : l)).concat({ i: moved.i, x: target.x, y: target.y, w: target.w, h: target.h });
}

/**
 * Where things end up after a resize. Neighbours on the side the module grew into give up the
 * space, down to their minimum size. If one cannot, the resize is undone.
 */
export function settleResize(before: LayoutItem[], resized: LayoutItem, mins: (key: string) => { minW: number; minH: number }): LayoutItem[] {
  const origin = before.find((l) => l.i === resized.i);
  if (!origin) return before;
  const next: LayoutItem[] = [];
  for (const l of before) {
    if (l.i === resized.i) continue;
    if (!overlaps(l, resized)) {
      next.push(l);
      continue;
    }
    const { minW, minH } = mins(l.i);
    let b = { ...l };
    if (l.x >= origin.x + origin.w) {
      const shift = resized.x + resized.w - l.x;
      b = { ...b, x: l.x + shift, w: l.w - shift };
    } else if (l.x + l.w <= origin.x) {
      b = { ...b, w: resized.x - l.x };
    } else if (l.y >= origin.y + origin.h) {
      const shift = resized.y + resized.h - l.y;
      b = { ...b, y: l.y + shift, h: l.h - shift };
    } else if (l.y + l.h <= origin.y) {
      // Grown upward from the top edge: the module above ends where this one now starts.
      b = { ...b, h: resized.y - l.y };
    } else {
      return before;
    }
    if (b.w < minW || b.h < minH) return before;
    next.push(b);
  }
  next.push(resized);
  // Anything still colliding means the change cannot be made cleanly.
  for (let i = 0; i < next.length; i++) for (let j = i + 1; j < next.length; j++) if (overlaps(next[i]!, next[j]!)) return before;
  return next;
}

/** First open slot for a w×h module, scanning top to bottom then left to right. */
function freeSlot(layout: LayoutItem[], w: number, h: number, maxRows: number): { x: number; y: number } | null {
  for (let y = 0; y + h <= maxRows; y++) {
    for (let x = 0; x + w <= COLS; x++) {
      if (!layout.some((l) => x < l.x + l.w && x + w > l.x && y < l.y + l.h && y + h > l.y)) return { x, y };
    }
  }
  return null;
}

/** Modules that were folded into another. A saved layout keeps the slot under the new key. */
const MERGED: Record<string, string> = { feargreed: "global", funding: "derivatives", pools: "screener" };

const moduleMins = (key: string) => ({ minW: MODULES[key]?.minW ?? 2, minH: MODULES[key]?.minH ?? 4 });

function clean(layout: LayoutItem[] | undefined): LayoutItem[] {
  if (isOldDefault(layout) || isUntouchedDefault(layout)) return DEFAULT_LAYOUT;
  const seen = new Set<string>();
  // A merged module takes over its old slot, unless the module it merged into is already on screen.
  const keys = new Set((layout ?? []).map((l) => l.i));
  const renamed = (layout ?? []).flatMap((l) => {
    const target = MERGED[l.i];
    if (!target) return [l];
    return keys.has(target) ? [] : (keys.add(target), [{ ...l, i: target }]);
  });
  let next = renamed.filter((l) => MODULES[l.i] && !seen.has(l.i) && (seen.add(l.i), true)).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  // A module saved smaller than it can now be shown grows to its minimum, taking the space from
  // the module below when that one can spare it. Otherwise the saved size is left alone.
  for (const key of next.map((l) => l.i)) {
    const item = next.find((l) => l.i === key)!;
    const { minH } = moduleMins(key);
    if (item.h < minH) next = settleResize(next, { ...item, h: minH }, moduleMins);
  }
  return next;
}

/**
 * The home screen: a grid of modules the owner arranges. In edit mode a module is moved by its
 * title bar and resized from its corner; changes are saved to the browser at once and to the
 * database when editing ends.
 */
export function Dashboard({ initial, account }: { initial: HomeState | null; account: string }) {
  // Each person's unsaved edits are kept apart in the browser; the local install keeps its old key.
  const store = account === "local" ? STORE : `${STORE}.${account}`;
  const saves = account !== "guest" && account !== "waitlist";
  const [hint, setHint] = useState(false);
  const { width, containerRef, mounted } = useContainerWidth();
  const [layout, setLayout] = useState<LayoutItem[]>(() => {
    const saved = clean(initial?.layout);
    return saved.length > 0 ? saved : DEFAULT_LAYOUT;
  });
  const [config, setConfigState] = useState<Record<string, Record<string, string>>>(initial?.config ?? {});
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  // The layout as it was before Reset, while it can still be taken back.
  const [undo, setUndo] = useState<{ layout: LayoutItem[]; config: Record<string, Record<string, string>> } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The catalog entry being dragged onto the grid, if any.
  const [dragKey, setDragKey] = useState<string | null>(null);
  const latest = useRef({ layout, config });
  latest.current = { layout, config };
  const [rowHeight, setRowHeight] = useState(30);
  const snapshot = useRef<LayoutItem[]>(layout);
  /** The module being moved or resized right now, and the layout from before it started. */
  const live = useRef<{ id: string; mode: "drag" | "resize"; before: LayoutItem[] } | null>(null);
  /**
   * The grid runs every pointer move through its compactor, and ignores layout changes from outside
   * while a module is held, so the live preview is done here: on each move the other modules take
   * the places they will have on release (making room, or trading places), and glide there. While
   * dragging, the held module's slot is where it will land, which is what the placeholder shows.
   * While resizing, the held module is left exactly as the grid has it.
   */
  const compactor = useMemo(
    () => ({
      ...FREE,
      compact(next: LayoutItem[], cols: number): LayoutItem[] {
        const base = FREE.compact(next as never, cols) as unknown as LayoutItem[];
        const active = live.current;
        const held = active ? base.find((l) => l.i === active.id) : undefined;
        if (!active || !held) return base;
        const moved = { i: held.i, x: Math.max(0, held.x), y: Math.max(0, held.y), w: held.w, h: held.h };
        const settled = active.mode === "drag" ? settleDrag(active.before, moved, moduleMins) : settleResize(active.before, moved, moduleMins);
        return base.map((l) => {
          if (active.mode === "resize" && l.i === active.id) return l;
          const s = settled.find((x) => x.i === l.i);
          return s ? { ...l, x: s.x, y: s.y, w: s.w, h: s.h } : l;
        });
      },
    }),
    [],
  );
  const mins = (key: string) => ({ minW: MODULES[key]?.minW ?? 2, minH: MODULES[key]?.minH ?? 4 });
  /** Apply a layout change made while customizing, and keep the browser copy current. */
  const commit = (next: LayoutItem[]) => {
    // A fresh array each time, so the grid re-reads positions even when a move was undone.
    const fresh = next.map((l) => ({ ...l }));
    latest.current = { ...latest.current, layout: fresh };
    setLayout(fresh);
    setTimeout(() => persist(false), 0);
  };

  // Size the rows so the default 24 fill the window from the grid's top edge to the bottom.
  useEffect(() => {
    const measure = () => {
      const el = containerRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setRowHeight(Math.max(20, Math.floor((window.innerHeight - top - 14 - CREDIT - (ROWS - 1) * GAP) / ROWS)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [containerRef, mounted]);

  /**
   * Keep the arrangement in the browser, and for someone who saves, send it to the server. Once the
   * server has it, the browser's copy is cleared: the server's is what every device reads, and a
   * copy left behind here would later be mistaken for a newer edit and undo changes made elsewhere.
   * A visitor has only the browser's copy.
   */
  const persist = useCallback((remote: boolean) => {
    const state = latest.current;
    try {
      localStorage.setItem(store, JSON.stringify({ ...state, at: Date.now() }));
    } catch {
      // ignore
    }
    if (!remote || !saves) return;
    const sent = JSON.stringify(state);
    void fetch("/api/layout", { method: "POST", headers: { "content-type": "application/json" }, body: sent })
      .then((res) => {
        // Unless it has been edited again since: that edit is on its way in a later request.
        if (res.ok && JSON.stringify(latest.current) === sent) localStorage.removeItem(store);
      })
      .catch(() => {});
  }, [store, saves]);

  /**
   * What the browser holds from before this visit. For a visitor it is their arrangement. For
   * someone who saves it is an edit that never reached the server (the tab closed first): it is
   * shown and sent now. On a first sign-in with nothing saved yet, what the person arranged as a
   * visitor comes with them.
   */
  useEffect(() => {
    try {
      let raw = localStorage.getItem(store);
      const adopting = !raw && saves && account !== "local" && initial === null;
      if (adopting) raw = localStorage.getItem(`${STORE}.guest`);
      if (!raw) return;
      const local = JSON.parse(raw) as HomeState & { at?: number };
      // A copy with no time on it was written before copies were cleared on saving, so the server
      // already has it, or something newer from another device.
      if (saves && !adopting && typeof local.at !== "number") {
        localStorage.removeItem(store);
        return;
      }
      const saved = clean(local.layout);
      const next = { layout: saved.length > 0 ? saved : latest.current.layout, config: local.config ?? latest.current.config };
      setLayout(next.layout);
      setConfigState(next.config);
      if (!saves) return;
      latest.current = next;
      if (adopting) localStorage.removeItem(`${STORE}.guest`);
      setTimeout(() => persist(true), 0);
    } catch {
      // Private browsing or blocked storage: the server copy is used.
    }
    // Runs once per account: the grid is keyed by it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const setConfig = useCallback(
    (key: string, patch: Record<string, string>) => {
      setConfigState((c) => {
        const next = { ...c, [key]: { ...c[key], ...patch } };
        latest.current = { ...latest.current, config: next };
        return next;
      });
      setTimeout(() => persist(true), 0);
    },
    [persist],
  );

  const remove = useCallback((key: string) => {
    setLayout((l) => {
      const next = l.filter((item) => item.i !== key);
      latest.current = { ...latest.current, layout: next };
      return next;
    });
  }, []);

  /**
   * Place a new module in the nearest free space: at its preferred size if that fits on screen,
   * then at smaller sizes down to its minimum, and only below everything else as a last resort.
   */
  function add(key: string) {
    const def = MODULES[key]!;
    const sizes: [number, number][] = [
      [def.w, def.h],
      [def.w, Math.max(def.minH, Math.ceil(def.h * 0.7))],
      [Math.max(def.minW, def.w - 1), def.minH],
      [def.minW, def.minH],
    ];
    let placed: LayoutItem | null = null;
    for (const [w, h] of sizes) {
      const slot = freeSlot(layout, w, h, ROWS);
      if (slot) {
        placed = { i: key, ...slot, w, h };
        break;
      }
    }
    if (!placed) {
      // Below the first screen modules tile: quarter or half width and one height, so a row of them
      // closes with no gaps however many are added and in whatever order.
      const w = def.w >= 6 ? 6 : 3;
      const h = Math.max(def.minH, TILE_ROWS);
      const slot = freeSlot(layout, w, h, 400)!;
      placed = { i: key, ...slot, w, h };
    }
    commit([...layout, placed]);
    setAdding(false);
    requestAnimationFrame(() => document.getElementById(`module-${key}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }

  function done() {
    setEditing(false);
    setAdding(false);
    setTimeout(() => persist(true), 0);
    // Without an account the layout lives in this browser only: say so, once per visit.
    if (!saves) setHint(true);
  }

  function reset() {
    // Kept for a few seconds, so a reset pressed by mistake can be taken back.
    const before = { ...latest.current };
    latest.current = { layout: DEFAULT_LAYOUT, config: {} };
    setLayout(DEFAULT_LAYOUT);
    setConfigState({});
    setUndo(before);
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), 8000);
  }

  function undoReset() {
    if (!undo) return;
    latest.current = undo;
    setLayout(undo.layout);
    setConfigState(undo.config);
    setUndo(null);
    clearTimeout(undoTimer.current);
  }

  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && done();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const stacked = mounted && width < 980;
  // Modules listen for their own settings, and the store is told before the next paint.
  const [settings] = useState(() => configStore(config, setConfig));
  useLayoutEffect(() => settings.replace(config), [settings, config]);
  const edit = useMemo(() => ({ editing, remove }), [editing, remove]);
  const available = Object.entries(MODULES).filter(([key]) => !layout.some((l) => l.i === key));
  const gridLayout = layout.map((l) => ({ ...l, minW: MODULES[l.i]!.minW, minH: MODULES[l.i]!.minH }));
  const button = "tap h-8 rounded-lg px-3 text-[12.5px]";

  return (
    <ConfigCtx.Provider value={settings}>
      <EditCtx.Provider value={edit}>
        <StackedCtx.Provider value={stacked}>
      <div className="mb-3 flex h-8 items-center gap-2">
        <h1 className="text-[15px] font-semibold tracking-[-0.01em]">Home</h1>
        {hint ? (
          <span className="step-in hidden items-center gap-2 text-[12.5px] text-muted md:flex">
            <span className="text-faint">·</span>
            Saved in this browser.
            {account === "guest" ? (
              <button onClick={() => openSignIn("Sign in to keep your layout and watchlist on every device.")} className="font-medium text-fg hover:underline">
                Sign in to keep it everywhere
              </button>
            ) : null}
          </span>
        ) : null}
        <div className="relative ml-auto hidden items-center gap-1.5 md:flex">
          {editing ? (
            <>
              {undo ? (
                <span className="step-in flex items-center gap-1 text-[12.5px] text-muted">
                  Layout reset
                  <button onClick={undoReset} className={`${button} font-medium text-fg hover:bg-raised`}>
                    Undo
                  </button>
                </span>
              ) : (
                <button onClick={reset} title="Back to the default layout" className={`${button} text-muted hover:text-fg`}>
                  Reset
                </button>
              )}
              <button onClick={() => setAdding((a) => !a)} className={`${button} border border-line hover:border-line-strong`} aria-expanded={adding}>
                Add module
              </button>
              <button onClick={done} className={`${button} bg-fg font-medium text-bg hover:opacity-90`}>
                Done
              </button>
              {adding ? (
                <div className={`rise panel floating absolute right-0 top-10 z-50 w-[380px] overflow-hidden shadow-2xl shadow-black/50 transition-opacity duration-200 ${dragKey ? "pointer-events-none opacity-25" : ""}`}>
                  {available.length > 0 ? <p className="label border-b border-line px-4 py-2">Click to add, or drag onto the grid</p> : null}
                  {available.length === 0 ? (
                    <p className="px-4 py-6 text-center text-[12.5px] text-muted">Every module is already on your home screen.</p>
                  ) : (
                    <ul className="scroll-thin max-h-[min(560px,calc(100vh-120px))] overflow-y-auto">
                      {GROUPS.map((g) => ({ ...g, items: available.filter(([key]) => g.keys.includes(key)) }))
                        .concat([{ title: "More", keys: [], items: available.filter(([key]) => !GROUPS.some((g) => g.keys.includes(key))) }])
                        .filter((g) => g.items.length > 0)
                        .flatMap((g) => [
                          <li key={`g-${g.title}`} className="label sticky top-0 z-[1] border-b border-line bg-surface px-4 py-1.5">
                            {g.title}
                          </li>,
                          ...g.items.map(([key, def]) => (
                        <li key={key}>
                          <button
                            onClick={() => add(key)}
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData("text/plain", key);
                              e.dataTransfer.effectAllowed = "copy";
                              // Let the browser take its drag image before the list fades back.
                              setTimeout(() => setDragKey(key), 0);
                            }}
                            onDragEnd={() => setDragKey(null)}
                            className="row flex w-full cursor-grab items-center gap-3 border-b border-line px-4 py-2.5 text-left last:border-b-0 active:cursor-grabbing"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block text-[13px] font-medium">{def.title}</span>
                              <span className="mt-0.5 line-clamp-2 block text-[11.5px] leading-[1.4] text-muted">{def.about}</span>
                            </span>
                            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-raised text-[15px] leading-none text-muted">+</span>
                          </button>
                        </li>
                          )),
                        ])}
                    </ul>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <>
            <Refresh />
            <button onClick={() => setEditing(true)} className={`${button} flex items-center gap-1.5 text-muted hover:bg-raised hover:text-fg`}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                <rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.2" />
                <rect x="9" y="1.5" width="5.5" height="5.5" rx="1.2" />
                <rect x="1.5" y="9" width="5.5" height="5.5" rx="1.2" />
                <rect x="9" y="9" width="5.5" height="5.5" rx="1.2" />
              </svg>
              Customize
            </button>
            </>
          )}
        </div>
      </div>

      <div ref={containerRef} className={editing ? "editing select-none" : ""}>
        {!mounted ? (
          <div className="skeleton h-[70vh] w-full" />
        ) : stacked ? (
          // Phones and narrow windows: one column, in reading order, no dragging.
          <div className="flex flex-col gap-2.5">
            {[...layout]
              .sort((a, b) => a.y - b.y || a.x - b.x)
              .map((l) => {
                const Module = moduleOf(l.i);
                return (
                  // The feed runs at its own length and the page scrolls: a box that scrolls inside a
                  // page that scrolls traps the thumb. The feed itself shows more on request.
                  <div key={l.i} id={`module-${l.i}`} style={l.i === "feed" ? undefined : { height: Math.min(520, Math.max(200, l.h * 44)) }}>
                    <Module />
                  </div>
                );
              })}
          </div>
        ) : (
          <ReactGridLayout
            width={width}
            layout={gridLayout}
            gridConfig={{ cols: COLS, rowHeight, margin: [GAP, GAP], containerPadding: [0, 0] }}
            dragConfig={{ enabled: editing, handle: ".panel-head", cancel: ".no-drag", enableUserSelectHack: false }}
            resizeConfig={{ enabled: editing, handles: ["n", "ne", "nw", "se", "sw", "e", "w", "s"], enableUserSelectHack: false }}
            dropConfig={{ enabled: editing && dragKey !== null, defaultItem: dragKey ? { w: MODULES[dragKey]!.w, h: Math.min(MODULES[dragKey]!.h, 10) } : { w: 3, h: 6 } }}
            onDrop={(_next, item) => {
              const key = dragKey;
              setDragKey(null);
              setAdding(false);
              if (!key || !item || layout.some((l) => l.i === key)) return;
              const dropped = { i: key, x: Math.max(0, item.x), y: Math.max(0, item.y), w: item.w, h: item.h };
              // Dropped on free space it lands there; dropped on a module it takes the nearest free slot.
              if (layout.some((l) => overlaps(l, dropped))) add(key);
              else commit([...layout, dropped]);
            }}
            compactor={compactor}
            onDragStart={(_layout, item) => {
              snapshot.current = latest.current.layout;
              live.current = item ? { id: item.i, mode: "drag", before: snapshot.current } : null;
            }}
            onResizeStart={(_layout, item) => {
              snapshot.current = latest.current.layout;
              live.current = item ? { id: item.i, mode: "resize", before: snapshot.current } : null;
            }}
            onDragStop={(_next, _old, item) => {
              live.current = null;
              if (!item || !MODULES[item.i]) return;
              commit(settleDrag(snapshot.current, { i: item.i, x: Math.max(0, item.x), y: Math.max(0, item.y), w: item.w, h: item.h }, mins));
            }}
            onResizeStop={(_next, _old, item) => {
              live.current = null;
              if (!item || !MODULES[item.i]) return;
              commit(settleResize(snapshot.current, { i: item.i, x: item.x, y: item.y, w: item.w, h: item.h }, mins));
            }}
          >
            {layout.map((l) => {
              const Module = moduleOf(l.i);
              return (
                <div key={l.i} id={`module-${l.i}`}>
                  <Module />
                </div>
              );
            })}
          </ReactGridLayout>
        )}
      </div>
      {/* CoinGecko's credit for the prices in the modules, under them and inside the first screen. */}
      <SourceLine className="mt-2.5 h-5" />
        </StackedCtx.Provider>
      </EditCtx.Provider>
    </ConfigCtx.Provider>
  );
}
