"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ago, compactUsd, pct, price, tone } from "@/lib/format";
import { findPair } from "@/lib/pairs";
import type { FeedItem, Position, WatchRow } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { AssetChart } from "../asset-chart";
import { Markdown } from "../markdown";
import { Segmented, Tabs } from "../segmented";
import { AssetIcon, Avatar, Empty, Pill, SinceCallChart, Skeleton, Sparkline } from "../ui";
import { FeedGroup, FeedRow, openCall, rowFigure } from "./feed-row";
import { Frame, useConfig, useNow, type ModuleDef } from "./frame";
import { useModule } from "./use-module";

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

function Feed() {
  const [saved, setCfg] = useConfig("feed", { filter: "all", sort: "recent" });
  // The tab once called Live trades is the Hyperliquid source now.
  const cfg = saved.filter === "trade" ? { ...saved, filter: "hyperliquid" } : saved;
  const { data: main, loading } = useModule<FeedItem[]>("feed", {}, 45);
  // Positions already open when tracking began are kept out of "For you" but listed under Hyperliquid.
  const { data: trades } = useModule<FeedItem[]>("feed", { filter: "trades" }, 60);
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
    const show = (id: string) => {
      const item = (data ?? []).find((r) => r.id === id);
      // Positions that were open before tracking began only appear under Hyperliquid.
      setCfg({ filter: item && !item.hidden ? "all" : "hyperliquid", sort: "recent" });
      setOpenId(id);
    };
    const onOpen = (e: Event) => show((e as CustomEvent<string>).detail);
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
  const tabs = FEED_FILTERS.map((f) => ({ ...f, count: loading ? undefined : all.filter((r) => match(f.value, r)).length }));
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
  // Changing the list starts at its top. The row opened from elsewhere is let go, or it would
  // reopen and scroll itself into view every time the list is rebuilt.
  function view(next: Record<string, string>) {
    setOpenId(null);
    setCfg(next);
    top.current?.closest(".module-body")?.scrollTo({ top: 0 });
  }
  return (
    <Frame id="feed" title="Feed">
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
        <Skeleton rows={9} height={52} />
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
          {groups.map((group, i) => {
            const head = group[0]!;
            const label = cfg.sort === "recent" ? dayLabel(head.calledAt, now) : null;
            const prev = i > 0 && cfg.sort === "recent" ? dayLabel(groups[i - 1]![0]!.calledAt, now) : null;
            const isFresh = group.some((r) => fresh.has(r.id));
            return (
              <div key={group.length > 1 ? `g${head.itemId}` : head.id} className="[&>article:last-child]:border-b">
                {label && label !== prev && i > 0 ? <p className="label border-b border-line bg-bg/30 px-4 py-1.5">{label}</p> : null}
                {group.length > 1 ? <FeedGroup items={group} now={now} index={i} openId={openId} fresh={isFresh} /> : <FeedRow item={head} now={now} index={i} forceOpen={head.id === openId} fresh={isFresh} />}
              </div>
            );
          })}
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
        <Avatar src={item.avatar} name={item.who} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-bold leading-5">{item.who}</p>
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
  const { data, loading } = useModule<FeedItem[]>("leaders", { side: cfg.side, n: cfg.n, days: cfg.days, leverage: cfg.leverage }, 300);
  const lev = cfg.leverage !== "off";
  const now = useNow();
  const rows = data ?? [];
  const period = LEADER_PERIODS.find((p) => p.value === cfg.days) ?? LEADER_PERIODS[1]!;
  const nextPeriod = LEADER_PERIODS[(LEADER_PERIODS.indexOf(period) + 1) % LEADER_PERIODS.length]!;
  return (
    <Frame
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
      <div className="no-drag sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2">
        <Segmented size="sm" options={LEADER_SIDES} value={cfg.side} onChange={(side) => setCfg({ side })} />
        <Segmented size="sm" options={LEADER_COUNTS} value={cfg.n} onChange={(n) => setCfg({ n })} />
      </div>
      {loading ? (
        <Skeleton rows={Math.min(4, Number(cfg.n))} height={cfg.n === "1" ? 150 : 52} />
      ) : rows.length === 0 ? (
        <Empty title="No scored calls in this period">Try a longer period.</Empty>
      ) : cfg.n === "1" ? (
        <div key={`${cfg.side}${cfg.days}${cfg.leverage}`} className="settle">
          <LeaderHero item={rows[0]!} now={now} />
        </div>
      ) : (
        <ol key={`${cfg.side}${cfg.n}${cfg.days}${cfg.leverage}`} className="settle">
          {rows.map((item, i) => (
            <li key={item.id} className="stagger border-b border-line last:border-b-0" style={{ "--i": i } as React.CSSProperties}>
              <button onClick={() => openCall(item.id, item.whoId)} className="row flex w-full items-center gap-2.5 px-4 py-3 text-left">
                <span className={`num w-4 shrink-0 text-center text-[12.5px] ${i === 0 ? "font-semibold text-fg" : "text-faint"}`}>{i + 1}</span>
                <Avatar src={item.avatar} name={item.who} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 leading-5">
                    <span className="truncate text-[14px] font-bold">{item.who}</span>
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
                  <span className="mt-0.5 block truncate text-[12.5px] leading-5 text-muted">{item.headline ?? item.thesis}</span>
                </span>
                {item.track.length > 1 && item.entry !== null ? (
                  <span className="hidden shrink-0 @[330px]:block">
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
  const { data, loading } = useModule<WatchRow[]>("watchlist", cfg.ids ? { ids: cfg.ids } : {}, 30);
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
    <Frame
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
        <Skeleton rows={8} height={36} />
      ) : rows.length === 0 ? (
        <Empty title="Empty watchlist">Choose Edit to add coins.</Empty>
      ) : (
        <ul>
          {rows.map((a, i) => (
            <li key={a.id} className="stagger group relative" style={{ "--i": i } as React.CSSProperties}>
              <Link href={`/asset/${a.id}`} className="row flex h-11 items-center gap-2.5 border-b border-line px-4">
                <AssetIcon src={a.image} symbol={a.symbol} size={18} />
                <span className="w-16 truncate text-[14px] font-semibold">{a.symbol}</span>
                <span className={`hidden flex-1 justify-center transition-opacity duration-300 @[300px]:flex ${editing ? "opacity-0" : ""}`}>{a.spark.length > 1 ? <Sparkline data={a.spark} width={64} height={20} /> : null}</span>
                <span className={`ml-auto flex items-center transition-transform duration-300 ease-out-soft ${editing ? "-translate-x-[68px]" : ""}`}>
                  <LivePrice value={a.price} />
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
  const { data, loading } = useModule<WatchRow[]>("watchlist", {}, 60);
  const grown = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const rows = (data ?? []).filter((a) => a.longs + a.shorts > 0).sort((a, b) => b.longs + b.shorts - (a.longs + a.shorts)).slice(0, 10);
  const max = Math.max(1, ...rows.map((a) => Math.max(a.longs, a.shorts)));
  const longs = rows.reduce((n, a) => n + a.longs, 0);
  const shorts = rows.reduce((n, a) => n + a.shorts, 0);
  const lean = longs + shorts > 0 ? Math.round((longs / (longs + shorts)) * 100) : 50;
  return (
    <Frame id="discussed" title="Most discussed" href="/markets">
      {loading ? (
        <Skeleton rows={6} height={26} />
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
  const { data, loading } = useModule<GlobalData>("global", {}, 300);
  const grown = useGrown();
  const other = data?.btcDominance != null && data.ethDominance != null ? Math.max(0, 100 - data.btcDominance - data.ethDominance) : null;
  return (
    <Frame id="global" title="Market" controls={<span className="num text-[12.5px] text-faint">30d</span>}>
      {loading || !data ? (
        <Skeleton rows={2} height={48} />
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
  const { data, loading } = useModule<{ asset: string; days: { date: string; flow: number }[]; week: number }>("etf", { asset: cfg.asset }, 3600);
  const [hover, setHover] = useState<number | null>(null);
  const grown = useGrown();
  const days = data?.days ?? [];
  // How many trading days in a row money has moved the same way.
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && Math.sign(days[i]!.flow) === Math.sign(days[days.length - 1]!.flow); i--) streak++;
  const max = Math.max(1, ...days.map((d) => Math.abs(d.flow)));
  const shown = hover !== null ? days[hover] : undefined;
  return (
    <Frame id="etf" title="ETF flows" controls={<Segmented size="sm" options={["BTC", "ETH", "SOL"].map((v) => ({ value: v, label: v }))} value={cfg.asset} onChange={(asset) => setCfg({ asset })} />}>
      {loading ? (
        <Skeleton rows={1} height={90} />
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
  const { data, loading } = useModule<Position[]>("positions", {}, 60);
  const grown = useGrown();
  const rows = data ?? [];
  const long = rows.filter((p) => p.direction === "long").reduce((n, p) => n + (p.sizeUsd ?? 0), 0);
  const short = rows.filter((p) => p.direction === "short").reduce((n, p) => n + (p.sizeUsd ?? 0), 0);
  const max = Math.max(1, ...rows.map((p) => p.sizeUsd ?? 0));
  return (
    <Frame id="positions" title="Trader positions">
      {loading ? (
        <Skeleton rows={6} height={36} />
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
                  <span className={`absolute inset-y-0 left-0 ${p.direction === "long" ? "bg-up-soft" : "bg-down-soft"} ${GROW}`} style={{ width: grown ? `${((p.sizeUsd ?? 0) / max) * 100}%` : 0, opacity: 0.55 }} />
                  <Avatar src={p.avatar} name={p.trader} size={28} />
                  <span className="relative min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-bold leading-5">{p.trader}</span>
                    <span className="num mt-0.5 block text-[12.5px] leading-5 text-faint">{price(p.entry)}</span>
                  </span>
                  <span className={`relative text-[14px] font-semibold ${p.direction === "long" ? "text-up" : "text-down"}`}>
                    {p.market}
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

// ── Brief ────────────────────────────────────────────────────────────────────

interface BriefGist {
  date: string;
  headline: string | null;
  summary: string;
  stats: { calls: number; longs: number; shorts: number; resolved: number; hits: number; traderLongUsd: number; traderShortUsd: number } | null;
  watch: string[];
  money?: string | null;
  split?: { asset: string; note: string }[];
  themes?: string[];
}

/** The parts of a brief after the headline and summary, in the order they earn space. */
const BRIEF_PARTS = ["stats", "watch", "money", "split", "themes"] as const;
type BriefPart = (typeof BRIEF_PARTS)[number];
const LINE = 20; // the summary's line height
const GAP = 14; // space between parts

function BriefStats({ s }: { s: NonNullable<BriefGist["stats"]> }) {
  const grown = useGrown();
  const lean = s.longs + s.shorts > 0 ? Math.round((s.longs / (s.longs + s.shorts)) * 100) : null;
  return (
    <div>
      <div className="flex h-1 gap-px overflow-hidden rounded-full" title="Tracked wallets: long against short, in dollars">
        <span className={`bg-up ${GROW}`} style={{ flexGrow: grown ? s.traderLongUsd : 0.001 }} />
        <span className={`bg-down ${GROW}`} style={{ flexGrow: grown ? s.traderShortUsd : 0.001 }} />
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <div>
          <p className="label">Calls</p>
          <p className="num mt-1 text-[13.5px]">{s.calls}</p>
        </div>
        <div>
          <p className="label">Lean</p>
          <p className={`num mt-1 text-[13.5px] ${lean === null ? "" : lean >= 50 ? "text-up" : "text-down"}`}>{lean === null ? "–" : `${lean >= 50 ? lean : 100 - lean}% ${lean >= 50 ? "long" : "short"}`}</p>
        </div>
        <div>
          <p className="label">Money</p>
          <p className={`num mt-1 text-[13.5px] ${s.traderLongUsd >= s.traderShortUsd ? "text-up" : "text-down"}`}>{s.traderLongUsd >= s.traderShortUsd ? "Net long" : "Net short"}</p>
        </div>
      </div>
    </div>
  );
}

/** One optional part of the brief, or null when the brief has nothing for it. */
function briefPart(part: BriefPart, data: BriefGist) {
  switch (part) {
    case "stats":
      return data.stats ? <BriefStats s={data.stats} /> : null;
    case "watch":
      return data.watch.length > 0 ? (
        <div>
          <p className="label">Watch</p>
          <ul className="mt-1.5 space-y-1">
            {data.watch.map((w) => (
              <li key={w} className="flex gap-2 text-[13.5px] leading-5 text-fg/90">
                <span className="mt-[8px] h-1 w-1 shrink-0 rounded-full bg-faint" />
                {w}
              </li>
            ))}
          </ul>
        </div>
      ) : null;
    case "money":
      return data.money ? (
        <div>
          <p className="label">Wallets</p>
          <p className="mt-1.5 text-[13.5px] leading-5 text-muted">{data.money}</p>
        </div>
      ) : null;
    case "split":
      return data.split && data.split.length > 0 ? (
        <div>
          <p className="label">Split</p>
          <ul className="mt-1.5 space-y-1.5">
            {data.split.map((d) => (
              <li key={d.asset} className="text-[13.5px] leading-5 text-muted">
                <span className="font-semibold text-fg">{d.asset}</span> {d.note}
              </li>
            ))}
          </ul>
        </div>
      ) : null;
    case "themes":
      return data.themes && data.themes.length > 0 ? (
        <div>
          <p className="label">Themes</p>
          <p className="mt-1.5 flex flex-wrap gap-1.5">
            {data.themes.map((t) => (
              <span key={t} className="rounded-full bg-raised px-2.5 py-0.5 text-[12.5px] text-muted">
                {t}
              </span>
            ))}
          </p>
        </div>
      ) : null;
  }
}

/**
 * The brief, fitted to whatever size the module is. The headline always shows. Below it the
 * summary takes the lines that are left, and the other parts (the numbers, what to watch, what
 * tracked wallets are doing, where sources split, the themes) join in that order while each still fits whole. A
 * hidden copy of every part, at the same width, gives their heights.
 */
function BriefBody({ data }: { data: BriefGist }) {
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLParagraphElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const parts = BRIEF_PARTS.map((k) => [k, briefPart(k, data)] as const).filter(([, node]) => node !== null);
  const [fit, setFit] = useState<{ shown: BriefPart[]; lines: number }>({ shown: [], lines: 3 });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const room = el.clientHeight - (head.current?.offsetHeight ?? 0);
      const height = (k: string) => (shadow.current?.querySelector<HTMLElement>(`[data-part="${k}"]`)?.offsetHeight ?? 0) + GAP;
      const summaryLines = Math.ceil((shadow.current?.querySelector<HTMLElement>('[data-part="summary"]')?.offsetHeight ?? 0) / LINE);
      // Two lines of summary come before any other part; past that, parts and summary share the rest.
      const reserve = Math.min(summaryLines, 2) * LINE + 8;
      let left = room - reserve;
      const shown: BriefPart[] = [];
      for (const [k] of parts) {
        const h = height(k);
        if (h > left) break;
        shown.push(k);
        left -= h;
      }
      const lines = Math.max(0, Math.min(summaryLines, Math.floor((left + reserve - 8) / LINE)));
      setFit((f) => (f.lines === lines && f.shown.join() === shown.join() ? f : { shown, lines }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <Link href="/research" className="row relative flex h-full flex-col overflow-hidden px-4 pb-3.5 pt-1">
      <div ref={box} className="flex min-h-0 flex-1 flex-col">
        <p ref={head} className="text-[15px] font-semibold leading-5 tracking-[-0.01em]">
          {data.headline}
        </p>
        {fit.lines > 0 ? (
          <p className="mt-2 text-[14px] leading-5 text-muted" style={{ display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: fit.lines, overflow: "hidden" }}>
            {data.summary}
          </p>
        ) : null}
        {/* The parts sit at the foot of the module, so extra height opens space above them, not below. */}
        <div className="mt-auto">
          {parts
            .filter(([k]) => fit.shown.includes(k))
            .map(([k, node]) => (
              <div key={k} style={{ paddingTop: GAP }}>
                {node}
              </div>
            ))}
        </div>
      </div>
      {/* Invisible copy at the same width, for measuring. */}
      <div ref={shadow} aria-hidden className="pointer-events-none invisible absolute inset-x-4 top-0">
        <p data-part="summary" className="text-[14px] leading-5">
          {data.summary}
        </p>
        {parts.map(([k, node]) => (
          <div key={k} data-part={k}>
            {node}
          </div>
        ))}
      </div>
    </Link>
  );
}

/** Today's brief, fitted to the module: one line at the smallest, the whole picture when there is room. */
function Brief() {
  const { data, loading } = useModule<BriefGist | null>("brief", {}, 600);
  const day = data ? new Date(`${data.date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : null;
  return (
    <Frame id="brief" title="Brief" href="/research" controls={day ? <span className="num text-[12.5px] text-faint">{day}</span> : null}>
      {loading ? <Skeleton rows={3} height={36} /> : !data ? <Empty title="No brief yet">The worker writes one each day.</Empty> : <BriefBody data={data} />}
    </Frame>
  );
}

// ── News ─────────────────────────────────────────────────────────────────────

function News() {
  const [cfg, setCfg] = useConfig("news", { tab: "news" });
  const { data, loading } = useModule<{ title: string; url?: string; source?: string; description?: string; postedAt: string; image?: string | null }[]>(cfg.tab === "insights" ? "insights" : "news", {}, 180);
  const now = useNow();
  return (
    <Frame id="news" title="News" controls={<Segmented size="sm" options={[{ value: "news", label: "Headlines" }, { value: "insights", label: "Why it moved" }]} value={cfg.tab} onChange={(tab) => setCfg({ tab })} />}>
      {loading ? (
        <Skeleton rows={6} height={40} />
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
          <span className="text-[14px] font-semibold">{c.symbol}</span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-faint">{c.name}</span>
          <span className="num relative hidden text-[13.5px] text-fg/90 @[300px]:inline">{price(c.price)}</span>
          <span className={`num relative w-16 text-right text-[14px] font-medium ${tone(c.change24h)}`}>{pct(c.change24h)}</span>
        </li>
      ))}
    </ul>
  );
}

function Trending() {
  const { data, loading } = useModule<Coin[]>("trending", {}, 600);
  return <Frame id="trending" title="Trending">{loading ? <Skeleton rows={6} height={28} /> : <CoinList coins={(data ?? []).slice(0, 12)} />}</Frame>;
}

function Movers() {
  const [cfg, setCfg] = useConfig("movers", { side: "gainers" });
  const { data, loading } = useModule<{ gainers: Coin[]; losers: Coin[] }>("movers", {}, 300);
  const coins = ((cfg.side === "losers" ? data?.losers : data?.gainers) ?? []).slice(0, 12);
  const max = Math.max(1, ...coins.map((c) => Math.abs(c.change24h ?? 0)));
  const hue = cfg.side === "losers" ? "var(--down)" : "var(--up)";
  return (
    <Frame id="movers" title="Movers" controls={<Segmented size="sm" options={[{ value: "gainers", label: "Gainers" }, { value: "losers", label: "Losers" }]} value={cfg.side} onChange={(side) => setCfg({ side })} />}>
      {loading ? (
        <Skeleton rows={4} height={44} />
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
  const { data, loading } = useModule<{ id: string; name: string; marketCap: number | null; change24h: number | null }[]>("sectors", {}, 1800);
  const rows = [...(data ?? [])].sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0));
  const picked = [...rows.slice(0, 7), ...rows.slice(-7)];
  const max = Math.max(1, ...picked.map((r) => Math.abs(r.change24h ?? 0)));
  const grown = useGrown();
  return (
    <Frame id="sectors" title="Sectors · 24h">
      {loading ? (
        <Skeleton rows={6} height={24} />
      ) : (
        <ul className="flex h-full flex-col justify-between py-1.5">
          {picked.map((s, i) => (
            <li key={s.id} className="stagger flex h-8 items-center gap-2.5 px-4" style={{ "--i": i } as React.CSSProperties}>
              <span className="w-[42%] truncate text-[13.5px]">{s.name}</span>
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
  const { data, loading } = useModule<LiquidationData | null>("liquidations", {}, 900);
  const grown = useGrown();
  const [hover, setHover] = useState<string | null>(null);
  const rows = data?.markets ?? [];
  const max = Math.max(1, ...rows.map((r) => r.longs + r.shorts));
  const shown = rows.find((r) => r.coin === hover);
  return (
    <Frame id="liquidations" title="Liquidations · 24h">
      {loading ? (
        <Skeleton rows={5} height={28} />
      ) : !data || rows.length === 0 ? (
        <Empty title="No liquidation data" />
      ) : (
        <div className="flex h-full flex-col px-4 pb-3 pt-1">
          <div className="flex items-baseline justify-between">
            <AnimatedNumber value={shown ? shown.longs + shown.shorts : data.total} format={compactUsd} className="num text-[22px] leading-none" />
            <p className="num text-[12.5px] text-faint">{shown ? `${shown.coin} · largest ${compactUsd(shown.largest)}` : "Hyperliquid"}</p>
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
                <span className="w-16 truncate text-[13.5px] font-semibold">{r.coin}</span>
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
  const { data, loading } = useModule<{ open: number; resolved: number; hitRate: number | null; leaders: { id: string; name: string; avatar: string | null; resolved: number; hitRate: number; avgReturn: number | null }[] }>("scorecard", {}, 300);
  const grown = useGrown();
  const rate = data?.hitRate ?? 0;
  const circumference = 2 * Math.PI * 26;
  return (
    <Frame id="scorecard" title="Scorecard" href="/sources">
      {loading || !data ? (
        <Skeleton rows={3} height={40} />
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
                  <span className="min-w-0 flex-1 truncate text-[14px] font-bold">{s.name}</span>
                  <span className="num hidden text-[12.5px] text-faint @[300px]:inline">{s.resolved} calls</span>
                  <span className="num w-12 text-right text-[13.5px] text-fg/90">{s.hitRate}%</span>
                  <span className={`num w-16 text-right text-[14px] font-medium ${tone(s.avgReturn)}`}>{pct(s.avgReturn)}</span>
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
  const { data } = useModule<WatchRow[]>("watchlist", {}, 60);
  const symbols = [...new Set(["BTC", "ETH", "SOL", "HYPE", ...(data ?? []).map((a) => a.symbol)])].slice(0, 30);
  return (
    <Frame
      id="chart"
      title="Chart"
      controls={
        <select value={cfg.asset} onChange={(e) => setCfg({ asset: e.target.value })} aria-label="Asset" className="tap h-6 rounded-md border border-line bg-raised px-1.5 text-[12.5px] outline-none hover:border-line-strong">
          {symbols.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      }
    >
      <AssetChart key={cfg.asset} asset={cfg.asset} fill />
    </Frame>
  );
}

/** Every module that can be placed on the home screen. Sizes are in grid units (12 columns). */
interface Holdings {
  address: string | null;
  tokens: { mint: string; symbol: string; name: string | null; amount: number; valueUsd: number | null }[];
  calls: { id: string; direction: string | null; symbol: string; who: string; return_pct: number | null }[];
}

function HoldingsModule() {
  const { data, loading } = useModule<Holdings>("holdings", {}, 300);
  const grown = useGrown();
  const tokens = data?.tokens ?? [];
  const total = tokens.reduce((n, t) => n + (t.valueUsd ?? 0), 0);
  const lean = (symbol: string) => {
    const calls = (data?.calls ?? []).filter((c) => c.symbol.toUpperCase() === symbol.toUpperCase());
    return { longs: calls.filter((c) => c.direction === "long").length, shorts: calls.filter((c) => c.direction === "short").length, first: calls[0]?.id };
  };
  return (
    <Frame id="holdings" title="Holdings" href="/settings">
      {loading ? (
        <Skeleton rows={5} height={34} />
      ) : !data?.address ? (
        <Empty title="No wallet connected">Add a Solana address in Settings.</Empty>
      ) : tokens.length === 0 ? (
        <Empty title="Nothing held" />
      ) : (
        <>
          <div className="px-4 pb-2.5 pt-1">
            <AnimatedNumber value={total} format={compactUsd} className="num text-[22px] leading-none" />
            {/* One segment per holding, sized by value. */}
            <div className="mt-2 flex h-1.5 gap-px overflow-hidden rounded-full">
              {tokens.slice(0, 8).map((t, i) => (
                <span key={t.mint} className={`bg-accent ${GROW}`} style={{ flexGrow: grown ? Math.max(0.5, t.valueUsd ?? 0) : 0.001, opacity: 1 - i * 0.11 }} />
              ))}
            </div>
          </div>
          <ul>
            {tokens.map((t, i) => {
              const l = lean(t.symbol);
              return (
                <li key={t.mint} className="stagger" style={{ "--i": i } as React.CSSProperties}>
                  <button onClick={() => l.first && openCall(l.first)} disabled={!l.first} className="row flex h-11 w-full items-center gap-2.5 border-t border-line px-4 text-left disabled:cursor-default">
                    <span className="w-16 truncate text-[14px] font-semibold">{t.symbol}</span>
                    <span className="min-w-0 flex-1 text-[12.5px]">
                      {l.longs + l.shorts > 0 ? (
                        <>
                          <span className="num text-up">{l.longs} long</span>
                          <span className="text-faint"> · </span>
                          <span className="num text-down">{l.shorts} short</span>
                        </>
                      ) : (
                        <span className="text-faint">not in your feed</span>
                      )}
                    </span>
                    <span className="num text-[14px] font-medium">{compactUsd(t.valueUsd)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Frame>
  );
}

function AlertsModule() {
  const { data, loading } = useModule<{ id: string; kind: string; payload: { title?: string; detail?: string; signalId?: string }; triggered_at: string }[]>("alerts", {}, 60);
  const now = useNow();
  return (
    <Frame id="alerts" title="Alerts" href="/settings">
      {loading ? (
        <Skeleton rows={4} height={40} />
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

export const MODULES: Record<string, ModuleDef> = {
  feed: { title: "Feed", about: "Calls and takes from your sources, Hyperliquid positions included", component: Feed, w: 6, h: 24, minW: 3, minH: 8 },
  top: { title: "Leaderboard", about: "The best or worst calls of a period: top 1, 3, 5 or 10", component: Leaderboard, w: 3, h: 9, minW: 3, minH: 9 },
  watchlist: { title: "Watchlist", about: "Live prices for the coins you choose", component: Watchlist, w: 3, h: 12, minW: 2, minH: 5 },
  chart: { title: "Chart", about: "Candles for any asset with your sources' calls marked", component: Chart, w: 6, h: 11, minW: 3, minH: 7 },
  brief: { title: "Brief", about: "Today in one line, two sentences and three numbers", component: Brief, w: 3, h: 7, minW: 3, minH: 5 },
  positions: { title: "Trader positions", about: "Open positions of the wallets you track, with net exposure", component: Positions, w: 3, h: 11, minW: 3, minH: 6 },
  discussed: { title: "Most discussed", about: "Where your sources lean long or short, asset by asset", component: Discussed, w: 3, h: 10, minW: 3, minH: 6 },
  liquidations: { title: "Liquidations", about: "Longs and shorts liquidated on Hyperliquid in 24 hours", component: Liquidations, w: 3, h: 10, minW: 3, minH: 5 },
  global: { title: "Market", about: "Total market cap, volume, dominance and fear & greed", component: Market, w: 3, h: 8, minW: 2, minH: 7 },
  etf: { title: "ETF flows", about: "Daily net flows into spot BTC, ETH and SOL ETFs", component: EtfFlows, w: 3, h: 6, minW: 2, minH: 4 },
  news: { title: "News", about: "Headlines and notes on why coins moved", component: News, w: 3, h: 11, minW: 2, minH: 5 },
  movers: { title: "Movers", about: "Biggest gainers and losers, as a heat grid", component: Movers, w: 4, h: 8, minW: 2, minH: 5 },
  trending: { title: "Trending", about: "Most searched coins on CoinGecko", component: Trending, w: 3, h: 9, minW: 2, minH: 5 },
  sectors: { title: "Sectors", about: "Best and worst performing sectors today", component: Sectors, w: 3, h: 11, minW: 2, minH: 5 },
  alerts: { title: "Alerts", about: "Alerts that fired, newest first", component: AlertsModule, w: 3, h: 8, minW: 2, minH: 4 },
  holdings: { title: "Holdings", about: "Your Solana wallet against what your sources say", component: HoldingsModule, w: 3, h: 9, minW: 2, minH: 5 },
  scorecard: { title: "Scorecard", about: "Hit rate and the best-performing sources", component: Scorecard, w: 3, h: 9, minW: 2, minH: 5 },
};
