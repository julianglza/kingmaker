"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { compactUsd, pct, tone } from "@/lib/format";
import type { HoldingLine, HoldingsBoard } from "@/lib/holdings-board";
import { openSignIn } from "../account/open";
import { AnimatedNumber } from "../animated-number";
import { StoryKindIcon } from "../story-kind";
import { AssetIcon, Empty, Skeleton } from "../ui";
import { openCall } from "./feed-row";
import { Frame, type ModuleDef } from "./frame";
import { useModule } from "./use-module";

// ── Shared ───────────────────────────────────────────────────────────────────

/** False on the first frame and true after, so bars can grow from nothing. */
function useGrown(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return grown;
}
const GROW = "transition-[flex-grow,opacity] duration-700 ease-out-soft";

/** The width of an element, kept current. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Long against short, as one thin bar. */
function Meter({ long, short, className = "h-1" }: { long: number; short: number; className?: string }) {
  return (
    <span className={`flex gap-px overflow-hidden rounded-full bg-hover ${className}`}>
      {long > 0 ? <span className="grow-in bg-up" style={{ flexGrow: long }} /> : null}
      {short > 0 ? <span className="grow-in bg-down" style={{ flexGrow: short }} /> : null}
    </span>
  );
}

interface Piece {
  key: string;
  node: ReactNode;
  /** Space above it, in pixels. */
  gap: number;
  /** A shorter form, shown in its place (and as the last piece) when the full one does not fit. */
  short?: ReactNode;
}

/**
 * A column that shows its pieces in order for as long as each still fits whole, so nothing is cut
 * off mid-sentence at any size. An invisible copy of every piece, at the same width, gives their
 * heights; it is measured again whenever the column or the copy changes size.
 */
function FitStack({ head, pieces }: { head?: ReactNode; pieces: Piece[] }) {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ count: number; short: boolean }>({ count: 0, short: false });
  const keys = pieces.map((p) => `${p.key}:${p.gap}`).join();

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      let left = el.clientHeight - (top.current?.offsetHeight ?? 0);
      let n = 0;
      let short = false;
      const height = (key: string) => shadow.current?.querySelector<HTMLElement>(`[data-piece="${key}"]`)?.offsetHeight ?? 0;
      for (const p of pieces) {
        const h = height(p.key) + p.gap;
        if (h > left) {
          if (p.short && height(`${p.key}-short`) + p.gap <= left) {
            n++;
            short = true;
          }
          break;
        }
        left -= h;
        n++;
      }
      setFit((f) => (f.count === n && f.short === short ? f : { count: n, short }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (shadow.current) observer.observe(shadow.current);
    return () => observer.disconnect();
    // The pieces are re-read from the copy on every measure; only their list decides when to start over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  return (
    <div ref={box} className="relative h-full min-h-0 overflow-hidden">
      {head ? <div ref={top}>{head}</div> : null}
      {pieces.slice(0, fit.count).map((p, i) => (
        <div key={p.key} className="settle" style={{ paddingTop: p.gap, animationDelay: `${i * 35}ms` }}>
          {fit.short && i === fit.count - 1 ? p.short : p.node}
        </div>
      ))}
      <div ref={shadow} aria-hidden className="pointer-events-none invisible absolute inset-x-0 top-0">
        {pieces.map((p) => (
          <div key={p.key}>
            <div data-piece={p.key}>{p.node}</div>
            {p.short ? <div data-piece={`${p.key}-short`}>{p.short}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Brief ────────────────────────────────────────────────────────────────────

interface BriefGist {
  date: string;
  headline: string | null;
  bullets: string[];
  /** Briefs before v3: one paragraph instead of the three lines. */
  summary: string;
  pulse: { longs: number; shorts: number; moneyLong: number; moneyShort: number } | null;
  stories: { title: string; kind: "split" | "consensus" | "theme"; asset: string | null; card: string; longs: number; shorts: number }[];
  holdings: { line: string; tokens: { symbol: string; change24h: number | null; longs: number; shorts: number }[] } | null;
}

const share = (a: number, b: number) => (a + b > 0 ? Math.round((Math.max(a, b) / (a + b)) * 100) : null);

function PulseRow({ label, long, short, title }: { label: string; long: number; short: number; title: string }) {
  const s = share(long, short);
  return (
    <div className="mt-1.5 grid grid-cols-[52px_minmax(0,1fr)_66px] items-center gap-2.5 text-[12px]" title={title}>
      <span className="text-fg/80">{label}</span>
      <Meter long={long} short={short} />
      <span className={`num text-right ${s === null || long === short ? "text-muted" : long > short ? "text-up" : "text-down"}`}>
        {s === null ? "none" : long === short ? "even" : `${s}% ${long > short ? "long" : "short"}`}
      </span>
    </div>
  );
}

/** What sources say against what tracked money does, in two bars and a verdict. */
function Pulse({ p }: { p: NonNullable<BriefGist["pulse"]> }) {
  const even = p.longs === p.shorts;
  const agree = !even && p.longs > p.shorts === p.moneyLong >= p.moneyShort;
  return (
    <div>
      <p className="flex items-baseline justify-between text-[11.5px]">
        <span className="text-faint">Talk vs money</span>
        <span className={even || agree ? "text-muted" : "font-medium text-warn"}>{even ? "talk is split" : agree ? "agree" : "disagree"}</span>
      </p>
      <PulseRow label="Sources" long={p.longs} short={p.shorts} title={`${p.longs} long calls, ${p.shorts} short`} />
      <PulseRow label="Money" long={p.moneyLong} short={p.moneyShort} title={`Tracked wallets: ${compactUsd(p.moneyLong)} long, ${compactUsd(p.moneyShort)} short`} />
    </div>
  );
}

/** Talk against money in one line, for a brief with room for little more than its headline. */
function PulseLine({ p }: { p: NonNullable<BriefGist["pulse"]> }) {
  const side = (long: number, short: number) => {
    const s = share(long, short);
    return s === null ? <span className="text-faint">none</span> : long === short ? <span className="text-muted">even</span> : <span className={long > short ? "text-up" : "text-down"}>{`${s}% ${long > short ? "long" : "short"}`}</span>;
  };
  // The two colours already say whether talk and money agree; one line, never wrapped.
  return (
    <p className="num flex items-baseline gap-x-1.5 overflow-hidden whitespace-nowrap text-[12px] leading-[18px]">
      <span className="text-faint">Talk</span>
      {side(p.longs, p.shorts)}
      <span className="text-faint">· Money</span>
      {side(p.moneyLong, p.moneyShort)}
    </p>
  );
}

function Bullet({ text }: { text: string }) {
  return (
    <p className="flex gap-2.5 text-[13px] leading-5 text-fg/90">
      <span className="mt-[8px] h-1 w-1 shrink-0 rounded-full bg-accent" />
      <span>{text}</span>
    </p>
  );
}

function Story({ s, label }: { s: BriefGist["stories"][number]; label: boolean }) {
  const lean = s.longs === s.shorts ? null : s.longs > s.shorts ? "long" : "short";
  return (
    <div>
      {label ? <p className="label mb-2">Stories</p> : null}
      <div className="flex gap-2.5">
        <span className="mt-[3px]">
          <StoryKindIcon kind={s.kind} lean={lean} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-start gap-3">
            <span className="min-w-0 flex-1 text-[13px] font-medium leading-5">{s.title}</span>
            {s.longs + s.shorts > 0 ? (
              <span className="mt-2 w-8 shrink-0" title={`${s.longs} long, ${s.shorts} short`}>
                <Meter long={s.longs} short={s.shorts} />
              </span>
            ) : null}
          </p>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-muted">{s.card}</p>
        </div>
      </div>
    </div>
  );
}

function BriefHoldings({ h }: { h: NonNullable<BriefGist["holdings"]> }) {
  return (
    <div>
      <p className="label">Your holdings</p>
      <p className="mt-1 text-[13px] leading-5 text-fg/90">{h.line}</p>
      {h.tokens.length > 0 ? (
        <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
          {h.tokens.map((t) => (
            <span key={t.symbol} className="inline-flex items-baseline gap-1.5">
              <span className="font-medium">{t.symbol}</span>
              {t.change24h !== null ? <span className={`num ${tone(t.change24h)}`}>{pct(t.change24h)}</span> : null}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The brief, fitted to the module. The headline always shows.
 * One column holds all of it and scrolls: the three points, your holdings and every story. Wide
 * enough for two, each column shows its pieces while they fit whole: the read (points, holdings)
 * goes left under the headline and the picture (talk against money, stories) goes right.
 */
function BriefBody({ data }: { data: BriefGist }) {
  const [ref, width] = useWidth<HTMLAnchorElement>();
  const wide = width >= 560;
  const pulse: Piece[] = data.pulse ? [{ key: "pulse", node: <Pulse p={data.pulse} />, short: <PulseLine p={data.pulse} />, gap: 10 }] : [];
  const points: Piece[] = data.bullets.length
    ? data.bullets.map((b, i) => ({ key: `b${i}`, node: <Bullet text={b} />, gap: i === 0 ? 12 : 6 }))
    : data.summary
      ? [{ key: "summary", node: <p className="line-clamp-5 text-[13px] leading-5 text-muted">{data.summary}</p>, gap: 10 }]
      : [];
  const holdings: Piece[] = data.holdings ? [{ key: "holdings", node: <BriefHoldings h={data.holdings} />, gap: 16 }] : [];
  const stories: Piece[] = data.stories.map((s, i) => ({ key: `s${i}`, node: <Story s={s} label={i === 0} />, gap: i === 0 ? 16 : 10 }));
  const headline = <p className={`font-semibold tracking-[-0.01em] ${wide ? "text-[17px] leading-[23px]" : "text-[15px] leading-5"}`}>{data.headline}</p>;

  return (
    <Link ref={ref} href="/research" className={`row block px-4 pb-3.5 pt-1 ${wide ? "h-full" : "min-h-full"}`}>
      {width === 0 ? null : wide ? (
        <div className="grid h-full grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-7">
          <FitStack head={headline} pieces={[...points, ...holdings]} />
          <FitStack pieces={[...pulse.map((p) => ({ ...p, gap: 2 })), ...stories.map((s, i) => (i === 0 && !pulse.length ? { ...s, gap: 2 } : s))]} />
        </div>
      ) : (
        // One column holds the whole brief, every story included, and the module scrolls.
        <div>
          {headline}
          {[...points, ...holdings, ...stories].map((p, i) => (
            <div key={p.key} className="settle" style={{ paddingTop: p.gap, animationDelay: `${Math.min(i, 10) * 35}ms` }}>
              {p.node}
            </div>
          ))}
        </div>
      )}
    </Link>
  );
}

/** Today's brief, fitted to the module: the headline at the smallest, the whole front page when there is room. */
function Brief() {
  const { data, loading, failed } = useModule<BriefGist | null>("brief", {}, 600);
  const day = data ? new Date(`${data.date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : null;
  return (
    <Frame failed={failed} id="brief" title="Brief" href="/research" controls={day ? <span className="num text-[12.5px] text-faint">{day}</span> : null}>
      {loading ? <Skeleton rows={7} shape="text" /> : !data ? <Empty title="No brief yet">One is written each day from the last 24 hours of your feed.</Empty> : <BriefBody data={data} />}
    </Frame>
  );
}

// ── Holdings ─────────────────────────────────────────────────────────────────

const CHAIN: Record<string, string> = { solana: "Solana", ethereum: "Ethereum", base: "Base", arbitrum: "Arbitrum", optimism: "Optimism", bsc: "BNB Chain" };
const signedUsd = (n: number) => `${n >= 0 ? "+" : "−"}${compactUsd(Math.abs(n))}`;
const sharePct = (n: number) => (n >= 0.995 ? "100%" : n >= 0.1 ? `${Math.round(n * 100)}%` : `${(n * 100).toFixed(1)}%`);

/** Where the feed leans on a holding, in a few characters: the tightest form of the lean column. */
function leanText(t: HoldingLine): string | null {
  if (t.longs + t.shorts > 0) return `${t.longs}L · ${t.shorts}S`;
  if (t.takes > 0) return `${t.takes} take${t.takes === 1 ? "" : "s"}`;
  return null;
}

function Lean({ t }: { t: HoldingLine }) {
  if (t.longs + t.shorts === 0) return <span className="text-[11px] text-faint">{t.takes > 0 ? `${t.takes} take${t.takes === 1 ? "" : "s"}` : "quiet"}</span>;
  return (
    <span className="block">
      <Meter long={t.longs} short={t.shorts} />
      <span className="num mt-1 block whitespace-nowrap text-[10.5px] leading-none text-faint">
        <span className="text-up">{t.longs} long</span> · <span className="text-down">{t.shorts} short</span>
      </span>
    </span>
  );
}

/** What is known about one holding, unfolded under its row. */
function HoldingDetail({ t }: { t: HoldingLine }) {
  const facts: string[] = [];
  if (t.longs + t.shorts + t.takes > 0) facts.push(`Sources, 14 days: ${[t.longs && `${t.longs} long`, t.shorts && `${t.shorts} short`, t.takes && `${t.takes} take${t.takes === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}`);
  if (t.moneyLong + t.moneyShort > 0) facts.push(`Tracked money: ${[t.moneyLong && `${compactUsd(t.moneyLong)} long`, t.moneyShort && `${compactUsd(t.moneyShort)} short`].filter(Boolean).join(" · ")}`);
  const first = t.ids[0];
  return (
    <div className="px-4 pb-3 pl-[50px]">
      {t.note ? <p className="text-[12.5px] leading-[18px] text-fg/85">{t.note}</p> : null}
      {facts.length ? (
        <ul className={`space-y-0.5 text-[11.5px] text-muted ${t.note ? "mt-1.5" : ""}`}>
          {facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      ) : !t.note ? (
        <p className="text-[12px] text-faint">Nobody in your feed has said anything on it in two weeks.</p>
      ) : null}
      <p className="mt-2 flex gap-3 text-[12px]">
        {first ? (
          <button type="button" onClick={() => (document.getElementById("module-feed") ? openCall(first) : t.coin && window.location.assign(`/coin/${t.coin}`))} className="tap font-medium text-accent hover:opacity-80">
            Open the call
          </button>
        ) : null}
        {t.coin ? (
          <Link href={`/coin/${t.coin}`} className="tap text-muted hover:text-fg">
            {t.name ?? t.symbol} page →
          </Link>
        ) : null}
      </p>
    </div>
  );
}

function HoldingRow({ t, i, open, onToggle }: { t: HoldingLine; i: number; open: boolean; onToggle: () => void }) {
  const lean = leanText(t);
  const chains = t.chains.map((c) => CHAIN[c] ?? c).join(", ");
  return (
    <li className="stagger border-t border-line" style={{ "--i": i } as CSSProperties}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`row grid w-full grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 text-left @[360px]:grid-cols-[22px_minmax(0,1fr)_118px_auto] @[620px]:grid-cols-[22px_150px_minmax(0,1fr)_118px_auto] @[620px]:gap-4 ${open ? "bg-hover" : ""}`}
      >
        <AssetIcon src={t.image} symbol={t.symbol} size={22} />
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] font-semibold leading-5">{t.symbol}</span>
          <span className="block truncate text-[11px] leading-4 text-faint">
            {sharePct(t.share)}
            {chains ? ` · ${chains}` : ""}
            {lean ? <span className="@[360px]:hidden"> · {lean}</span> : null}
          </span>
        </span>
        {/* Wide enough, the day's note on it (or where tracked money sits) fills the middle. */}
        <span className={`hidden truncate text-[12px] text-muted transition-opacity duration-300 @[620px]:block ${open ? "opacity-0" : ""}`}>
          {t.note ?? (t.moneyLong + t.moneyShort > 0 ? `Tracked money: ${[t.moneyLong && `${compactUsd(t.moneyLong)} long`, t.moneyShort && `${compactUsd(t.moneyShort)} short`].filter(Boolean).join(" · ")}` : "")}
        </span>
        <span className="hidden @[360px]:block">
          <Lean t={t} />
        </span>
        <span className="text-right">
          <span className="num block text-[13.5px] font-medium leading-5">{compactUsd(t.valueUsd)}</span>
          <span className={`num block text-[11px] leading-4 ${tone(t.change24h)}`}>{pct(t.change24h)}</span>
        </span>
      </button>
      <div className="expand" data-open={open}>
        <div>{open ? <HoldingDetail t={t} /> : null}</div>
      </div>
    </li>
  );
}

/**
 * Everything the person holds across their saved wallets, merged by coin: the total and how it
 * moved today, how it is split, and for each coin where sources and tracked money lean. A row
 * unfolds into today's note on it from the brief and links to the call and the coin.
 */
function HoldingsModule() {
  const { data, loading, failed } = useModule<HoldingsBoard>("holdings", {}, 300);
  const grown = useGrown();
  const [open, setOpen] = useState<string | null>(null);

  const body = () => {
    if (loading || !data) return <Skeleton rows={5} height={44} shape="list" />;
    if (!data.canSave)
      return (
        <div className="grid h-full min-h-[140px] place-items-center px-6 text-center">
          <div>
            <p className="text-[14px] font-medium">Your holdings, against your feed</p>
            <p className="mx-auto mt-1 max-w-xs text-[12.5px] leading-relaxed text-muted">Sign in and add a Solana or EVM wallet to see what you hold and where your sources lean on it.</p>
            <button type="button" onClick={() => openSignIn()} className="tap mt-3 h-8 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90">
              Sign in
            </button>
          </div>
        </div>
      );
    if (data.wallets === 0)
      return (
        <div className="grid h-full min-h-[140px] place-items-center px-6 text-center">
          <div>
            <p className="text-[14px] font-medium">No wallet yet</p>
            <p className="mx-auto mt-1 max-w-xs text-[12.5px] leading-relaxed text-muted">Add a Solana or EVM address on your profile. Only public balances are read.</p>
            <Link href="/profile" className="tap mt-3 inline-flex h-8 items-center rounded-lg border border-line px-3.5 text-[12.5px] font-medium hover:border-line-strong">
              Add a wallet
            </Link>
          </div>
        </div>
      );
    if (data.tokens.length === 0 && data.stablesUsd < 1)
      return <Empty title="Nothing held">{data.failed ? "Your wallet couldn't be read just now. Try again in a minute." : "Your wallets hold no priced tokens."}</Empty>;

    const total = data.totalUsd;
    const changePct = data.change24hUsd !== null && total - data.change24hUsd > 0 ? (data.change24hUsd / (total - data.change24hUsd)) * 100 : null;
    const segments = [
      ...data.tokens.slice(0, 8).map((t, i) => ({ key: t.key, value: t.valueUsd, className: "bg-accent", opacity: 1 - i * 0.1, label: `${t.symbol} ${sharePct(t.share)}` })),
      ...(data.stablesUsd >= 1 ? [{ key: "stables", value: data.stablesUsd, className: "bg-muted", opacity: 0.45, label: `Stablecoins ${sharePct(data.stablesUsd / total)}` }] : []),
    ];
    const rest = total - segments.reduce((n, s) => n + s.value, 0);
    return (
      <>
        <div className="px-4 pb-3 pt-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <AnimatedNumber value={total} format={compactUsd} className="num text-[24px] leading-none tracking-[-0.02em]" />
            {data.change24hUsd !== null ? (
              <span className={`num text-[12.5px] ${tone(data.change24hUsd)}`}>
                {signedUsd(data.change24hUsd)}
                {changePct !== null ? ` · ${pct(changePct)}` : ""} <span className="text-faint">24h</span>
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-[11.5px] text-faint">
            {data.wallets} wallet{data.wallets === 1 ? "" : "s"}
            {data.failed ? <span className="text-warn"> · {data.failed} couldn&apos;t be read</span> : null}
            {data.failedNetworks?.length ? <span className="text-warn"> · without {data.failedNetworks.join(", ")}</span> : null}
          </p>
          {/* How the portfolio splits: one segment per holding, stablecoins in grey. */}
          <div className="mt-2.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-hover">
            {segments.map((s) => (
              <span key={s.key} title={s.label} className={`${s.className} ${GROW}`} style={{ flexGrow: grown ? Math.max(total * 0.004, s.value) : 0.001, opacity: s.opacity }} />
            ))}
            {rest > total * 0.004 ? <span className={`bg-faint/40 ${GROW}`} style={{ flexGrow: grown ? rest : 0.001 }} /> : null}
          </div>
          {data.line ? <p className="mt-3 line-clamp-2 text-[12.5px] leading-[18px] text-muted">{data.line}</p> : null}
        </div>
        <ul>
          {data.tokens.map((t, i) => (
            <HoldingRow key={t.key} t={t} i={i} open={open === t.key} onToggle={() => setOpen((o) => (o === t.key ? null : t.key))} />
          ))}
          {data.stablesUsd >= 1 ? (
            <li className="stagger flex items-center gap-3 border-t border-line px-4 py-2.5" style={{ "--i": data.tokens.length } as CSSProperties}>
              <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-raised text-[11px] text-muted">$</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium leading-5 text-fg/85">Stablecoins</span>
                <span className="block text-[11px] leading-4 text-faint">{sharePct(data.stablesUsd / total)}</span>
              </span>
              <span className="num text-[13.5px] font-medium">{compactUsd(data.stablesUsd)}</span>
            </li>
          ) : null}
          {data.small.count > 0 ? (
            <li className="stagger flex items-center justify-between border-t border-line px-4 py-2.5 text-[12px] text-faint" style={{ "--i": data.tokens.length + 1 } as CSSProperties}>
              <span>
                {data.small.count} small holding{data.small.count === 1 ? "" : "s"}
              </span>
              <span className="num">{compactUsd(data.small.usd)}</span>
            </li>
          ) : null}
        </ul>
      </>
    );
  };

  return (
    <Frame failed={failed} id="holdings" title="Holdings" href="/profile">
      {body()}
    </Frame>
  );
}

export const PERSONAL_MODULES: Record<string, ModuleDef> = {
  brief: { title: "Brief", about: "Today's headline, talk against money, the stories and your holdings", component: Brief, w: 3, h: 7, minW: 3, minH: 5 },
  holdings: { title: "Holdings", about: "Everything your wallets hold, set against what your sources say", component: HoldingsModule, w: 3, h: 10, minW: 2, minH: 5 },
};
