"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Sheet } from "@/components/account/sheet";
import { FeedRow } from "@/components/home/feed-row";
import { useNow } from "@/components/home/frame";
import { AssetIcon, Avatar } from "@/components/ui";
import { compactUsd, pct, tone } from "@/lib/format";
import type { FeedItem } from "@/lib/types";
import { ask, CallSheet } from "./parts";
import { StoryKindIcon } from "@/components/story-kind";

/** A price line that fills its box and is revealed left to right, like time passing. */
export function FluidLine({ data, className = "h-7", up }: { data: number[]; className?: string; up?: boolean }) {
  if (data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const points = data.map((v, i) => `${((i / (data.length - 1)) * 100).toFixed(2)},${(28 - ((v - min) / span) * 26).toFixed(2)}`).join(" ");
  const rising = up ?? data[data.length - 1]! >= data[0]!;
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className={`reveal-x block w-full overflow-visible ${className}`} aria-hidden>
      <polyline points={points} fill="none" stroke={rising ? "var(--up)" : "var(--down)"} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ── Days ───────────────────────────────────────────────────────────────────────────────────────

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const short = (d: string) => utc(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Today, the arrows to step a day, and a calendar for anything further back. The calendar marks the
 * days that have a brief and only those can be picked. The left and right keys step too. The next
 * and previous days are fetched ahead, the brief slides in from the side its day lies on, and it
 * dims while a day that was not fetched yet is loading.
 */
export function DayNav({ days, current }: { days: string[]; current: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const today = iso(new Date());
  const index = Math.max(0, days.indexOf(current));
  const has = useMemo(() => new Set(days), [days]);
  const [month, setMonth] = useState(() => current.slice(0, 7));
  const [monthDir, setMonthDir] = useState<"next" | "prev" | null>(null);

  const href = useCallback(
    (date: string) => {
      const next = new URLSearchParams(params.toString());
      if (date === days[0]) next.delete("day");
      else next.set("day", date);
      return `/research${next.size ? `?${next}` : ""}`;
    },
    [params, days],
  );

  const go = useCallback(
    (date: string) => {
      setOpen(false);
      if (date === current || !has.has(date)) return;
      document.documentElement.dataset.dayDir = date < current ? "prev" : "next";
      start(() => router.push(href(date), { scroll: false }));
    },
    [current, has, href, router],
  );

  useEffect(() => {
    document.documentElement.toggleAttribute("data-day-pending", pending);
  }, [pending]);
  useEffect(() => {
    const t = setTimeout(() => delete document.documentElement.dataset.dayDir, 600);
    setMonth(current.slice(0, 7));
    return () => clearTimeout(t);
  }, [current]);
  useEffect(() => {
    for (const d of [days[index - 1], days[index + 1]]) if (d) router.prefetch(href(d));
  }, [index, days, href, router]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft" && days[index + 1]) go(days[index + 1]!);
      if (e.key === "ArrowRight" && days[index - 1]) go(days[index - 1]!);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [days, index, go]);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  // The month grid, Monday first.
  const first = utc(`${month}-01`);
  const lead = (first.getUTCDay() + 6) % 7;
  const daysIn = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = [...Array.from({ length: lead }, () => null), ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  const shift = (by: number) => {
    const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + by, 1));
    setMonthDir(by > 0 ? "next" : "prev");
    setMonth(iso(d).slice(0, 7));
  };
  const oldest = days[days.length - 1] ?? current;
  const label = current === today ? "Today" : short(current);

  const arrow = (dir: "back" | "fwd") => {
    const target = dir === "back" ? days[index + 1] : days[index - 1];
    return (
      <button type="button" onClick={() => target && go(target)} disabled={!target} aria-label={dir === "back" ? "Previous brief" : "Next brief"} title={dir === "back" ? "Previous brief (←)" : "Next brief (→)"} className="tap grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg disabled:opacity-25">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={dir === "back" ? "M10 3.5L5.5 8l4.5 4.5" : "M6 3.5L10.5 8 6 12.5"} /></svg>
      </button>
    );
  };

  return (
    <div ref={box} className="relative flex items-center gap-0.5">
      {arrow("back")}
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" className={`tap flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium hover:bg-raised ${open ? "bg-raised" : ""}`}>
        <span key={label} className="settle num">{label}</span>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-faint" aria-hidden><rect x="2.5" y="3.5" width="11" height="10" rx="2" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></svg>
      </button>
      {arrow("fwd")}
      {open ? (
        <div role="dialog" aria-label="Pick a day" className="pop panel floating absolute right-0 top-9 z-30 w-[264px] p-3 shadow-[0_20px_60px_-12px_rgb(0_0_0/0.7)]">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => shift(-1)} disabled={`${month}-01` <= oldest.slice(0, 7) + "-01"} aria-label="Previous month" className="tap grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg disabled:opacity-25">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 3.5L5.5 8l4.5 4.5" /></svg>
            </button>
            <span key={month} className={`text-[12.5px] font-medium ${monthDir === "next" ? "month-next" : monthDir === "prev" ? "month-prev" : ""}`}>
              {first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
            </span>
            <button type="button" onClick={() => shift(1)} disabled={month >= today.slice(0, 7)} aria-label="Next month" className="tap grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg disabled:opacity-25">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3.5L10.5 8 6 12.5" /></svg>
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {WEEKDAYS.map((w, i) => (
              <span key={i} className="pb-1 text-[10.5px] text-faint">{w}</span>
            ))}
          </div>
          <div key={month} className={`grid grid-cols-7 gap-0.5 ${monthDir === "next" ? "month-next" : monthDir === "prev" ? "month-prev" : ""}`}>
            {cells.map((d, i) => {
              if (!d) return <span key={`e${i}`} />;
              const available = has.has(d);
              const selected = d === current;
              return (
                <button
                  key={d}
                  type="button"
                  disabled={!available}
                  onClick={() => go(d)}
                  aria-pressed={selected}
                  aria-label={`${short(d)}${available ? "" : ", no brief"}`}
                  className={`num relative grid h-8 place-items-center rounded-lg text-[12px] transition-[background-color,color,transform] duration-200 ease-out-soft ${
                    selected ? "bg-fg font-medium text-bg" : available ? "text-fg hover:bg-raised active:scale-95" : "cursor-default text-faint/50"
                  } ${d === today && !selected ? "ring-1 ring-line-strong" : ""}`}
                >
                  {Number(d.slice(8))}
                  {available && !selected ? <span className="absolute bottom-1 h-[3px] w-[3px] rounded-full bg-accent" /> : null}
                </button>
              );
            })}
          </div>
          <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2.5 text-[11.5px]">
            <span className="text-faint">{days.length} brief{days.length === 1 ? "" : "s"}</span>
            {days[0] && days[0] !== current ? (
              <button type="button" onClick={() => go(days[0]!)} className="tap rounded-md px-1.5 py-0.5 text-accent hover:bg-raised">
                {days[0] === today ? "Back to today" : "Latest"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ── Stories ────────────────────────────────────────────────────────────────────────────────────

export interface StoryView {
  key: string;
  title: string;
  kind: "split" | "consensus" | "theme";
  note: string;
  /** One sentence for the card; the note carries the detail in the panel. */
  card: string;
  asset: { symbol: string; image: string | null; coin: string | null } | null;
  /** The reader holds this story's coin in a saved wallet. */
  held?: boolean;
  change24h: number | null;
  spark: number[] | null;
  longs: FeedItem[];
  shorts: FeedItem[];
  keys: FeedItem[];
}

/**
 * What kind of story it is, as a small drawn mark and a quiet word rather than a coloured pill: a
 * split is two arrows parting (green up, red down), a consensus one arrow in the side it agrees on,
 * a theme a small spark.
 */
function KindMark({ kind, lean }: { kind: StoryView["kind"]; lean: "long" | "short" | null }) {
  const label = kind === "split" ? "Split" : kind === "consensus" ? `Consensus${lean ? ` ${lean}` : ""}` : "Theme";
  return (
    <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted">
      <StoryKindIcon kind={kind} lean={lean} />
      {label}
    </span>
  );
}

/** A coin the reader holds: a small quiet tag, so the shared brief points at their own positions. */
function HeldMark() {
  return (
    <span title="You hold this in a saved wallet" className="rounded-full bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent">
      You hold
    </span>
  );
}

/** People, once each, in the order they appear. */
function unique(items: FeedItem[]): FeedItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = i.whoId || i.who;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function Faces({ items, max = 4 }: { items: FeedItem[]; max?: number }) {
  const people = unique(items);
  if (people.length === 0) return <span className="text-[11px] text-faint">none</span>;
  return (
    <span className="flex items-center">
      <span className="flex -space-x-1.5">
        {people.slice(0, max).map((i) => (
          <span key={i.id} className="rounded-full ring-2 ring-surface">
            <Avatar src={i.avatar} name={i.who} size={18} />
          </span>
        ))}
      </span>
      {people.length > max ? <span className="num ml-1 text-[11px] text-faint">+{people.length - max}</span> : null}
    </span>
  );
}

function StoryCard({ s, index, open, dimmed, onToggle }: { s: StoryView; index: number; open: boolean; dimmed: boolean; onToggle: () => void }) {
  const longs = unique(s.longs).length;
  const shorts = unique(s.shorts).length;
  const sided = longs + shorts > 0;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`story-card stagger group/story relative flex w-full min-w-0 flex-col rounded-2xl p-4 text-left transition-[background-color,box-shadow,opacity,transform] duration-300 ease-out-soft ${
        open ? "bg-raised shadow-[0_0_0_1px_var(--line-strong)]" : "bg-raised/45 hover:-translate-y-px hover:bg-raised/75"
      } ${dimmed ? "opacity-60 hover:opacity-100" : ""}`}
      style={{ "--i": index } as React.CSSProperties}
    >
      <span className="flex items-center justify-between gap-2">
        <KindMark kind={s.kind} lean={longs === shorts ? null : longs > shorts ? "long" : "short"} />
        <span className="flex items-center gap-2.5">
          {s.asset ? (
            <span className="flex items-center gap-1.5 text-[12px]">
              <AssetIcon src={s.asset.image} symbol={s.asset.symbol} size={14} />
              <span className="font-medium">{s.asset.symbol}</span>
              {s.change24h !== null ? <span className={`num ${tone(s.change24h)}`}>{pct(s.change24h)}</span> : null}
              {s.held ? <HeldMark /> : null}
            </span>
          ) : null}
          {/* The hint that a card opens: turns over when it does, and nudges on hover. */}
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className={`shrink-0 transition-transform duration-300 ease-out-soft ${open ? "rotate-180 text-fg" : "text-faint group-hover/story:translate-y-0.5 group-hover/story:text-muted"}`} aria-hidden>
            <path d="M4 6l4 4 4-4" />
          </svg>
        </span>
      </span>
      <span className="mt-3 line-clamp-2 text-balance text-[15px] font-semibold leading-snug tracking-[-0.01em]">{s.title}</span>
      <span className="mt-1.5 line-clamp-2 text-[12.5px] leading-[1.5] text-muted">{s.card}</span>
      {s.spark && s.spark.length > 1 ? (
        <span className="mt-3 block">
          <FluidLine data={s.spark} className="h-7" />
        </span>
      ) : sided ? null : (
        // No coin to chart and no sides (a theme): the space shows who is behind it instead.
        <span className="mt-3 flex min-w-0 items-center gap-2">
          <Faces items={[...s.keys, ...s.longs, ...s.shorts]} max={3} />
          <span className="truncate text-[12px] text-muted">{unique([...s.keys, ...s.longs, ...s.shorts]).map((i) => i.who).join(", ")}</span>
        </span>
      )}
      <span className="mt-auto block pt-3.5">
        {sided ? (
          <>
            <span className="flex items-center justify-between text-[11px]">
              <span className="num text-up">{longs} long</span>
              <span className="num text-down">{shorts} short</span>
            </span>
            <span className="mt-1.5 flex h-1 gap-px overflow-hidden rounded-full bg-hover">
              {longs > 0 ? <span className="grow-in bg-up" style={{ flexGrow: longs }} /> : null}
              {shorts > 0 ? <span className="grow-in bg-down" style={{ flexGrow: shorts }} /> : null}
            </span>
            <span className="mt-2 flex items-center justify-between">
              <Faces items={s.longs} />
              <Faces items={s.shorts} />
            </span>
          </>
        ) : null}
      </span>
    </button>
  );
}

/** A display name without emoji, so a list of names reads as names. */
const plainName = (who: string) => who.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim() || who;

/**
 * One side of a story: how many, a few faces, and the first names, with the rest one tap away. Each
 * person appears once (several calls or two accounts of the same name count as one); a name opens
 * that person's call in a sheet.
 */
function SideList({ items, label, tone }: { items: FeedItem[]; label: string; tone: "up" | "down" | "muted" }) {
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const close = useCallback(() => setOpenId(null), []);
  const seen = new Set<string>();
  const people = items.filter((i) => {
    const k = plainName(i.who).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const shown = all ? people : people.slice(0, 3);
  const current = people.find((i) => i.id === openId) ?? null;
  const color = tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-muted";
  return (
    <div className="min-w-0">
      <p className={`num text-[11.5px] font-medium ${color}`}>
        {people.length} {label}
      </p>
      {people.length > 0 ? (
        <>
          <span className="mt-2 flex -space-x-1.5">
            {people.slice(0, 5).map((i) => (
              <span key={i.id} className="rounded-full ring-2 ring-surface" title={plainName(i.who)}>
                <Avatar src={i.avatar} name={i.who} size={22} />
              </span>
            ))}
          </span>
          <p className="mt-2 text-[12.5px] leading-[1.6] text-muted">
            {shown.map((i, n) => (
              <span key={i.id}>
                <button type="button" onClick={() => setOpenId(i.id)} className="text-fg/85 underline decoration-transparent underline-offset-[3px] transition-[text-decoration-color,color] duration-200 hover:text-fg hover:decoration-line-strong">
                  {plainName(i.who)}
                </button>
                {i.sourceKind === "trader" && i.sizeUsd ? <span className="num text-[11px] text-faint"> {compactUsd(i.sizeUsd)}</span> : null}
                {n < shown.length - 1 ? ", " : ""}
              </span>
            ))}
            {people.length > 3 ? (
              <button type="button" onClick={() => setAll((a) => !a)} className="ml-1.5 text-faint hover:text-fg">
                {all ? "less" : `+${people.length - 3}`}
              </button>
            ) : null}
          </p>
        </>
      ) : (
        <p className="mt-2 text-[12.5px] text-faint">nobody</p>
      )}
      {current ? <CallSheet item={current} open={openId !== null} onClose={close} /> : null}
    </div>
  );
}

/** Who is on each side, as two quiet columns. A theme has no sides, so it lists who is behind it. */
function Sides({ s }: { s: StoryView }) {
  const sided = s.longs.length + s.shorts.length > 0;
  if (!sided) return <SideList items={s.keys} label="behind it" tone="muted" />;
  return (
    <div className="grid min-w-0 grid-cols-2 gap-6">
      <SideList items={s.longs} label="long" tone="up" />
      <SideList items={s.shorts} label="short" tone="down" />
    </div>
  );
}

/**
 * The open story. On top, what it is about with the two sides and one way to ask beside it; under
 * that, the key calls at full width as the feed's own rows, rising in one after another once the
 * panel has opened.
 */
function StoryDetail({ s }: { s: StoryView }) {
  const now = useNow();
  return (
    <div key={s.key} className="ask-row story-swap p-4 @[640px]:p-5">
      <div className="grid gap-x-10 gap-y-4 @[760px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="text-[16px] font-semibold leading-snug tracking-[-0.01em]">{s.title}</p>
          <p className="mt-2 text-pretty text-[14px] leading-[1.6] text-fg/85">{s.note}</p>
          {/* Asking is there when wanted, not the loudest thing in the panel. */}
          <button
            type="button"
            onClick={() => ask(`Dig into "${s.title}": lay out both sides, who has the better record, what tracked wallets are doing and what price has done.`)}
            className="ask-reveal ask-chip group/ask mt-3 inline-flex items-center gap-1.5 text-[12px] text-faint transition-colors duration-200 hover:text-accent"
          >
            Ask about this story
            <span className="transition-transform duration-300 ease-out-soft group-hover/ask:translate-x-0.5" aria-hidden>→</span>
          </button>
        </div>
        <Sides s={s} />
      </div>
      {s.keys.length > 0 ? (
        <div className="mt-5">
          <div className="-mx-4 overflow-hidden @[640px]:mx-0 @[640px]:rounded-xl @[640px]:bg-bg/50">
            {s.keys.map((item, i) => (
              <div key={item.id} className="call-rise border-t border-line first:border-t-0 [&>article]:border-b-0" style={{ animationDelay: `${160 + i * 70}ms` }}>
                <FeedRow item={item} now={now} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The panel under one row of cards. It keeps the last story while it folds shut, so it never empties mid-motion. */
function RowPanel({ story, open }: { story: StoryView | null; open: boolean }) {
  const [shown, setShown] = useState<StoryView | null>(story);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (story) setShown(story);
  }, [story]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 260);
    return () => clearTimeout(t);
  }, [open, story?.key]);
  return (
    <div ref={ref} className="expand scroll-mt-14 scroll-mb-4" data-open={open}>
      <div>
        <div className="pt-3">
          <div className="rounded-2xl bg-raised/45">{shown ? <StoryDetail s={shown} /> : null}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * The stories of the day. Cards sit in rows; opening one unfolds a panel right under its own row
 * with the story's key calls, and opening another swaps the content in place (or, for a card in
 * another row, folds one panel as the next unfolds). A row that is not full stretches its cards, so
 * an odd number never leaves a hole. On a narrow brief the cards are one swipeable row.
 */
export function StoryBoard({ stories }: { stories: StoryView[] }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  // The wrapper is a different element in the two layouts, so it is observed again whenever they swap.
  const swipeNow = width > 0 && width < 600;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, [swipeNow]);
  useEffect(() => {
    if (!openKey) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpenKey(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [openKey]);

  const toggle = (key: string) => setOpenKey((k) => (k === key ? null : key));
  const open = stories.find((s) => s.key === openKey) ?? null;
  const card = (s: StoryView, i: number) => (
    <StoryCard key={s.key} s={s} index={i} open={s.key === openKey} dimmed={openKey !== null && s.key !== openKey} onToggle={() => toggle(s.key)} />
  );

  // Narrow: one swipeable row of cards, with the panel under it.
  if (swipeNow) {
    return (
      <div ref={box} data-board="swipe">
        <div className="story-row -mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto px-5 pb-1">
          {stories.map((s, i) => (
            <div key={s.key} className="flex w-[82%] shrink-0 snap-start">
              {card(s, i)}
            </div>
          ))}
        </div>
        <RowPanel story={open} open={open !== null} />
      </div>
    );
  }

  // Wide: as many columns as fit, in rows, each with its own panel.
  const cols = width >= 1180 ? 4 : stories.length === 3 && width >= 860 ? 3 : 2;
  const rows: StoryView[][] = [];
  for (let i = 0; i < stories.length; i += cols) rows.push(stories.slice(i, i + cols));
  return (
    <div ref={box} data-board="grid" className="flex flex-col gap-3">
      {rows.map((row, r) => {
        const here = row.find((s) => s.key === openKey) ?? null;
        return (
          <div key={r}>
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}>
              {row.map((s) => card(s, stories.indexOf(s)))}
            </div>
            <RowPanel story={here} open={here !== null} />
          </div>
        );
      })}
    </div>
  );
}

// ── Money ──────────────────────────────────────────────────────────────────────────────────────

const CHANGE: Record<string, string> = { opened: "text-fg", closed: "text-muted", "added to": "text-fg", trimmed: "text-warn", held: "text-faint" };

/** What tracked wallets did with real money: one compact line each, opening the position in a sheet. */
export function Moves({ rows }: { rows: { item: FeedItem; change: string }[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const close = useCallback(() => setOpenId(null), []);
  const now = useNow();
  const current = rows.find((r) => r.item.id === openId)?.item ?? null;
  return (
    <>
      <ul className="flex flex-col">
        {rows.map(({ item, change }, i) => (
          <li key={item.id} className="stagger" style={{ "--i": i } as React.CSSProperties}>
            <button type="button" onClick={() => setOpenId(item.id)} className="row -mx-2 flex w-[calc(100%+16px)] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left">
              <Avatar src={item.avatar} name={item.who} size={20} />
              <span className="min-w-0 flex-1 truncate text-[12.5px]">
                {item.who} <span className="text-faint">·</span> <span className={item.direction === "long" ? "text-up" : item.direction === "short" ? "text-down" : ""}>{item.symbol ?? ""}</span>
              </span>
              {item.sizeUsd ? <span className="num text-[11.5px] text-muted">{compactUsd(item.sizeUsd)}</span> : null}
              {/* What happened, and how it went: the final result for a closed trade, the running one otherwise. */}
              <span className="w-[104px] shrink-0 text-right text-[11.5px] leading-tight">
                <span className={CHANGE[change] ?? "text-faint"}>{change}</span>
                {item.returnPct !== null ? <span className={`num ml-1.5 ${tone(item.returnPct)}`}>{pct(item.returnPct)}</span> : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {current ? (
        <Sheet open={openId !== null} onClose={close} label={`${current.who} on ${current.symbol ?? "the market"}`} width={620}>
          {/* A container, so the call's detail lines up under the name as it does in the feed; the sheet itself scrolls. */}
          <div className="@container pb-2 [&>article]:border-b-0">
            <FeedRow item={current} now={now} forceOpen fixed />
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

/** Calls the brief picked that no story already carries, folded away under one line; open, the same cards as a story's key calls. */
export function MoreCalls({ calls }: { calls: { item: FeedItem; why: string }[] }) {
  const [open, setOpen] = useState(false);
  const [built, setBuilt] = useState(false);
  const now = useNow();
  if (calls.length === 0) return null;
  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={() => {
          setBuilt(true);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className="tap flex items-center gap-1.5 rounded-md py-1 text-[12.5px] text-muted hover:text-fg"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={`transition-transform duration-300 ease-out-soft ${open ? "rotate-90" : ""}`} aria-hidden><path d="M6 3.5L10.5 8 6 12.5" /></svg>
        {calls.length} more call{calls.length === 1 ? "" : "s"} worth knowing
      </button>
      <div className="expand" data-open={open}>
        <div>
          {built ? (
            <div className="mt-2 overflow-hidden rounded-2xl bg-raised/45">
              {calls.map(({ item, why }, i) => (
                <div key={item.id} className={`${open ? "call-rise" : ""} border-t border-line first:border-t-0`} style={{ animationDelay: `${120 + i * 70}ms` }}>
                  <p className="flex gap-2.5 px-4 pt-3 text-[12.5px] leading-5 text-muted @[520px]:pl-[70px]">
                    <span className="num text-accent">{i + 1}</span>
                    {why}
                  </p>
                  <div className="[&>article]:border-b-0">
                    <FeedRow item={item} now={now} />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
