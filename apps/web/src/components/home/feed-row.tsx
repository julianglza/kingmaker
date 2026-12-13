"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ago, compactUsd, horizon, pct, price, tone } from "@/lib/format";
import { findPair } from "@/lib/pairs";
import type { FeedItem, SignalDetail } from "@/lib/types";
import { AnimatedNumber } from "../animated-number";
import { AssetChart, type ChartLevel } from "../asset-chart";
import { OriginalLink, PlatformLogo, XPost } from "../platform";
import { AssetIcon, Avatar, Pill, SinceCallChart } from "../ui";
import { ConfluenceChip, ConfluenceList } from "./confluence";
import { useModule } from "./use-module";

const CHECKPOINT: Record<string, string> = { "1h": "1h", "24h": "24h", "7d": "7d", "30d": "30d", horizon: "Horizon" };

/**
 * The one number a row shows: how right it has been since it was posted, in its own direction.
 * A call shows its return (times its leverage); a take shows the move of what it is about, flipped
 * for a bearish one, so green always means the market went their way. A neutral take has no way
 * to be right, so it shows the plain move: green when the asset rose since, red when it fell.
 * Null when there is nothing to price.
 */
export function rowFigure(item: FeedItem): number | null {
  const sided = item.direction === "long" || item.direction === "short";
  if (item.kind === "call") return sided && item.entry !== null && item.outcome !== "waiting" ? item.returnPct : null;
  if (item.movePct === null) return null;
  return item.direction === "short" ? -item.movePct : item.movePct;
}

/** Green or red by sign, a neutral take's plain move included; grey only for what rounds to 0.0%. */
function figureTone(n: number | null, _item: FeedItem): string {
  if (n === null || Math.abs(n) < 0.05) return "text-muted";
  return n > 0 ? "text-up" : "text-down";
}

/**
 * The figure column, the same width on every row so the numbers line up. `wideOnly` leaves it out
 * of narrow rows, where LineFigure shows the number on the name line instead and the headline
 * gets the width back.
 */
function Figure({ value, className, hidden = false, wideOnly = false }: { value: number | null; className: string; hidden?: boolean; wideOnly?: boolean }) {
  return (
    <span className={`w-[56px] shrink-0 text-right transition-opacity duration-500 ease-out-soft ${wideOnly ? "hidden @[440px]:block" : ""} ${hidden ? "opacity-0" : "opacity-100"}`} aria-hidden={hidden}>
      {value === null ? <span className="num text-[14px] text-faint">–</span> : <AnimatedNumber value={value} format={(n) => pct(n)} intro={false} flash className={`num block text-[14px] font-medium ${className}`} />}
    </span>
  );
}

/** The figure at the end of the name line, on rows too narrow for a column of their own. */
function LineFigure({ value, className, hidden = false }: { value: number | null; className: string; hidden?: boolean }) {
  if (value === null) return null;
  return (
    <span className={`ml-auto shrink-0 pl-2 transition-opacity duration-500 ease-out-soft @[440px]:hidden ${hidden ? "opacity-0" : "opacity-100"}`} aria-hidden={hidden}>
      <AnimatedNumber value={value} format={(n) => pct(n)} intro={false} flash className={`num text-[13.5px] font-medium ${className}`} />
    </span>
  );
}

/** Ask the feed to open a call. Falls back to the source's page when no feed is on screen. */
export function openCall(id: string, sourceId?: string) {
  if (document.getElementById("module-feed")) window.dispatchEvent(new CustomEvent("kingmaker:open", { detail: { id, sourceId } }));
  else if (sourceId) window.location.assign(`/source/${sourceId}`);
}

/** How long a call has been running, as "4h", "3d" or "45m". */
/** How long ago the call was made; "≈" when its time was placed from a recap of the live it was said in. */
function CalledAgo({ item, now }: { item: FeedItem; now: number }) {
  if (!item.timeEstimated) return <>{ago(item.calledAt, now)}</>;
  return <span title="Said live; the time is estimated from the stream's recap">≈{ago(item.calledAt, now)}</span>;
}

function elapsed(seconds: number): string {
  return seconds < 3600 ? `${Math.max(1, Math.round(seconds / 60))}m` : horizon(seconds);
}

/**
 * How much of the call's horizon has passed: a small ring and "4h of 30d", read as part of the
 * figure's label, since it says over what time the figure is being judged.
 */
function Horizon({ used, ran, label, settled }: { used: number; ran: number; label: string; settled: boolean }) {
  const r = 4.5;
  const c = 2 * Math.PI * r;
  return (
    <span className="inline-flex items-center gap-1.5" title={`${Math.round(used * 100)}% of the ${label} horizon has passed`}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="-rotate-90">
        <circle cx="6" cy="6" r={r} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" />
        <circle cx="6" cy="6" r={r} fill="none" stroke="var(--fg)" strokeOpacity="0.75" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.04, used))} className="transition-[stroke-dashoffset] duration-700 ease-out-soft" />
      </svg>
      <span>
        {settled ? "closed after " : ""}
        <span className="num text-fg/80">{elapsed(ran)}</span> of <span className="num text-fg/80">{label}</span>
      </span>
    </span>
  );
}

// Cool to hot: a passing thought is grey, the author's biggest bet is red-orange.
/**
 * The line beside the name. For an account on X it is the @username, which X asks to be a link to
 * the profile wherever the author is shown; for everything else it is plain text.
 */
function RowContext({ item }: { item: FeedItem }) {
  const handle = item.sourceKind === "x_account" && /^@\w{1,15}$/.test(item.context) ? item.context.slice(1) : null;
  if (!handle) return <>{item.context}</>;
  return (
    <OriginalLink url={`https://x.com/${handle}`} label={`${item.context} on X`}>
      {item.context}
    </OriginalLink>
  );
}

const CONVICTION = ["#7f8796", "#5aa9e6", "#9d8cff", "#f5a742", "#ff6b4a"];
const CONVICTION_WORD = ["Passing thought", "Tentative", "Clear view", "Strong", "Highest"];

export function Conviction({ level }: { level: number }) {
  const n = Math.min(5, Math.max(1, Math.round(level)));
  const color = CONVICTION[n - 1]!;
  return (
    <span className="inline-flex h-7 items-center gap-2 px-1 text-[12.5px] text-muted" title={`Conviction ${n} of 5: ${CONVICTION_WORD[n - 1]}`}>
      Conviction
      <span className="flex items-center gap-[3px]" aria-hidden>
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className="h-[9px] w-[4px] rounded-full transition-colors duration-500" style={{ background: i <= n ? color : "var(--line-strong)" }} />
        ))}
      </span>
    </span>
  );
}

/**
 * The opened call: the claim and the reasoning, then how the position has behaved since (return,
 * where it sits between its worst and best point, time used, checkpoints) on a real chart with
 * the stated levels, and where to go next. Loaded only when a row is opened. The post itself is
 * one click away on X and is not repeated here.
 */
export function Opened({ item, now, nested = false, bare = false, flush = false }: { item: FeedItem; now: number; nested?: boolean; bare?: boolean; /** The row has no picture, so the detail starts at the row's own left edge. */ flush?: boolean }) {
  const { data: detail } = useModule<SignalDetail | null>("signal", { id: item.id }, 300);
  const together = detail?.confluence ?? null;
  const [togetherOpen, setTogetherOpen] = useState(false);
  // The post and our read come with the row, so they are on screen the moment the call opens.
  const post = item.post ?? detail?.post ?? null;
  const read = item.read ?? detail?.read ?? null;
  const sided = item.direction === "long" || item.direction === "short";
  const scored = item.kind !== "take" && sided && item.entry !== null && item.outcome !== "waiting";
  const settled = item.outcome === "hit" || item.outcome === "miss";
  const sign = item.direction === "short" ? -1 : 1;
  const take = item.kind === "take";
  const figure = scored ? item.returnPct : take ? rowFigure(item) : item.movePct;
  // A take's path is read in the direction it leaned, like a call's; a neutral take's is the plain move.
  const leaned = take && (item.direction === "long" || item.direction === "short");
  // What the path is measured from: the entry, or the market cap at the take for a take about the whole market.
  const base = item.benchmark === "market" ? (item.track[0] ?? null) : item.entry;
  // Best and worst point since the call, in the call's own direction, on margin for a leveraged call.
  const lev = scored && item.leverage && item.leverage > 1 ? item.leverage : 1;
  const path = base !== null ? item.track.map((p) => Math.max(-100, (scored || leaned ? sign : 1) * (p / base - 1) * 100 * lev)) : [];
  // The shown figure is part of the path too: the last mark can be newer than the chart's last point.
  const best = path.length > 1 ? Math.max(...path, figure ?? -Infinity) : null;
  const worst = path.length > 1 ? Math.min(...path, figure ?? Infinity) : null;
  const calledAt = new Date(item.calledAt).getTime();
  const endAt = detail?.resolvedAt ? new Date(detail.resolvedAt).getTime() : now;
  const ageDays = (now - calledAt) / 86_400_000;
  // A take is followed for a fixed week (its window); a call over its own horizon.
  const windowEnd = item.kind === "take" && item.windowEndsAt ? new Date(item.windowEndsAt).getTime() : null;
  const takeClosed = windowEnd !== null && now >= windowEnd;
  const used = item.horizonSeconds && scored ? Math.min(1, (endAt - calledAt) / 1000 / item.horizonSeconds) : windowEnd !== null && !takeClosed ? Math.min(1, (now - calledAt) / (windowEnd - calledAt)) : null;
  const ref = item.now ?? item.entry;
  const fits = (n: number | null | undefined): n is number => typeof n === "number" && ref !== null && n / ref > 0.33 && n / ref < 3;
  const levels: ChartLevel[] = [];
  if (item.entry !== null && sided) levels.push({ price: item.entry, label: "Entry", kind: "entry" });
  else if (fits(item.wants)) levels.push({ price: item.wants, label: "Wants", kind: "entry" });
  if (fits(detail?.target)) levels.push({ price: detail.target, label: "Target", kind: "target" });
  if (fits(detail?.stop)) levels.push({ price: detail.stop, label: "Stop", kind: "stop" });
  const waiting = item.outcome === "waiting";
  const subject = item.benchmark === "market" ? "Crypto market cap" : `${item.symbol ?? "Asset"} price`;
  const headLabel = scored
    ? settled
      ? `Result${detail?.decidedBy && detail.decidedBy !== "horizon" ? ` · ${detail.decidedBy}` : ""}`
      : "Since call"
    : waiting
      ? "Waiting for"
      : windowEnd !== null
        ? takeClosed
          ? "Week after take"
          : "Since take"
        : `${subject} since`;
  const checkpoints = detail?.checkpoints ?? [];
  const metrics: [string, string][] =
    item.benchmark === "market"
      ? [
          ["Market cap then", compactUsd(item.track[0] ?? null)],
          ["Now", compactUsd(item.track[item.track.length - 1] ?? null)],
        ]
      : [[item.kind === "take" ? "Price then" : "Entry", price(item.entry ?? item.wants)]];
  if (item.now !== null) metrics.push(["Now", price(item.now)]);
  if (detail?.target) metrics.push(["Target", price(detail.target)]);
  if (detail?.stop) metrics.push(["Stop", price(detail.stop)]);

  return (
    <div className={`pb-4 pl-4 pr-10 ${flush ? "" : "@[520px]:pl-[70px]"}`}>
      {item.headline ? <p className="mb-1.5 text-[15px] font-medium leading-[1.45] tracking-[-0.01em] text-fg">{item.headline}</p> : null}
      {/* In a basket the legs share one line of reasoning, which the group already shows. An X post is
          shown whole below, so its summary would only repeat it; it stays only if the post can't load. */}
      {(bare && item.headline) || (item.platform === "x" && post) ? null : (
        <p className={item.headline ? "text-[14px] leading-[1.6] text-muted" : "text-[14px] leading-[1.6] text-fg/90"}>{item.thesis}</p>
      )}

      {item.quote ? (
        <figure className="mt-3 border-l-2 border-line-strong pl-3">
          <blockquote className="text-[14px] leading-relaxed text-muted">“{item.quote}”</blockquote>
          {detail?.title ? <figcaption className="mt-1 truncate text-[11px] text-faint">{detail.title}</figcaption> : null}
        </figure>
      ) : null}

      {/* The post it came from, exactly as written, so the call above can be checked against it. */}
      {post && !nested ? <XPost post={post} /> : null}

      {/* What the post can't say for itself. */}
      {read && !nested ? (
        <div className="mt-4">
          <p className="label">Our read</p>
          <p className="mt-1 text-[14px] leading-[1.6] text-fg/90">{read}</p>
        </div>
      ) : null}

      {item.entry !== null || item.wants !== null || item.benchmark === "market" ? (
        <div className="mt-5">
          {/* The result, read like a price quote: the figure, then where it came from, then its extremes. */}
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted">
                {headLabel}
                {used !== null ? (
                  <>
                    <span className="text-faint">·</span>
                    <Horizon used={used} ran={((windowEnd !== null ? now : endAt) - calledAt) / 1000} label={windowEnd !== null ? `${Math.round((windowEnd - calledAt) / 86_400_000)}d` : (item.timeframe ?? horizon(item.horizonSeconds))} settled={settled} />
                  </>
                ) : null}
              </p>
              {waiting ? (
                <p className="num mt-1 text-[34px] font-medium leading-none tracking-[-0.035em]">{price(item.wants)}</p>
              ) : (
                <AnimatedNumber value={figure} format={(n) => pct(n)} className={`num mt-1 block text-[34px] font-medium leading-none tracking-[-0.035em] ${scored || take ? figureTone(figure, item) : "text-fg/80"}`} />
              )}
              <p className="num mt-2.5 flex flex-wrap items-baseline gap-x-2 text-[13px] text-muted">
                {metrics.map(([label, value], i) => (
                  <span key={label}>
                    {i > 0 ? <span className="mr-2 text-faint">·</span> : null}
                    <span className="font-sans text-faint">{label}</span> <span className="text-fg/90">{value}</span>
                  </span>
                ))}
                {lev > 1 ? (
                  <span>
                    <span className="mr-2 text-faint">·</span>
                    <span className="text-fg/90">{lev}x</span>
                  </span>
                ) : null}
              </p>
              {best !== null && worst !== null && figure !== null && !waiting ? (
                <p className="num mt-1 text-[13px]">
                  <span className="font-sans text-faint">Low</span> <span className={tone(worst)}>{pct(worst)}</span>
                  <span className="mx-2 text-faint">·</span>
                  <span className="font-sans text-faint">High</span> <span className={tone(best)}>{pct(best)}</span>
                </p>
              ) : null}
            </div>
          </div>

          {/* The chart leaves the text column and runs the full width of the row. */}
          <div className="mt-4">
            {item.assetId ? (
              <AssetChart
                asset={item.assetId}
                initialDays={ageDays <= 1 ? 1 : ageDays <= 5 ? 7 : ageDays <= 25 ? 30 : ageDays <= 80 ? 90 : 365}
                levels={levels}
                focusTime={Math.floor(calledAt / 1000)}
                height={260}
                header={false}
                footer
                aside={
                  checkpoints.length > 0
                    ? checkpoints.map((c) => (
                        <span key={c.horizon} className="flex items-baseline gap-1.5">
                          <span className="text-[11px] text-faint">{CHECKPOINT[c.horizon] ?? c.horizon}</span>
                          <span className={`num text-[12.5px] ${tone(c.returnPct)}`}>{pct(c.returnPct)}</span>
                        </span>
                      ))
                    : null
                }
              />
            ) : item.track.length > 1 && base !== null ? (
              <div className="h-[120px]">
                <SinceCallChart data={item.track} entry={base} direction={scored ? (item.direction as "long" | "short") : "neutral"} width={400} height={120} fluid />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {detail?.unscoredReason ? <p className="mt-2.5 text-[12.5px] text-muted">Not scored: {detail.unscoredReason}.</p> : null}
      {detail?.preexisting ? <p className="mt-2.5 text-[12.5px] text-muted">Already open when tracking began, so its true start is unknown.</p> : null}

      <div className="-ml-2.5 mt-3 flex flex-wrap items-center gap-0.5">
        {item.assetId ? (
          <Link href={`/asset/${item.assetId}`} className="tap inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
            <AssetIcon src={item.assetImage} symbol={item.symbol ?? "?"} size={13} />
            {item.symbol}
          </Link>
        ) : null}
        {/* Who else is on this side of this asset; the author is already named at the top. */}
        {together && together.total > 0 && sided ? <ConfluenceChip data={together} open={togetherOpen} onToggle={() => setTogetherOpen((o) => !o)} controls={`confluence-${item.id}`} /> : null}
        {item.sourceKind === "trader" && item.sizeUsd ? <span className="num px-2.5 text-[12.5px] text-muted">{compactUsd(item.sizeUsd)} position</span> : null}
        {item.conviction && item.sourceKind !== "trader" ? <Conviction level={item.conviction} /> : null}
        {item.sourceUrl && !nested && !(item.platform === "x" && post) ? (
          <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="tap ml-auto inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
            <PlatformLogo platform={item.platform} size={12} />
            {item.platform === "x" ? "View on X" : item.platform === "hyperliquid" ? "Wallet on Hyperliquid" : item.platform === "youtube" ? "Watch the moment" : item.platform === "podcast" ? "Listen to the episode" : "Read the original"} ↗
          </a>
        ) : null}
      </div>
      {together && together.total > 0 && sided ? (
        <ConfluenceList id={`confluence-${item.id}`} data={together} open={togetherOpen} direction={item.direction as "long" | "short"} symbol={item.symbol} now={now} />
      ) : null}
    </div>
  );
}

function Side({ direction, leverage }: { direction: "long" | "short"; leverage?: number | null }) {
  return (
    <span className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-semibold ${direction === "long" ? "bg-up-soft text-up" : "bg-down-soft text-down"}`}>
      <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden className={direction === "short" ? "rotate-180" : ""}>
        <path d="M5 1.5l3.5 4.5h-2.3V8.5H3.8V6H1.5L5 1.5z" fill="currentColor" />
      </svg>
      {direction === "long" ? "Long" : "Short"}
      {leverage ? <span className="num font-medium opacity-80">{leverage}x</span> : null}
    </span>
  );
}

/**
 * Which way a take leans. A take is an opinion, not a position, so it reads as a stance
 * (bullish, bearish, neutral) and is drawn as an outline, never as the solid Long or Short of a call.
 */
function Stance({ direction }: { direction: FeedItem["direction"] }) {
  const style = direction === "long" ? "border-up/35 text-up" : direction === "short" ? "border-down/35 text-down" : "border-line-strong text-muted";
  return <span className={`inline-flex h-5 shrink-0 items-center rounded-md border px-1.5 text-[12px] font-medium ${style}`}>{direction === "long" ? "Bullish" : direction === "short" ? "Bearish" : "Neutral"}</span>;
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" className={`shrink-0 text-faint transition-[transform,opacity] duration-500 ease-out-soft ${open ? "rotate-180 opacity-100" : "opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100"}`} aria-hidden>
    <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * Several signals from one post: a pair trade, a basket, a list of positions. Collapsed it is one
 * row with every ticker and its side; opened it lists the legs, each of which opens like any call.
 */
export function FeedGroup({ items, now, index = 0, openId = null, fresh = false }: { items: FeedItem[]; now: number; index?: number; openId?: string | null; fresh?: boolean }) {
  const inside = openId !== null && items.some((i) => i.id === openId);
  const [open, setOpen] = useState(inside);
  const [built, setBuilt] = useState(inside);
  const ref = useRef<HTMLElement>(null);
  const head = items[0]!;
  const legs = items.filter((i) => i.symbol && (i.direction === "long" || i.direction === "short"));
  const longs = legs.filter((i) => i.direction === "long").length;
  const shorts = legs.length - longs;
  const figures = items.filter((i) => i.direction !== "neutral").map(rowFigure).filter((n): n is number => n !== null);
  const average = figures.length > 0 ? figures.reduce((a, b) => a + b, 0) / figures.length : null;
  // An explicit pair is one position: it is named long-against-short and measured as one.
  const pair = findPair(items);
  const shown = pair ? [pair.long, pair.short] : legs.slice(0, 4);
  const allCalls = items.every((i) => i.kind === "call");
  const figure = pair ? pair.returnPct : average;
  const summary = pair ? "Pair" : legs.length === 0 ? `${items.length} takes` : shorts === 0 ? `${longs} longs` : longs === 0 ? `${shorts} shorts` : `${longs} long, ${shorts} short`;

  useEffect(() => {
    if (!inside) return;
    setBuilt(true);
    setOpen(true);
    const t = setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
    return () => clearTimeout(t);
  }, [inside]);

  return (
    <article ref={ref} className={`${fresh ? "arrive" : "stagger"} scroll-mt-12 border-b border-line transition-colors duration-300 last:border-b-0 ${open ? "bg-raised/45" : ""}`} style={{ "--i": index } as React.CSSProperties}>
      <button
        onClick={() => {
          setBuilt(true);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className={`group/row tap press-row flex w-full items-start gap-2.5 px-4 py-3 text-left ${open ? "" : "hover:bg-hover/60"}`}
      >
        <Avatar src={head.from.avatar} name={head.from.name} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="max-w-[62%] shrink-0 truncate text-[14px] font-bold leading-5 text-fg">{head.from.name}</span>
            <span className="min-w-0 truncate text-[13.5px] leading-5 text-faint">
              <RowContext item={head} /> ·{" "}
              <OriginalLink url={head.sourceUrl} platform={head.platform}>
                <CalledAgo item={head} now={now} />
              </OriginalLink>
            </span>
            {head.platform ? (
              <OriginalLink url={head.sourceUrl} platform={head.platform} className="inline-flex shrink-0 self-center text-fg/80 hover:no-underline">
                <PlatformLogo platform={head.platform} />
              </OriginalLink>
            ) : null}
            <LineFigure value={figure} className={figure === null || Math.abs(figure) < 0.05 ? "text-muted" : tone(figure)} hidden={open} />
          </div>
          <div className="mt-1 flex h-5 min-w-0 items-center gap-2">
            <span className="flex shrink-0 items-center">
              {shown.map((leg, i) => (
                <span key={leg.id} className={`rounded-full ring-2 ring-surface ${i > 0 ? "-ml-1.5" : ""}`} style={{ zIndex: shown.length - i }}>
                  <span className={`block rounded-full ${leg.direction === "long" ? "shadow-[0_0_0_1px_var(--up)]" : "shadow-[0_0_0_1px_var(--down)]"}`}>
                    <AssetIcon src={leg.assetImage} symbol={leg.symbol!} size={16} />
                  </span>
                </span>
              ))}
            </span>
            <span className="shrink-0 text-[14px] font-semibold tracking-[-0.01em]">
              {pair ? `${pair.long.symbol} / ${pair.short.symbol}` : shown.slice(0, 3).map((l) => l.symbol).join(" · ")}
              {!pair && legs.length > 3 ? <span className="font-medium text-muted"> +{legs.length - 3}</span> : null}
            </span>
            <span className={`inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[12px] font-medium ${pair ? "bg-accent-soft text-accent" : "bg-raised text-muted"}`}>{summary}</span>
          </div>
          <div className="expand" data-open={!open}>
            <div>
              <p className="mt-1.5 line-clamp-2 text-[14px] leading-5 text-fg/90">{pair ? (pair.long.headline ?? head.thesis) : (head.headline ?? head.thesis)}</p>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 self-center">
          <span className={`hidden w-[80px] transition-opacity duration-500 ease-out-soft @[440px]:block ${open ? "opacity-0" : "opacity-100"}`}>
            {pair && pair.track.length > 1 ? <SinceCallChart data={pair.track} entry={1} direction="long" width={80} height={28} /> : null}
          </span>
          <Figure value={figure} className={figure === null || Math.abs(figure) < 0.05 ? "text-muted" : tone(figure)} hidden={open} wideOnly />
          <Chevron open={open} />
        </div>
      </button>
      <div className="expand" data-open={open}>
        <div>
          {built ? (
            <div className="pb-3 pl-4 pr-10 @[520px]:pl-[70px]">
              {head.post ? (
                <div className="mb-4 [&>figure]:mt-0">
                  <XPost post={head.post} />
                  {head.read ? (
                    <div className="mt-4">
                      <p className="label">Our read</p>
                      <p className="mt-1 text-[14px] leading-[1.6] text-fg/90">{head.read}</p>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="mb-3 text-[14px] leading-[1.6] text-muted">{head.thesis}</p>
              )}
              {pair ? (
                <div className="mb-4 mt-1">
                  <div className="flex items-end justify-between gap-5">
                    <div className="shrink-0">
                      <p className="text-[12.5px] text-muted">
                        {pair.long.symbol} against {pair.short.symbol}
                      </p>
                      <AnimatedNumber value={pair.returnPct} format={(n) => pct(n)} className={`num mt-1 block text-[34px] font-medium leading-none tracking-[-0.035em] ${tone(pair.returnPct)}`} />
                      <p className="num mt-2.5 flex flex-wrap gap-x-2 text-[13px]">
                        {[pair.long, pair.short].map((leg, i) => (
                          <span key={leg.id}>
                            {i > 0 ? <span className="mr-2 text-faint">·</span> : null}
                            <span className="font-sans text-faint">{leg.direction === "long" ? "Long" : "Short"}</span> <span className="text-fg/90">{leg.symbol}</span> <span className={tone(leg.returnPct)}>{pct(leg.returnPct)}</span>
                          </span>
                        ))}
                      </p>
                    </div>
                    {pair.track.length > 1 ? (
                      <div className="h-[56px] min-w-0 max-w-[55%] flex-1">
                        <SinceCallChart data={pair.track} entry={1} direction="long" width={260} height={56} fluid />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <div className="-ml-4 -mr-10 border-y border-line @[520px]:-ml-[70px] [&>article:last-child]:border-b-0">
                {items.map((leg, i) => (
                  <FeedRow key={leg.id} item={leg} now={now} index={i} forceOpen={leg.id === openId} nested bare={allCalls} />
                ))}
              </div>
              {head.sourceUrl && !head.post ? (
                <div className="-ml-2.5 mt-3 flex items-center gap-0.5">
                  <a href={head.sourceUrl} target="_blank" rel="noreferrer" className="tap ml-auto inline-flex h-7 items-center rounded-full px-2.5 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
                    {head.sourceKind === "x_account" ? "View on X" : "Source"} ↗
                  </a>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/**
 * One call or take; a Hyperliquid position is a call. Collapsed it is a single scannable line; a click opens the
 * whole thing in place.
 */
export function FeedRow({
  item,
  now,
  index = 0,
  forceOpen = false,
  nested = false,
  bare = false,
  fresh = false,
  fixed = false,
  own,
  hideAsset = false,
}: {
  item: FeedItem;
  now: number;
  index?: number;
  forceOpen?: boolean;
  nested?: boolean;
  bare?: boolean;
  fresh?: boolean;
  /** Always open with no way to fold it, as in a modal: no chevron, no hover, room for the modal's close button. */
  fixed?: boolean;
  /**
   * On a page that is about whoever made the call: their picture and name are already at the top
   * of the page, so the row drops them and its first line says only where it was said (or who
   * spoke, on a show's page) and when.
   */
  own?: { label: string | null };
  /** On an asset's own page every row is about that asset, so the row does not name it again. */
  hideAsset?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(forceOpen);
  // The detail is only built the first time the row is opened.
  const [built, setBuilt] = useState(forceOpen);
  const ref = useRef<HTMLElement>(null);
  const sided = item.direction === "long" || item.direction === "short";
  const scored = item.kind !== "take" && sided && item.entry !== null && item.outcome !== "waiting";
  const settled = item.outcome === "hit" || item.outcome === "miss";
  const figure = rowFigure(item);
  const market = item.benchmark === "market";
  const hl = item.sourceKind === "trader";
  const base = market ? (item.track[0] ?? null) : item.entry;
  const hasTrack = item.track.length > 1 && base !== null;

  // Opened from elsewhere (a position, an alert, the call of the day): open and bring into view.
  useEffect(() => {
    if (!forceOpen) return;
    setBuilt(true);
    setOpen(true);
    const t = setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
    return () => clearTimeout(t);
  }, [forceOpen]);

  function toggle() {
    if (fixed) return;
    setBuilt(true);
    setOpen((o) => !o);
  }

  return (
    <article ref={ref} className={`${fresh ? "arrive" : "stagger"} scroll-mt-12 border-b border-line transition-colors duration-300 last:border-b-0 ${open ? (nested ? "bg-raised/60" : "bg-raised/45") : ""}`} style={{ "--i": index } as React.CSSProperties}>
      <button onClick={toggle} aria-expanded={open} className={`group/row flex w-full gap-2.5 text-left ${fixed ? "cursor-default items-start px-4 pb-3 pr-14 pt-5" : `tap press-row ${nested ? "items-center py-2.5 pl-4 pr-4 @[520px]:pl-[70px]" : "items-start px-4 py-3"} ${open ? "" : "hover:bg-hover/60"}`}`}>
        {/* Two 20px lines, name and ticker, 4px apart beside a 44px picture: X's proportions. */}
        {nested || own ? null : <Avatar src={item.from.avatar} name={item.from.name} size={44} />}
        <div className="min-w-0 flex-1">
          {nested ? null : (
            <div className="flex min-w-0 items-baseline gap-1.5">
              {own ? null : <span className="max-w-[62%] shrink-0 truncate text-[14px] font-bold leading-5 text-fg">{item.from.name}</span>}
              <span className="min-w-0 truncate text-[13.5px] leading-5 text-faint">
                {own ? (
                  own.label ? `${own.label} · ` : ""
                ) : (
                  <>
                    <RowContext item={item} /> ·{" "}
                  </>
                )}
                <OriginalLink url={item.sourceUrl} platform={item.platform}>
                  <CalledAgo item={item} now={now} />
                </OriginalLink>
              </span>
              {/* Where it was published; it opens the post, the moment in the episode, or the wallet. */}
              {item.platform ? (
                <OriginalLink url={item.sourceUrl} platform={item.platform} className="inline-flex shrink-0 self-center text-fg/80 hover:no-underline">
                  <PlatformLogo platform={item.platform} />
                </OriginalLink>
              ) : null}
              <LineFigure value={figure} className={figureTone(figure, item)} hidden={open} />
            </div>
          )}
          <div className={`flex h-5 min-w-0 items-center gap-2 ${nested ? "" : "mt-1"}`}>
            {hideAsset ? null : item.symbol ? (
              // The ticker goes to the coin's page, like a cashtag on X; the rest of the row opens the call.
              <span
                role={item.assetId ? "link" : undefined}
                title={item.assetId ? `Open ${item.assetName ?? item.symbol}` : undefined}
                onClick={(e) => {
                  if (!item.assetId) return;
                  e.stopPropagation();
                  router.push(`/asset/${item.assetId}`);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 text-[14px] font-semibold tracking-[-0.01em] ${item.assetId ? "cursor-pointer decoration-line-strong underline-offset-[3px] hover:underline" : ""}`}
              >
                <AssetIcon src={item.assetImage} symbol={item.symbol} size={16} />
                {item.symbol}
              </span>
            ) : market ? (
              <span className="inline-flex shrink-0 items-center text-[14px] font-semibold tracking-[-0.01em]">Crypto market</span>
            ) : null}
            {item.kind === "take" ? <Stance direction={item.direction} /> : sided ? <Side direction={item.direction as "long" | "short"} leverage={item.leverage} /> : null}
            {item.outcome === "hit" ? <Pill tone="up">Hit</Pill> : item.outcome === "miss" ? <Pill tone="down">Miss</Pill> : item.outcome === "waiting" ? <Pill tone="warn">Waiting</Pill> : null}
            {nested ? <span className={`min-w-0 flex-1 truncate text-[13.5px] text-muted transition-opacity duration-300 ${open ? "opacity-0" : "opacity-100"}`}>{item.headline ?? item.thesis}</span> : null}
          </div>
          {nested ? null : (
            <div className="expand" data-open={!open}>
              <div>
          {hl ? (
            <p className="num mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[13.5px] leading-5 text-muted" title="Position size · entry price → current price">
              {item.sizeUsd ? <span className="font-medium text-fg">{compactUsd(item.sizeUsd)}</span> : null}
              {item.sizeUsd && item.entry !== null ? <span className="text-faint">·</span> : null}
              {item.entry !== null ? (
                <span>
                  {price(item.entry)}
                  {item.now !== null ? <span className="text-faint"> → </span> : null}
                  {item.now !== null ? <span className="text-fg/85">{price(item.now)}</span> : null}
                </span>
              ) : null}
            </p>
          ) : (
            <p className="mt-1.5 line-clamp-2 text-[14px] leading-5 text-fg/90">{item.headline ?? item.thesis}</p>
          )}
              </div>
            </div>
          )}
        </div>
        {/* Same order on every row: chart (calls only, since only calls are scored), figure, chevron. */}
        <div className={`flex shrink-0 items-center gap-3 ${nested ? "" : "self-center"}`}>
          <span className={`hidden w-[80px] transition-opacity duration-500 ease-out-soft @[440px]:block ${open ? "opacity-0" : "opacity-100"}`}>
            {item.kind === "call" && hasTrack ? <SinceCallChart data={item.track} entry={base!} direction={scored ? (item.direction as "long" | "short") : "neutral"} width={80} height={28} /> : null}
          </span>
          <Figure value={figure} className={figureTone(figure, item)} hidden={open && !nested} wideOnly={!nested} />
          {fixed ? null : <Chevron open={open} />}
        </div>
      </button>
      <div className="expand" data-open={open}>
        <div>{built ? <Opened item={item} now={now} nested={nested} bare={bare} flush={!!own} /> : null}</div>
      </div>
    </article>
  );
}
