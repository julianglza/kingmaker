"use client";

import Link from "next/link";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ago, compactUsd, market, pct, price, tone } from "@/lib/format";
import { findPair } from "@/lib/pairs";
import type { FeedItem, Position, WatchRow } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { AssetChart } from "../asset-chart";
import { Segmented, Tabs } from "../segmented";
import { Select } from "../select";
import { AssetIcon, Avatar, Empty, Pill, SinceCallChart, Skeleton, Sparkline } from "../ui";
import { FeedGroup, FeedRow, openCall, rowFigure } from "./feed-row";
import { Frame, StackedCtx, useConfig, useNow, type ModuleDef } from "./frame";
import { ConfluenceModule } from "./modules-confluence";
import { useModule, useSeeded } from "./use-module";

/** True one frame after mount, so bars and rings can grow from zero with a CSS transition. */
function useGrown(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return grown;
}

const GROW = "transition-[width,height,flex-grow,opacity] duration-700 ease-out-soft";

/** A number that flashes green or red for a moment when it changes. */
function LivePrice({ value }: { value: number | null }) {
  const prev = useRef(value);
  const [flash, setFlash] = useState("");
  useEffect(() => {
    if (value !== null && prev.current !== null && value !== prev.current) {
      setFlash(value > prev.current ? "flash-up" : "flash-down");
      const t = setTimeout(() => setFlash(""), 900);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return <AnimatedNumber value={value} format={price} className={`num rounded px-1 text-[13.5px] text-fg/90 ${flash}`} />;
}

// ── Feed ──────────────────────────────────────────────────────────────────────

// Two kinds of signal, calls and takes; the rest are where they came from. Hyperliquid positions are calls.
const FEED_FILTERS = [
  { value: "all", label: "For you" },
  { value: "call", label: "Calls" },
  { value: "take", label: "Takes" },
  { value: "x", label: "X" },
  { value: "hyperliquid", label: "Hyperliquid" },
  { value: "show", label: "Shows" },
];

/**
 * How right a row has been since it was posted, in its own direction: the return of a call or
 * trade, and for a take the move of what it is about, flipped for a bearish one. Null when there
 * is nothing to measure (no price, or a neutral take), which sorts last.
 */
function sinceCall(item: FeedItem): number | null {
  return item.direction === "neutral" ? null : rowFigure(item);
}

/** A post with several signals ranks on the pair's result, or else the average of its legs. */
function groupReturn(group: FeedItem[]): number | null {
  const pair = findPair(group);
  if (pair) return pair.returnPct;
  const figures = group.map(sinceCall).filter((n): n is number => n !== null);
  return figures.length > 0 ? figures.reduce((a, b) => a + b, 0) / figures.length : null;
}

/** "Today", "Yesterday", or the weekday and date, for the separators in the feed. */
function dayLabel(iso: string, now: number): string {
  const d = new Date(iso);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const days = Math.floor((start.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/**
 * Which rows arrived after the feed was first shown, so they can be marked as they slide in, and
 * how many of them are above the reader when they have scrolled down.
 */
function useArrivals(ids: string[] | undefined) {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!ids) return;
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const added = ids.filter((id) => !seen.current!.has(id));
    if (added.length === 0) return;
    for (const id of added) seen.current.add(id);
    setFresh((f) => new Set([...f, ...added]));
  }, [ids]);
  return { fresh, clear: () => setFresh(new Set()) };
}

const FEED_PAGE = 20;

function Feed() {
  const [saved, setCfg] = useConfig("feed", { filter: "all", sort: "recent" });
  // The tab once called Live trades is the Hyperliquid source now.
  const cfg = saved.filter === "trade" ? { ...saved, filter: "hyperliquid" } : saved;
  const { data: main, loading, failed } = useModule<FeedItem[]>("feed", {}, 20);
  // Positions already open when tracking began are kept out of "For you" but listed under Hyperliquid.
  const { data: trades } = useModule<FeedItem[]>("feed", { filter: "trades" }, 20);
  const data = useMemo(() => {
    if (!main) return undefined;
    const seen = new Set(main.map((r) => r.id));
    return [...main, ...(trades ?? []).filter((r) => !seen.has(r.id)).map((r) => ({ ...r, hidden: true }))];
  }, [main, trades]) as (FeedItem & { hidden?: boolean })[] | undefined;
  const now = useNow();
  const all = data ?? [];
  const [openId, setOpenId] = useState<string | null>(null);

  // Another module, an alert link (?open=) or the wallet can ask the feed to open a call.
  useEffect(() => {
    const show = (id: string, sourceId?: string) => {
      const item = (data ?? []).find((r) => r.id === id);
      // The feed holds the latest calls. An older one, from the leaderboard say, is not in it:
      // its author's page has it.
      if (!item) {
        if (sourceId && data) window.location.assign(`/source/${sourceId}`);
        return;
      }
      // Positions that were open before tracking began only appear under Hyperliquid.
      setCfg({ filter: item.hidden ? "hyperliquid" : "all", sort: "recent" });
      setOpenId(id);
    };
    const onOpen = (e: Event) => {
      const { id, sourceId } = (e as CustomEvent<{ id: string; sourceId?: string }>).detail;
      show(id, sourceId);
    };
    window.addEventListener("kingmaker:open", onOpen);
    const fromUrl = new URLSearchParams(window.location.search).get("open");
    if (fromUrl && data) {
      show(fromUrl);
      window.history.replaceState(null, "", window.location.pathname);
    }
    return () => window.removeEventListener("kingmaker:open", onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const match = (filter: string, r: FeedItem) =>
    filter === "call" || filter === "take"
      ? r.kind === filter && !(r as FeedItem & { hidden?: boolean }).hidden
      : filter === "hyperliquid"
        ? r.sourceKind === "trader"
        : filter === "show"
        ? r.sourceKind === "show" || r.sourceKind === "person"
        : filter === "x"
          ? r.sourceKind === "x_account"
          : !(r as FeedItem & { hidden?: boolean }).hidden;
  // Filtering and sorting happen here, on data already loaded, so switching is instant.
  const rows = useMemo(() => {
    return all.filter((r) => match(cfg.filter, r));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cfg.filter]);
  // Signals from one post (a pair, a basket, a list of positions) share a row. Shows are left
  // alone: an episode yields many unrelated signals.
  const groups = useMemo(() => {
    const byPost = new Map<string, FeedItem[]>();
    for (const r of rows) {
      const key = r.sourceKind === "x_account" ? r.itemId : r.id;
      const list = byPost.get(key);
      if (list) list.push(r);
      else byPost.set(key, [r]);
    }
    const list = [...byPost.values()];
    if (cfg.sort !== "top") return list;
    // Top: most return since the call first; rows with nothing to measure keep their recent order at the end.
    const scored = list.map((g) => [g, groupReturn(g)] as const);
    return [...scored.filter(([, r]) => r !== null).sort((a, b) => b[1]! - a[1]!), ...scored.filter(([, r]) => r === null)].map(([g]) => g);
  }, [rows, cfg.sort]);
  const seededCounts = useSeeded<Record<string, number>>("feed:counts");
  const tabs = FEED_FILTERS.map((f) => ({ ...f, count: loading ? undefined : (seededCounts?.[f.value] ?? all.filter((r) => match(f.value, r)).length) }));
  const ids = useMemo(() => main?.map((r) => r.id), [main]);
  const { fresh, clear } = useArrivals(ids);
  const top = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const body = top.current?.closest(".module-body");
    if (!body) return;
    const onScroll = () => setScrolled(body.scrollTop > 160);
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [loading]);
  const waiting = groups.filter((g) => g.some((r) => fresh.has(r.id))).length;
  // On a phone the feed is part of the page, so it starts short and grows when asked.
  const stacked = useContext(StackedCtx);
  const [more, setMore] = useState(0);
  // In its own scrolling module the feed is drawn a page at a time, the next one just before it
  // is scrolled to: a list of 150 calls opens as fast as one of 20, and nobody sees the seam.
  const [pages, setPages] = useState(1);
  const openAt = openId ? groups.findIndex((g) => g.some((r) => r.id === openId)) : -1;
  const shownGroups = groups.slice(0, stacked ? 12 + more : Math.max(pages * FEED_PAGE, openAt + 1));
  const rest = groups.length - shownGroups.length;
  const hasMore = rest > 0;
  const next = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mark = next.current;
    const body = mark?.closest(".module-body");
    if (stacked || !mark || !body) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setPages((p) => p + 1), { root: body, rootMargin: "800px 0px" });
    seen.observe(mark);
    return () => seen.disconnect();
  }, [stacked, pages, hasMore, cfg.filter, cfg.sort, loading]);
  // Changing the list starts at its top. The row opened from elsewhere is let go, or it would
  // reopen and scroll itself into view every time the list is rebuilt.
  function view(next: Record<string, string>) {
    setOpenId(null);
    setPages(1);
    setCfg(next);
    top.current?.closest(".module-body")?.scrollTo({ top: 0 });
  }
  return (
    <Frame failed={failed} id="feed" title="Feed">
      <div ref={top} />
      <div className="no-drag sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-surface pl-4 pr-2.5">
        <Tabs options={tabs} value={cfg.filter} onChange={(filter) => view({ filter })} />
        <button
          onClick={() => view({ sort: cfg.sort === "top" ? "recent" : "top" })}
          aria-label={`Sorted by ${cfg.sort === "top" ? "top" : "most recent"}. Switch.`}
          className="tap ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-raised hover:text-fg"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={`transition-transform duration-500 ease-out-soft ${cfg.sort === "top" ? "rotate-180" : ""}`} aria-hidden>
            <path d="M3.5 2v8M1.5 8l2 2 2-2M8.5 10V2M6.5 4l2-2 2 2" />
          </svg>
          {cfg.sort === "top" ? "Top" : "Recent"}
        </button>
      </div>
      {loading ? (
        <Skeleton rows={7} height={96} shape="people" />
      ) : rows.length === 0 ? (
        <Empty title="Nothing here yet">New calls appear as your sources post.</Empty>
      ) : (
        <div key={`${cfg.filter}${cfg.sort}`} className="settle">
          {scrolled && waiting > 0 ? (
            <div className="pointer-events-none sticky top-12 z-20 -mb-8 flex h-8 justify-center">
              <button
                type="button"
                onClick={() => {
                  top.current?.closest(".module-body")?.scrollTo({ top: 0, behavior: "smooth" });
                  clear();
                }}
                className="rise tap pointer-events-auto flex h-7 items-center gap-1.5 rounded-full bg-accent px-3 text-[12.5px] font-medium text-white shadow-lg shadow-black/40"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                  <path d="M5 8.5V1.5M2 4.5l3-3 3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {waiting} new
              </button>
            </div>
          ) : null}
          {shownGroups.map((group, i) => {
            const head = group[0]!;
            const label = cfg.sort === "recent" ? dayLabel(head.calledAt, now) : null;
            const prev = i > 0 && cfg.sort === "recent" ? dayLabel(groups[i - 1]![0]!.calledAt, now) : null;
            const isFresh = group.some((r) => fresh.has(r.id));
            return (
              <div key={group.length > 1 ? `g${head.itemId}` : head.id} className="[&>article:last-child]:border-b">
                {label && label !== prev && i > 0 ? <p className="label border-b border-line bg-bg/30 px-4 py-1.5">{label}</p> : null}
                {group.length > 1 ? <FeedGroup items={group} now={now} index={i < FEED_PAGE ? i : 0} openId={openId} fresh={isFresh} /> : <FeedRow item={head} now={now} index={i < FEED_PAGE ? i : 0} forceOpen={head.id === openId} fresh={isFresh} />}
              </div>
            );
          })}
          {rest > 0 && stacked ? (
            <button type="button" onClick={() => setMore((m) => m + 20)} className="tap flex h-11 w-full items-center justify-center border-t border-line text-[12.5px] text-muted hover:bg-hover hover:text-fg">
              Show more <span className="num ml-1.5 text-faint">{rest}</span>
            </button>
          ) : rest > 0 ? (
            <div ref={next} className="h-px" aria-hidden />
          ) : null}
        </div>
      )}
    </Frame>
  );
}

// ── Leaderboard ──────────────────────────────────────────────────────────────

const LEADER_SIDES = [
  { value: "best", label: "Best" },
  { value: "worst", label: "Worst" },
];
const LEADER_COUNTS = ["1", "3", "5", "10"].map((n) => ({ value: n, label: n }));
const LEADER_PERIODS = [
  { value: "1", label: "24H" },
  { value: "7", label: "7D" },
  { value: "30", label: "30D" },
  { value: "3650", label: "All" },
];

function LeaderHero({ item, now }: { item: FeedItem; now: number }) {
  return (
    <button onClick={() => openCall(item.id, item.whoId)} className="row block w-full px-4 pb-4 pt-3.5 text-left">
      <div className="flex items-center gap-2.5">
        <Avatar src={item.from.avatar} name={item.from.name} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-bold leading-5">{item.from.name}</p>
          <p className="truncate text-[12.5px] leading-5 text-faint">
            {item.context} · {ago(item.calledAt, now)}
          </p>
        </div>
        {item.symbol ? (
          <span className="inline-flex h-5 shrink-0 items-center gap-1.5 text-[14px] font-semibold">
            <AssetIcon src={item.assetImage} symbol={item.symbol} size={16} />
            {item.symbol}
            {item.against ? <span className="font-medium text-muted">/ {item.against.symbol}</span> : null}
          </span>
        ) : null}
        {item.against ? <Pill tone="accent">Pair</Pill> : item.direction === "long" ? <Pill tone="up">Long</Pill> : item.direction === "short" ? <Pill tone="down">Short</Pill> : null}
      </div>
      <p className="mt-3 line-clamp-2 text-[14px] leading-5 text-fg/90">{item.headline ?? item.thesis}</p>
      <div className="mt-3.5 flex items-end justify-between gap-4">
        <div className="shrink-0">
          <p className="label">{item.outcome === "hit" || item.outcome === "miss" ? "Result" : "Since call"}</p>
          <AnimatedNumber value={item.returnPct} format={(n) => pct(n)} className={`num mt-1 block text-[26px] font-medium leading-none tracking-[-0.03em] ${tone(item.returnPct)}`} />
          <p className="num mt-1.5 text-[12.5px] text-faint">
            {item.against ? `${item.symbol} against ${item.against.symbol}` : `${price(item.entry)}${item.now ? ` → ${price(item.now)}` : ""}`}
          </p>
        </div>
        {item.track.length > 1 && item.entry !== null ? (
          <div className="h-[52px] min-w-0 max-w-[60%] flex-1">
            <SinceCallChart data={item.track} entry={item.entry} direction={item.direction as "long" | "short"} width={220} height={52} fluid />
          </div>
        ) : null}
      </div>
    </button>
  );
}

/** The best or the worst calls of a period, ranked by how they have done since they were made. */
function Leaderboard() {
  const [cfg, setCfg] = useConfig("top", { side: "best", n: "3", days: "7", leverage: "on" });
  const { data, loading, failed } = useModule<FeedItem[]>("leaders", { side: cfg.side, n: cfg.n, days: cfg.days, leverage: cfg.leverage }, 300);
  const lev = cfg.leverage !== "off";
  const now = useNow();
  const rows = data ?? [];
  const period = LEADER_PERIODS.find((p) => p.value === cfg.days) ?? LEADER_PERIODS[1]!;
  const nextPeriod = LEADER_PERIODS[(LEADER_PERIODS.indexOf(period) + 1) % LEADER_PERIODS.length]!;
  return (
    <Frame failed={failed}
      id="top"
      title="Leaderboard"
      controls={
        <>
          {/* Ranked on the return on margin (a 10x call moves ten times its price), or on price alone. */}
          <button
            onClick={() => setCfg({ leverage: lev ? "off" : "on" })}
            aria-pressed={lev}
            title={lev ? "Returns include leverage. Click to rank on price alone." : "Returns are on price alone. Click to include leverage."}
            className={`tap flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] hover:bg-raised ${lev ? "text-fg" : "text-muted"}`}
          >
            <span className={`relative h-3 w-5 rounded-full transition-colors duration-300 ${lev ? "bg-accent" : "bg-line-strong"}`}>
              <span className={`absolute top-0.5 h-2 w-2 rounded-full bg-white transition-[left] duration-300 ease-out-soft ${lev ? "left-[10px]" : "left-0.5"}`} />
            </span>
            Leverage
          </button>
          <button onClick={() => setCfg({ days: nextPeriod.value })} aria-label={`Period: ${period.label}. Switch to ${nextPeriod.label}.`} className="tap num flex h-6 items-center rounded-md px-1.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
            {period.label}
          </button>
        </>
      }
    >
      <div className="no-drag sticky top-0 z-10 flex h-[45px] items-center justify-between gap-2 border-b border-line bg-surface px-4">
        <Segmented size="sm" options={LEADER_SIDES} value={cfg.side} onChange={(side) => setCfg({ side })} />
        <Segmented size="sm" options={LEADER_COUNTS} value={cfg.n} onChange={(n) => setCfg({ n })} />
      </div>
      {loading ? (
        <Skeleton rows={cfg.n === "1" ? 2 : Math.min(5, Number(cfg.n))} height={cfg.n === "1" ? 72 : 66} shape="people" />
      ) : rows.length === 0 ? (
        <Empty title="No scored calls in this period">Try a longer period.</Empty>
      ) : cfg.n === "1" ? (
        <div key={`${cfg.side}${cfg.days}${cfg.leverage}`} className="settle">
          <LeaderHero item={rows[0]!} now={now} />
        </div>
      ) : (
        // Up to five rows share the module's height, so a short list never leaves a dead band under it.
        <ol key={`${cfg.side}${cfg.n}${cfg.days}${cfg.leverage}`} className={`settle ${rows.length <= 5 ? "flex h-[calc(100%-45px)] flex-col" : ""}`}>
          {rows.map((item, i) => (
            <li key={item.id} className="stagger min-h-[54px] flex-1 border-b border-line last:border-b-0" style={{ "--i": i, maxHeight: 92 } as React.CSSProperties}>
              <button onClick={() => openCall(item.id, item.whoId)} className="row flex h-full w-full items-center gap-2.5 px-4 py-2 text-left">
                <span className={`num w-4 shrink-0 text-center text-[12.5px] ${i === 0 ? "font-semibold text-fg" : "text-faint"}`}>{i + 1}</span>
                <Avatar src={item.from.avatar} name={item.from.name} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 leading-5">
                    <span className="truncate text-[14px] font-bold">{item.from.name}</span>
                    {item.symbol ? (
                      <span className={`inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold ${item.direction === "short" ? "text-down" : "text-up"}`}>
                        <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden className={item.direction === "short" ? "rotate-180" : ""}>
                          <path d="M5 1.5l3.5 4.5h-2.3V8.5H3.8V6H1.5L5 1.5z" fill="currentColor" />
                        </svg>
                        {item.symbol}
                        {item.against ? <span className="font-medium text-muted">/ {item.against.symbol}</span> : null}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block truncate text-[12.5px] leading-5 text-muted">
                    {/* On a show, who said it comes first: the bold name above is the show. */}
                    {item.speaker ? <span className="text-fg/80">{item.context} · </span> : null}
                    {item.headline ?? item.thesis}
                  </span>
                </span>
                {item.track.length > 1 && item.entry !== null ? (
                  <span className="hidden shrink-0 @[380px]:block">
                    <SinceCallChart data={item.track} entry={item.entry} direction={item.direction as "long" | "short"} width={52} height={22} />
                  </span>
                ) : null}
                <span className={`num w-[60px] shrink-0 text-right text-[14px] font-medium ${tone(item.returnPct)}`}>{pct(item.returnPct)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Frame>
  );
}

// ── Watchlist ────────────────────────────────────────────────────────────────

interface CoinHit {
  id: string;
  symbol: string;
  name: string;
  thumb: string | null;
  rank: number | null;
}

function Watchlist() {
  const [cfg, setCfg] = useConfig("watchlist", { ids: "" });
  const custom = cfg.ids ? cfg.ids.split(",") : [];
  const { data, loading, failed } = useModule<WatchRow[]>("watchlist", cfg.ids ? { ids: cfg.ids } : {}, 15);
  const [editing, setEditing] = useState(false);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const { data: hits } = useModule<CoinHit[]>("search", { q: query }, 3600);
  const rows = data ?? [];

  // Search a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setQuery(term.trim()), 280);
    return () => clearTimeout(t);
  }, [term]);

  // The first edit turns the automatic list into the owner's own.
  const current = () => (custom.length > 0 ? custom : rows.map((r) => r.id));
  const remove = (id: string) => setCfg({ ids: current().filter((x) => x !== id).join(",") });
  const move = (id: string, by: number) => {
    const list = current();
    const from = list.indexOf(id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= list.length) return;
    list.splice(to, 0, list.splice(from, 1)[0]!);
    setCfg({ ids: list.join(",") });
  };
  async function add(hit: CoinHit) {
    setBusy(hit.id);
    try {
      const res = await fetch("/api/watchlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ coin: hit.id, q: query }) });
      const body = (await res.json()) as { id?: string };
      if (body.id && !current().includes(body.id)) setCfg({ ids: [...current(), body.id].join(",") });
      setTerm("");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Frame failed={failed}
      id="watchlist"
      title="Watchlist"
      controls={
        <button onClick={() => setEditing((e) => !e)} aria-pressed={editing} className={`tap h-6 rounded-md px-2 text-[12.5px] ${editing ? "bg-fg font-medium text-bg" : "text-muted hover:bg-raised hover:text-fg"}`}>
          {editing ? "Done" : "Edit"}
        </button>
      }
    >
      <div className="expand" data-open={editing}>
        <div>
          <div className="no-drag border-b border-line px-4 py-2.5">
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Add a coin"
              aria-label="Search for a coin to add"
              spellCheck={false}
              className="h-8 w-full rounded-lg border border-line bg-bg px-2.5 text-[13.5px] outline-none transition-colors duration-200 placeholder:text-faint focus:border-line-strong"
            />
            {query.length >= 2 && (hits ?? []).length > 0 ? (
              <ul className="settle mt-1.5">
                {hits!.map((h) => (
                  <li key={h.id}>
                    <button onClick={() => void add(h)} disabled={busy !== null} className="row flex h-9 w-full items-center gap-2.5 rounded-md px-1.5 text-left disabled:opacity-50">
                      <AssetIcon src={h.thumb} symbol={h.symbol} size={18} />
                      <span className="text-[14px] font-semibold">{h.symbol}</span>
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-faint">{h.name}</span>
                      <span className="text-[14px] leading-none text-muted">{busy === h.id ? "…" : "+"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </div>
      {loading ? (
        <Skeleton rows={8} height={44} shape="list" />
      ) : rows.length === 0 ? (
        <Empty title="Empty watchlist">Choose Edit to add coins.</Empty>
      ) : (
        <ul>
          {rows.map((a, i) => (
            <li key={a.id} className="stagger group relative" style={{ "--i": i } as React.CSSProperties}>
              <Link href={`/asset/${a.id}`} className="row flex h-11 items-center gap-2.5 border-b border-line px-4">
                <AssetIcon src={a.image} symbol={a.symbol} size={18} />
                <span className="w-16 truncate text-[14px] font-semibold" title={a.symbol}>
                  {a.symbol}
                </span>
                {/* Fixed columns: the sparklines line up under each other whatever the price's width. */}
                <span className={`hidden flex-1 justify-center transition-opacity duration-300 @[300px]:flex ${editing ? "opacity-0" : ""}`}>{a.spark.length > 1 ? <Sparkline data={a.spark} width={64} height={20} /> : null}</span>
                <span className={`ml-auto flex items-center transition-transform duration-300 ease-out-soft ${editing ? "-translate-x-[68px]" : ""}`}>
                  <span className="flex w-[78px] justify-end">
                    <LivePrice value={a.price} />
                  </span>
                  <span className={`num w-[60px] text-right text-[14px] font-medium ${tone(a.change24h)}`}>{pct(a.change24h)}</span>
                </span>
              </Link>
              <span className={`no-drag absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 transition-opacity duration-300 ${editing ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                <button onClick={() => move(a.id, -1)} aria-label={`Move ${a.symbol} up`} className="tap grid h-6 w-5 place-items-center rounded text-muted hover:bg-raised hover:text-fg">
                  <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden><path d="M2 6.5L5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button onClick={() => move(a.id, 1)} aria-label={`Move ${a.symbol} down`} className="tap grid h-6 w-5 place-items-center rounded text-muted hover:bg-raised hover:text-fg">
                  <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden><path d="M2 3.5L5 6.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button onClick={() => remove(a.id)} aria-label={`Remove ${a.symbol}`} className="tap grid h-6 w-6 place-items-center rounded text-muted hover:bg-down-soft hover:text-down">
                  <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

// ── Most discussed ───────────────────────────────────────────────────────────

function Discussed() {
  const { data, loading, failed } = useModule<WatchRow[]>("watchlist", {}, 15);
  const grown = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const rows = (data ?? []).filter((a) => a.longs + a.shorts > 0).sort((a, b) => b.longs + b.shorts - (a.longs + a.shorts)).slice(0, 10);
  const max = Math.max(1, ...rows.map((a) => Math.max(a.longs, a.shorts)));
  const longs = rows.reduce((n, a) => n + a.longs, 0);
  const shorts = rows.reduce((n, a) => n + a.shorts, 0);
  const lean = longs + shorts > 0 ? Math.round((longs / (longs + shorts)) * 100) : 50;
  return (
    <Frame failed={failed} id="discussed" title="Most discussed" href="/markets">
      {loading ? (
        <Skeleton rows={7} height={28} shape="list" />
      ) : rows.length === 0 ? (
        <Empty title="No calls yet" />
      ) : (
        <div className="flex h-full flex-col px-4 pb-3 pt-1">
          <div className="flex items-baseline justify-between">
            <p className="flex items-baseline gap-1.5">
              <AnimatedNumber value={lean} format={(n) => `${Math.round(n)}%`} className={`num text-[22px] leading-none ${lean >= 50 ? "text-up" : "text-down"}`} />
              <span className="text-[12.5px] text-muted">{lean >= 50 ? "long" : "short"}</span>
            </p>
            <p className="num text-[12.5px] text-faint">
              <span className="text-up">{longs}</span> long · <span className="text-down">{shorts}</span> short
            </p>
          </div>
          <div className="mt-2 flex h-1 gap-px overflow-hidden rounded-full">
            <span className={`bg-up ${GROW}`} style={{ flexGrow: grown ? longs : 0.001 }} />
            <span className={`bg-down ${GROW}`} style={{ flexGrow: grown ? shorts : 0.001 }} />
          </div>
          {/* Longs grow left of each asset, shorts grow right: the lean is the shape. */}
          <ul className="mt-3 flex min-h-0 flex-1 flex-col justify-between gap-1" onMouseLeave={() => setHover(null)}>
            {rows.map((a, i) => (
              <li key={a.id} className="stagger" style={{ "--i": i, opacity: hover && hover !== a.id ? 0.4 : 1, transition: "opacity 0.16s var(--ease)" } as React.CSSProperties} onMouseEnter={() => setHover(a.id)}>
                <Link href={`/asset/${a.id}`} className="flex h-6 items-center gap-2">
                  <span className="flex flex-1 items-center justify-end gap-1.5">
                    <span className="num text-[11px] text-up">{a.longs || ""}</span>
                    <span className={`h-2 rounded-l-full bg-up ${GROW}`} style={{ width: grown ? `${(a.longs / max) * 100}%` : 0 }} />
                  </span>
                  <span className="flex w-[72px] shrink-0 items-center justify-center gap-1.5 text-[12.5px] font-semibold">
                    <AssetIcon src={a.image} symbol={a.symbol} size={16} />
                    <span className="truncate">{a.symbol}</span>
                  </span>
                  <span className="flex flex-1 items-center gap-1.5">
                    <span className={`h-2 rounded-r-full bg-down ${GROW}`} style={{ width: grown ? `${(a.shorts / max) * 100}%` : 0 }} />
                    <span className="num text-[11px] text-down">{a.shorts || ""}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Frame>
  );
}

// ── Market overview ──────────────────────────────────────────────────────────

interface GlobalData {
  marketCap: number | null;
  marketCapChange24h: number | null;
  volume: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  chart: number[];
}

function Area({ data, height = 44 }: { data: number[]; height?: number }) {
  if (data.length < 2) return null;
  const min = Math.min(...data);
  const span = Math.max(...data) - min || 1;
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * 100).toFixed(2)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`);
  const up = data[data.length - 1]! >= data[0]!;
  const color = up ? "var(--up)" : "var(--down)";
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="h-full w-full" aria-hidden>
      <defs>
        <linearGradient id={`area-${up}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity={0.2} />
          <stop offset="1" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${pts.join(" ")} 100,${height}`} fill={`url(#area-${up})`} />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Fear & greed on one line: today's reading, its word, and the last 30 days as small bars. */
function FearGreedLine() {
  const { data } = useModule<{ value: number; label: string; history: number[] } | null>("feargreed", {}, 1800);
  const grown = useGrown();
  if (!data) return null;
  const history = data.history.slice(-30);
  const max = Math.max(1, ...history);
  const past = (days: number) => history[history.length - 1 - days];
  const week = past(7);
  return (
    <div className="mt-3 flex items-center gap-3 border-t border-line pt-3" title={`Fear & greed: ${data.value} (${data.label})${week !== undefined ? `, ${Math.round(week)} a week ago` : ""}`}>
      <div className="min-w-0 shrink-0">
        <p className="label">Fear & greed</p>
        <p className="mt-1 flex items-baseline gap-2">
          <AnimatedNumber value={data.value} format={(n) => String(Math.round(n))} className="num text-[22px] leading-none tracking-[-0.02em]" />
          <span className="truncate text-[12.5px] font-medium capitalize" style={{ color: fgColor(data.value) }}>
            {data.label}
          </span>
        </p>
      </div>
      {/* Thirty days, one bar each, coloured by the band that day fell in; today is the last, at full strength. */}
      <div className="flex h-8 min-w-0 flex-1 items-end gap-[2px]">
        {history.map((v, i) => (
          <span key={i} className={`flex-1 rounded-[1.5px] ${GROW}`} style={{ height: grown ? `${Math.max(10, (v / max) * 100)}%` : "10%", background: fgColor(v), opacity: i === history.length - 1 ? 1 : 0.5, transitionDelay: `${i * 12}ms` }} />
        ))}
      </div>
    </div>
  );
}

function Market() {
  const { data, loading, failed } = useModule<GlobalData>("global", {}, 300);
  const grown = useGrown();
  const other = data?.btcDominance != null && data.ethDominance != null ? Math.max(0, 100 - data.btcDominance - data.ethDominance) : null;
  return (
    <Frame failed={failed} id="global" title="Market" controls={<span className="num text-[12.5px] text-faint">30d</span>}>
      {loading || !data ? (
        <Skeleton rows={1} height={120} shape="chart" />
      ) : (
        <div className="flex h-full flex-col px-4 pb-3">
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="label">Total market cap</p>
              <p className="mt-1 flex items-baseline gap-2">
                <AnimatedNumber value={data.marketCap} format={compactUsd} className="num text-[22px] leading-none tracking-[-0.02em]" />
                <span className={`num text-[12.5px] ${tone(data.marketCapChange24h)}`}>{pct(data.marketCapChange24h)}</span>
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="label">24h volume</p>
              <p className="num mt-1 text-[13.5px] leading-none text-fg/90">{compactUsd(data.volume)}</p>
            </div>
          </div>
          <div className="-mx-4 mt-2 min-h-[32px] flex-1">
            <Area data={data.chart} />
          </div>
          {other !== null ? (
            <div className="mt-2.5">
              <div className="flex h-1.5 gap-[2px] overflow-hidden rounded-full">
                <span className={`rounded-l-full bg-warn ${GROW}`} style={{ flexGrow: grown ? data.btcDominance! : 0.001 }} />
                <span className={`bg-accent ${GROW}`} style={{ flexGrow: grown ? data.ethDominance! : 0.001 }} />
                <span className={`rounded-r-full bg-line-strong ${GROW}`} style={{ flexGrow: grown ? other : 0.001 }} />
              </div>
              <div className="num mt-2 flex items-center gap-3.5 text-[12.5px] text-muted">
                {(
                  [
                    ["BTC", data.btcDominance!, "bg-warn"],
                    ["ETH", data.ethDominance!, "bg-accent"],
                    ["Other", other, "bg-line-strong"],
                  ] as const
                ).map(([label, value, dot]) => (
                  <span key={label} className={`items-center gap-1.5 ${label === "Other" ? "hidden @[300px]:flex" : "flex"}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
                    {label} <span className="text-fg/90">{value.toFixed(1)}%</span>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <FearGreedLine />
        </div>
      )}
    </Frame>
  );
}

// ── Fear & greed ─────────────────────────────────────────────────────────────

const FG_BANDS = [
  { to: 30, color: "var(--down)" },
  { to: 45, color: "color-mix(in srgb, var(--down) 45%, var(--warn))" },
  { to: 55, color: "var(--muted)" },
  { to: 70, color: "color-mix(in srgb, var(--up) 55%, var(--warn))" },
  { to: 100, color: "var(--up)" },
];

function fgColor(value: number): string {
  return FG_BANDS.find((b) => value <= b.to)!.color;
}


// ── ETF flows ────────────────────────────────────────────────────────────────

function EtfFlows() {
  const [cfg, setCfg] = useConfig("etf", { asset: "BTC" });
  const { data, loading, failed } = useModule<{ asset: string; days: { date: string; flow: number }[]; week: number }>("etf", { asset: cfg.asset }, 3600);
  const [hover, setHover] = useState<number | null>(null);
  const grown = useGrown();
  const days = data?.days ?? [];
  // How many trading days in a row money has moved the same way.
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && Math.sign(days[i]!.flow) === Math.sign(days[days.length - 1]!.flow); i--) streak++;
  const max = Math.max(1, ...days.map((d) => Math.abs(d.flow)));
  const shown = hover !== null ? days[hover] : undefined;
  return (
    <Frame failed={failed} id="etf" title="ETF flows" controls={<Segmented size="sm" options={["BTC", "ETH", "SOL"].map((v) => ({ value: v, label: v }))} value={cfg.asset} onChange={(asset) => setCfg({ asset })} />}>
      {loading ? (
        <Skeleton rows={1} height={90} shape="chart" />
      ) : days.length === 0 ? (
        <Empty title="No flow data" />
      ) : (
        <div className="flex h-full flex-col px-4 pb-3 pt-3">
          <div className="flex items-baseline justify-between">
            <p className="label">{shown ? new Date(`${shown.date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : streak > 1 ? `${streak} days of ${days[days.length - 1]!.flow > 0 ? "inflows" : "outflows"} · 5d net` : "Last 5 trading days"}</p>
            <p className={`num text-[22px] leading-none tracking-[-0.02em] ${tone(shown ? shown.flow : data!.week)}`}>
              {(shown ? shown.flow : data!.week) > 0 ? "+" : "−"}
              {compactUsd(Math.abs(shown ? shown.flow : data!.week))}
            </p>
          </div>
          <div className="mt-2 flex min-h-[48px] flex-1 items-center gap-[3px]" onMouseLeave={() => setHover(null)}>
            {days.map((d, i) => (
              <div key={d.date} className="flex h-full flex-1 cursor-default flex-col" onMouseEnter={() => setHover(i)}>
                <div className="flex flex-1 items-end">{d.flow > 0 ? <div className="w-full rounded-t-[2px] bg-up transition-[height,opacity] duration-500 ease-out-soft" style={{ height: grown ? `${(d.flow / max) * 100}%` : 0, opacity: hover === null || hover === i ? 1 : 0.35, transitionDelay: `${i * 10}ms` }} /> : null}</div>
                <div className="flex flex-1 items-start">{d.flow < 0 ? <div className="w-full rounded-b-[2px] bg-down transition-[height,opacity] duration-500 ease-out-soft" style={{ height: grown ? `${(-d.flow / max) * 100}%` : 0, opacity: hover === null || hover === i ? 1 : 0.35, transitionDelay: `${i * 10}ms` }} /> : null}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Frame>
  );
}

// ── Trader positions ─────────────────────────────────────────────────────────

function Positions() {
  const { data, loading, failed } = useModule<Position[]>("positions", {}, 15);
  const grown = useGrown();
  const rows = data ?? [];
  const long = rows.filter((p) => p.direction === "long").reduce((n, p) => n + (p.sizeUsd ?? 0), 0);
  const short = rows.filter((p) => p.direction === "short").reduce((n, p) => n + (p.sizeUsd ?? 0), 0);
  const max = Math.max(1, ...rows.map((p) => p.sizeUsd ?? 0));
  return (
    <Frame failed={failed} id="positions" title="Trader positions">
      {loading ? (
        <Skeleton rows={5} height={66} shape="people" />
      ) : rows.length === 0 ? (
        <Empty title="No open positions" />
      ) : (
        <>
          <div className="border-b border-line px-4 pb-3 pt-1">
            <div className="flex items-baseline justify-between text-[12.5px]">
              <span className="text-up">
                <AnimatedNumber value={long} format={compactUsd} className="num text-[22px] leading-none tracking-[-0.02em]" /> long
              </span>
              <span className="text-down">
                short <AnimatedNumber value={short} format={compactUsd} className="num text-[22px] leading-none tracking-[-0.02em]" />
              </span>
            </div>
            <div className="mt-2 flex h-1.5 gap-px overflow-hidden rounded-full">
              <span className={`bg-up ${GROW}`} style={{ flexGrow: grown ? long : 0.001 }} />
              <span className={`bg-down ${GROW}`} style={{ flexGrow: grown ? short : 0.001 }} />
            </div>
          </div>
          <ul>
            {rows.map((p, i) => (
              <li key={p.id} className="stagger" style={{ "--i": i } as React.CSSProperties}>
                <button onClick={() => openCall(p.id, p.sourceId)} className="row relative flex w-full items-center gap-2.5 border-b border-line px-4 py-3 text-left">
                  {/* The tint behind each row is the position's size relative to the largest. */}
                  {/* It starts after the picture, so its edge never cuts across a face. */}
                  <span
                    className={`absolute inset-y-0 left-[54px] rounded-l-md ${p.direction === "long" ? "bg-up-soft" : "bg-down-soft"} ${GROW}`}
                    style={{ width: grown ? `calc((100% - 54px) * ${(p.sizeUsd ?? 0) / max})` : 0, opacity: 0.55 }}
                  />
                  <span className="relative shrink-0">
                    <Avatar src={p.avatar} name={p.trader} size={28} />
                  </span>
                  <span className="relative min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-bold leading-5">{p.trader}</span>
                    <span className="num mt-0.5 block text-[12.5px] leading-5 text-faint">{price(p.entry)}</span>
                  </span>
                  <span className={`relative text-[14px] font-semibold ${p.direction === "long" ? "text-up" : "text-down"}`}>
                    <span title={p.market}>{market(p.market).ticker}</span>
                    <span className="num ml-1 hidden text-[12.5px] font-medium opacity-80 @[300px]:inline">{p.leverage ? `${p.leverage}x` : ""}</span>
                  </span>
                  <span className="relative w-[64px] text-right">
                    <span className="num block text-[14px] font-medium leading-5">{compactUsd(p.sizeUsd)}</span>
                    <span className={`num mt-0.5 block text-[12.5px] leading-5 ${tone(p.returnPct)}`}>{pct(p.returnPct)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Frame>
  );
}

// ── News ─────────────────────────────────────────────────────────────────────

function News() {
  const [cfg, setCfg] = useConfig("news", { tab: "news" });
  const { data, loading, failed } = useModule<{ title: string; url?: string; source?: string; description?: string; postedAt: string; image?: string | null }[]>(cfg.tab === "insights" ? "insights" : "news", {}, 180);
  const now = useNow();
  return (
    <Frame failed={failed} id="news" title="News" controls={<Segmented size="sm" options={[{ value: "news", label: "Headlines" }, { value: "insights", label: "Why it moved" }]} value={cfg.tab} onChange={(tab) => setCfg({ tab })} />}>
      {loading ? (
        <Skeleton rows={6} shape="text" />
      ) : (
        <ul key={cfg.tab}>
          {(data ?? []).map((n, i) => {
            const body = (
              <span className="flex gap-3">
                <span className="min-w-0 flex-1">
                <p className="text-[14px] font-medium leading-5">{n.title}</p>
                {n.description ? <p className="mt-1 line-clamp-2 text-[12.5px] leading-5 text-muted">{n.description}</p> : null}
                <p className="mt-1 text-[12.5px] leading-5 text-faint">
                  {n.source ? `${n.source} · ` : ""}
                  {ago(n.postedAt, now)}
                </p>
                </span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {n.image ? <img src={n.image} alt="" loading="lazy" className="hidden h-12 w-[72px] shrink-0 rounded-md bg-raised object-cover @[360px]:block" /> : null}
              </span>
            );
            return (
              <li key={`${n.title}${i}`} className="stagger border-b border-line" style={{ "--i": i } as React.CSSProperties}>
                {n.url ? (
                  <a href={n.url} target="_blank" rel="noreferrer" className="row block px-4 py-3">
                    {body}
                  </a>
                ) : (
                  <div className="px-4 py-3">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Frame>
  );
}

// ── Simple ranked lists ──────────────────────────────────────────────────────

interface Coin {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  thumb?: string;
  price: number | null;
  change24h: number | null;
}

function CoinList({ coins }: { coins: Coin[] }) {
  const grown = useGrown();
  const max = Math.max(1, ...coins.map((c) => Math.abs(c.change24h ?? 0)));
  return (
    <ul>
      {coins.map((c, i) => (
        <li key={c.id} className="stagger row relative flex h-11 items-center gap-2.5 border-b border-line px-4" style={{ "--i": i } as React.CSSProperties}>
          {/* A faint bar from the right edge: how hard this coin moved against the others. */}
          <span className={`absolute inset-y-0 right-0 ${(c.change24h ?? 0) >= 0 ? "bg-up-soft" : "bg-down-soft"} ${GROW}`} style={{ width: grown ? `${(Math.abs(c.change24h ?? 0) / max) * 45}%` : 0 }} />
          <span className="num w-4 text-[12.5px] text-faint">{i + 1}</span>
          <AssetIcon src={c.image ?? c.thumb} symbol={c.symbol} size={18} />
          <span className="shrink-0 text-[14px] font-semibold">{c.symbol}</span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-faint" title={c.name}>
            <span className="hidden @[340px]:inline">{c.name}</span>
          </span>
          <span className="num relative hidden text-[13.5px] text-fg/90 @[300px]:inline">{price(c.price)}</span>
          <span className={`num relative w-16 text-right text-[14px] font-medium ${tone(c.change24h)}`}>{pct(c.change24h)}</span>
        </li>
      ))}
    </ul>
  );
}

function Trending() {
  const { data, loading, failed } = useModule<Coin[]>("trending", {}, 600);
  return <Frame failed={failed} id="trending" title="Trending">{loading ? <Skeleton rows={7} height={40} shape="list" /> : <CoinList coins={(data ?? []).slice(0, 12)} />}</Frame>;
}

function Movers() {
  const [cfg, setCfg] = useConfig("movers", { side: "gainers" });
  const { data, loading, failed } = useModule<{ gainers: Coin[]; losers: Coin[] }>("movers", {}, 300);
  const coins = ((cfg.side === "losers" ? data?.losers : data?.gainers) ?? []).slice(0, 12);
  const max = Math.max(1, ...coins.map((c) => Math.abs(c.change24h ?? 0)));
  const hue = cfg.side === "losers" ? "var(--down)" : "var(--up)";
  return (
    <Frame failed={failed} id="movers" title="Movers" controls={<Segmented size="sm" options={[{ value: "gainers", label: "Gainers" }, { value: "losers", label: "Losers" }]} value={cfg.side} onChange={(side) => setCfg({ side })} />}>
      {loading ? (
        <Skeleton rows={6} height={52} shape="tiles" />
      ) : (
        // Tiles, tinted by how far each coin moved relative to the biggest mover.
        <div key={cfg.side} className="grid h-full auto-rows-fr grid-cols-2 gap-1.5 px-4 py-3 @[360px]:grid-cols-3 @[560px]:grid-cols-4">
          {coins.map((c, i) => (
            <div key={c.id} className="stagger flex min-h-[52px] flex-col justify-between rounded-lg px-2.5 py-2" style={{ "--i": i, background: `color-mix(in srgb, ${hue} ${Math.round(6 + (Math.log1p(Math.abs(c.change24h ?? 0)) / Math.log1p(max)) * 20)}%, transparent)` } as React.CSSProperties}>
              <span className="flex items-center gap-1.5">
                <AssetIcon src={c.image ?? c.thumb} symbol={c.symbol} size={16} />
                <span className="truncate text-[14px] font-semibold">{c.symbol}</span>
              </span>
              <span className={`num text-[14px] font-medium ${tone(c.change24h)}`}>{pct(c.change24h)}</span>
            </div>
          ))}
        </div>
      )}
    </Frame>
  );
}

function Sectors() {
  const { data, loading, failed } = useModule<{ id: string; name: string; marketCap: number | null; change24h: number | null }[]>("sectors", {}, 1800);
  const rows = [...(data ?? [])].sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0));
  const picked = [...rows.slice(0, 7), ...rows.slice(-7)];
  const max = Math.max(1, ...picked.map((r) => Math.abs(r.change24h ?? 0)));
  const grown = useGrown();
  return (
    <Frame failed={failed} id="sectors" title="Sectors · 24h">
      {loading ? (
        <Skeleton rows={8} height={24} shape="list" />
      ) : (
        <ul className="flex h-full flex-col justify-between py-1.5">
          {picked.map((s, i) => (
            <li key={s.id} className="stagger flex h-8 items-center gap-2.5 px-4" style={{ "--i": i } as React.CSSProperties}>
              <span className="w-[52%] truncate text-[13.5px]" title={s.name}>
                {s.name}
              </span>
              <span className="flex h-1.5 flex-1 items-center">
                <span className="flex h-full w-1/2 justify-end">{(s.change24h ?? 0) < 0 ? <span className={`h-full rounded-l-full bg-down ${GROW}`} style={{ width: grown ? `${(Math.abs(s.change24h!) / max) * 100}%` : 0 }} /> : null}</span>
                <span className="flex h-full w-1/2">{(s.change24h ?? 0) > 0 ? <span className={`h-full rounded-r-full bg-up ${GROW}`} style={{ width: grown ? `${(s.change24h! / max) * 100}%` : 0 }} /> : null}</span>
              </span>
              <span className={`num w-14 text-right text-[13.5px] ${tone(s.change24h)}`}>{pct(s.change24h)}</span>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

interface LiquidationData {
  total: number;
  longs: number;
  shorts: number;
  markets: { coin: string; longs: number; shorts: number; largest: number; accounts: number }[];
}

function Liquidations() {
  const { data, loading, failed } = useModule<LiquidationData | null>("liquidations", {}, 900);
  const grown = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const rows = data?.markets ?? [];
  const max = Math.max(1, ...rows.map((r) => r.longs + r.shorts));
  const shown = rows.find((r) => r.coin === hover);
  return (
    <Frame failed={failed} id="liquidations" title="Liquidations · 24h">
      {loading ? (
        <Skeleton rows={8} height={22} shape="list" />
      ) : !data || rows.length === 0 ? (
        <Empty title="No liquidation data" />
      ) : (
        <div className="flex h-full flex-col px-4 pb-3 pt-1">
          <div className="flex items-baseline justify-between">
            <AnimatedNumber value={shown ? shown.longs + shown.shorts : data.total} format={compactUsd} className="num text-[22px] leading-none" />
            <p className="num text-[12.5px] text-faint">{shown ? `${market(shown.coin).ticker} · largest ${compactUsd(shown.largest)}` : "Hyperliquid"}</p>
          </div>
          <div className="mt-2 flex h-1.5 gap-px overflow-hidden rounded-full">
            <span className={`bg-down ${GROW}`} style={{ flexGrow: grown ? (shown ?? data).longs : 0.001 }} />
            <span className={`bg-up ${GROW}`} style={{ flexGrow: grown ? (shown ?? data).shorts : 0.001 }} />
          </div>
          <div className="mt-1.5 flex justify-between text-[12.5px]">
            <span className="text-down">
              <span className="num">{compactUsd((shown ?? data).longs)}</span> longs
            </span>
            <span className="text-up">
              shorts <span className="num">{compactUsd((shown ?? data).shorts)}</span>
            </span>
          </div>
          {/* One bar per market: red is longs wiped out, green is shorts squeezed. */}
          <ul className="mt-3 flex min-h-0 flex-1 flex-col justify-between gap-1 overflow-hidden" onMouseLeave={() => setHover(null)}>
            {rows.map((r, i) => (
              <li key={r.coin} className="stagger flex h-5 items-center gap-2" style={{ "--i": i, opacity: hover && hover !== r.coin ? 0.4 : 1, transition: "opacity 0.16s var(--ease)" } as React.CSSProperties} onMouseEnter={() => setHover(r.coin)}>
                <span className="flex w-[76px] min-w-0 items-baseline gap-1" title={r.coin}>
                  <span className="truncate text-[13.5px] font-semibold">{market(r.coin).ticker}</span>
                  {market(r.coin).venue ? <span className="shrink-0 text-[10px] text-faint">{market(r.coin).venue}</span> : null}
                </span>
                <span className="flex h-2 flex-1 overflow-hidden rounded-full">
                  <span className={`flex h-full gap-px ${GROW}`} style={{ width: grown ? `${Math.max(2, ((r.longs + r.shorts) / max) * 100)}%` : 0 }}>
                    <span className="h-full bg-down" style={{ flexGrow: r.longs || 0.001 }} />
                    <span className="h-full bg-up" style={{ flexGrow: r.shorts || 0.001 }} />
                  </span>
                </span>
                <span className="num w-[60px] text-right text-[13.5px] text-muted">{compactUsd(r.longs + r.shorts)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Frame>
  );
}

function Scorecard() {
  const { data, loading, failed } = useModule<{ open: number; resolved: number; hitRate: number | null; leaders: { id: string; name: string; avatar: string | null; resolved: number; hitRate: number; avgReturn: number | null }[] }>("scorecard", {}, 300);
  const grown = useGrown();
  const rate = data?.hitRate ?? 0;
  const circumference = 2 * Math.PI * 26;
  return (
    <Frame failed={failed} id="scorecard" title="Scorecard" href="/sources">
      {loading || !data ? (
        <Skeleton rows={4} height={44} shape="people" />
      ) : (
        <>
          <div className="flex items-center gap-4 border-b border-line px-4 pb-3 pt-1">
            <div className="relative h-[68px] w-[68px] shrink-0">
              <svg viewBox="0 0 64 64" className="h-full w-full -rotate-90" aria-hidden>
                <circle cx="32" cy="32" r="26" fill="none" stroke="var(--raised)" strokeWidth="6" />
                <circle cx="32" cy="32" r="26" fill="none" stroke={rate >= 50 ? "var(--up)" : "var(--down)"} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${grown ? (rate / 100) * circumference : 0} ${circumference}`} style={{ transition: "stroke-dasharray 1s var(--ease)" }} />
              </svg>
              <span className="absolute inset-0 grid place-items-center">
                <AnimatedNumber value={data.hitRate} format={(n) => `${Math.round(n)}%`} className="num text-[15px]" duration={1000} />
              </span>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-3">
              <div>
                <p className="label">Open</p>
                <AnimatedNumber value={data.open} format={(n) => String(Math.round(n))} className="num mt-1 block text-[22px] leading-none tracking-[-0.02em]" />
              </div>
              <div>
                <p className="label">Resolved</p>
                <AnimatedNumber value={data.resolved} format={(n) => String(Math.round(n))} className="num mt-1 block text-[22px] leading-none tracking-[-0.02em]" />
              </div>
            </div>
          </div>
          <ul>
            {data.leaders.map((s, i) => (
              <li key={s.id} className="stagger" style={{ "--i": i } as React.CSSProperties}>
                <Link href={`/source/${s.id}`} className="row flex h-11 items-center gap-2.5 border-b border-line px-4">
                  <Avatar src={s.avatar} name={s.name} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[14px] font-bold" title={s.name}>
                    {s.name}
                  </span>
                  <span className="num hidden shrink-0 text-[12.5px] text-faint @[380px]:inline">{s.resolved} calls</span>
                  <span className="num w-10 shrink-0 text-right text-[13.5px] text-fg/90" title={`${s.resolved} resolved calls`}>
                    {s.hitRate}%
                  </span>
                  <span className={`num w-14 shrink-0 text-right text-[14px] font-medium ${tone(s.avgReturn)}`}>{pct(s.avgReturn)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Frame>
  );
}

function Chart() {
  const [cfg, setCfg] = useConfig("chart", { asset: "BTC" });
  const { data, failed } = useModule<WatchRow[]>("watchlist", {}, 15);
  const symbols = [...new Set(["BTC", "ETH", "SOL", "HYPE", ...(data ?? []).map((a) => a.symbol)])].slice(0, 30);
  return (
    <Frame failed={failed}
      id="chart"
      title="Chart"
      controls={
        <Select size="sm" align="right" label="Asset" value={cfg.asset} onChange={(asset) => setCfg({ asset })} options={symbols.map((s) => ({ value: s, label: s }))} className="w-[76px]" />
      }
    >
      <AssetChart key={cfg.asset} asset={cfg.asset} fill />
    </Frame>
  );
}

/** Not offered on the home page while alerts are hidden (they are only shown in the app, never sent). */
export function AlertsModule() {
  const { data, loading, failed } = useModule<{ id: string; kind: string; payload: { title?: string; detail?: string; signalId?: string }; triggered_at: string }[]>("alerts", {}, 60);
  const now = useNow();
  return (
    <Frame failed={failed} id="alerts" title="Alerts" href="/settings">
      {loading ? (
        <Skeleton rows={1} height={200} shape="chart" />
      ) : (data ?? []).length === 0 ? (
        <Empty title="Nothing has fired">Set alert rules in Settings.</Empty>
      ) : (
        <ul>
          {data!.map((e, i) => (
            <li key={e.id} className="stagger" style={{ "--i": i } as React.CSSProperties}>
              <button onClick={() => e.payload.signalId && openCall(e.payload.signalId)} disabled={!e.payload.signalId} className="row block w-full border-b border-line px-4 py-3 text-left disabled:cursor-default">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[14px] font-medium leading-5">{e.payload.title}</span>
                  <span className="shrink-0 text-[12.5px] text-faint">{ago(e.triggered_at, now)}</span>
                </span>
                {e.payload.detail ? <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-5 text-muted">{e.payload.detail}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

/** Every module that can be placed on the home screen. Sizes are in grid units (12 columns). */
export const MODULES: Record<string, ModuleDef> = {
  feed: { title: "Feed", about: "Calls and takes from your sources, Hyperliquid positions included", component: Feed, w: 6, h: 24, minW: 3, minH: 8 },
  top: { title: "Leaderboard", about: "The best or worst calls of a period: top 1, 3, 5 or 10", component: Leaderboard, w: 3, h: 8, minW: 3, minH: 7 },
  watchlist: { title: "Watchlist", about: "Live prices for the coins you choose", component: Watchlist, w: 3, h: 12, minW: 2, minH: 5 },
  chart: { title: "Chart", about: "Candles for any asset with your sources' calls marked", component: Chart, w: 6, h: 11, minW: 3, minH: 7 },
  positions: { title: "Trader positions", about: "Open positions of the wallets you track, with net exposure", component: Positions, w: 3, h: 11, minW: 3, minH: 6 },
  confluence: { title: "Confluence", about: "Who is long and who is short each asset: people, counted once, with their faces", component: ConfluenceModule, w: 3, h: 8, minW: 3, minH: 5 },
  discussed: { title: "Most discussed", about: "How often each asset comes up, and which way the posts lean", component: Discussed, w: 3, h: 10, minW: 3, minH: 6 },
  liquidations: { title: "Liquidations", about: "Longs and shorts liquidated on Hyperliquid in 24 hours", component: Liquidations, w: 3, h: 10, minW: 3, minH: 5 },
  global: { title: "Market", about: "Total market cap, volume, dominance and fear & greed", component: Market, w: 3, h: 8, minW: 2, minH: 7 },
  etf: { title: "ETF flows", about: "Daily net flows into spot BTC, ETH and SOL ETFs", component: EtfFlows, w: 3, h: 6, minW: 2, minH: 4 },
  news: { title: "News", about: "Headlines and notes on why coins moved", component: News, w: 3, h: 11, minW: 2, minH: 5 },
  movers: { title: "Movers", about: "Biggest gainers and losers, as a heat grid", component: Movers, w: 4, h: 8, minW: 2, minH: 5 },
  trending: { title: "Trending", about: "Most searched coins on CoinGecko", component: Trending, w: 3, h: 9, minW: 2, minH: 5 },
  sectors: { title: "Sectors", about: "Best and worst performing sectors today", component: Sectors, w: 3, h: 11, minW: 2, minH: 5 },
  scorecard: { title: "Scorecard", about: "Hit rate and the best-performing sources", component: Scorecard, w: 3, h: 9, minW: 2, minH: 5 },
};
