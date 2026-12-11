"use client";

import { useCallback, useEffect, useState } from "react";
import { Sheet } from "@/components/account/sheet";
import { AnimatedNumber } from "@/components/animated-number";
import { FeedRow } from "@/components/home/feed-row";
import { useNow } from "@/components/home/frame";
import { AssetIcon, Avatar } from "@/components/ui";
import { compactUsd, pct, tone } from "@/lib/format";
import type { HoldingsBrief } from "@/lib/brief-holdings";
import type { FeedItem } from "@/lib/types";

/** A whole number that counts up when it first appears. */
export function Count({ value }: { value: number }) {
  return <AnimatedNumber value={value} format={(n) => String(Math.round(n))} />;
}

/** Hands a question to the research chat, wherever it is on the page (and brings it into view on phones). */
export function ask(question: string) {
  window.dispatchEvent(new CustomEvent("research:ask", { detail: question }));
}

/**
 * The one way to ask about an item: a small icon in its corner that fades in when the item is
 * hovered or focused (always visible on touch screens, which cannot hover). The same mark on every
 * item, so it reads as "this can be asked about" without a labelled button repeated everywhere.
 */
export function AskHint({ question, className = "" }: { question: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ask(question);
      }}
      title="Ask about this"
      aria-label={`Ask: ${question}`}
      className={`ask-reveal ask-chip tap grid h-6 w-6 shrink-0 place-items-center rounded-md text-faint hover:bg-raised hover:text-accent ${className}`}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M2.5 4.5a2 2 0 012-2h7a2 2 0 012 2v5a2 2 0 01-2 2H7l-3 2.5v-2.5a2 2 0 01-1.5-2z" />
        <path d="M6 6.5h4M6 8.5h2.5" />
      </svg>
    </button>
  );
}

const side = (d: FeedItem["direction"]) => (d === "long" ? "long" : d === "short" ? "short" : "take on");

/** One call in the feed, opened in a sheet right here, exactly as the feed shows it. */
export function CallSheet({ item, open, onClose }: { item: FeedItem; open: boolean; onClose: () => void }) {
  const now = useNow();
  return (
    <Sheet open={open} onClose={onClose} label={`${item.who} on ${item.symbol ?? "the market"}`} width={620}>
      {/* A container, so the call's detail lines up under the name as it does in the feed; the sheet itself scrolls. */}
      <div className="@container pb-2 [&>article]:border-b-0">
        <FeedRow item={item} now={now} forceOpen fixed />
      </div>
    </Sheet>
  );
}

/**
 * The people behind a side, a theme or a position, as one readable line: a small stack of faces and
 * their names. Each name opens that person's call in a sheet.
 */
export function People({ items, label, tone }: { items: FeedItem[]; label?: string; tone?: "up" | "down" }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const close = useCallback(() => setOpenId(null), []);
  if (items.length === 0) return null;
  const current = items.find((i) => i.id === openId) ?? null;
  // One name per person: several calls from the same person show as a count, and the name opens the first.
  const people = [...items.reduce((m, i) => {
    const key = i.whoId || i.who;
    const g = m.get(key);
    if (g) g.count++;
    else m.set(key, { item: i, count: 1 });
    return m;
  }, new Map<string, { item: FeedItem; count: number }>()).values()];
  return (
    // Label, faces and names on a grid, so names that wrap stay lined up under each other.
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5">
      <span className="flex items-center gap-2.5">
        {label ? <span className={`w-9 shrink-0 text-[11.5px] font-medium leading-5 ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-muted"}`}>{label}</span> : null}
        <span className="flex shrink-0 -space-x-1.5">
          {people.slice(0, 4).map(({ item: i }) => (
            <span key={i.id} className="rounded-full ring-2 ring-surface">
              <Avatar src={i.avatar} name={i.who} size={20} />
            </span>
          ))}
        </span>
      </span>
      <p className="min-w-0 text-[13px] leading-5 text-muted">
        {people.map(({ item: i, count }, n) => (
          <span key={i.id}>
            <button type="button" onClick={() => setOpenId(i.id)} className="text-fg/90 underline decoration-transparent underline-offset-[3px] transition-[text-decoration-color,color] duration-200 hover:text-fg hover:decoration-line-strong">
              {i.who}
            </button>
            {count > 1 ? <span className="num text-faint"> ×{count}</span> : null}
            {i.sourceKind === "trader" && i.sizeUsd ? <span className="num text-faint"> {compactUsd(i.sizeUsd)}</span> : null}
            {n < people.length - 1 ? ", " : ""}
          </span>
        ))}
      </p>
      {current ? <CallSheet item={current} open={openId !== null} onClose={close} /> : null}
    </div>
  );
}

/**
 * The calls the brief singled out: the feed's own rows, opening in place exactly as they do there,
 * each with the brief's line on why it matters today above it.
 */
export function CallRows({ calls }: { calls: { item: FeedItem; why: string }[] }) {
  const now = useNow();
  return (
    <div>
      {calls.map(({ item, why }, index) => (
        <div key={item.id} className="ask-row stagger border-t border-line" style={{ "--i": index } as React.CSSProperties}>
          <div className="flex items-start gap-3 px-4 pt-3 @[520px]:pl-[70px]">
            <span className="num mt-px shrink-0 text-[11.5px] text-accent">{index + 1}</span>
            <p className="min-w-0 flex-1 text-[13px] leading-5 text-muted">{why}</p>
            <AskHint question={`Tell me more about ${item.who}'s ${side(item.direction)} ${item.symbol ?? ""}: the reasoning, their record, and what price has done since.`} />
          </div>
          {/* The feed's row draws its own divider; here the wrapper's top line separates calls. */}
          <div className="[&>article]:border-b-0">
            <FeedRow item={item} now={now} />
          </div>
        </div>
      ))}
    </div>
  );
}

function useGrown() {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const f = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(f);
  }, []);
  return grown;
}

const CHAIN: Record<string, string> = { solana: "Solana", ethereum: "Ethereum", base: "Base", arbitrum: "Arbitrum", optimism: "Optimism", bsc: "BNB Chain" };
const ago = (iso: string) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return min < 1 ? "just now" : min < 60 ? `${min}m ago` : `${Math.round(min / 60)}h ago`;
};

/**
 * Your holdings, in the pulse column. Shows the last one written today straight away, then asks the
 * server to bring it up to date (reused when the wallet has not changed, so usually free). Folded it
 * is one line and the biggest positions; open, every holding with what sources say about it. Nothing
 * at all is shown for a wallet with nothing worth covering, or while the first check runs.
 */
export function Holdings({ initial, hasWallet, canSave }: { initial: HoldingsBrief | null; hasWallet: boolean; canSave: boolean }) {
  const [brief, setBrief] = useState(initial);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const grown = useGrown();

  useEffect(() => {
    if (!hasWallet || !canSave) return;
    // Every visit re-reads the wallets; the notes themselves are written once a day.
    let live = true;
    setWriting(true);
    fetch("/api/brief/holdings", { method: "POST" })
      .then(async (res) => {
        const body = (await res.json()) as { status?: string; brief?: HoldingsBrief | null; error?: string };
        if (!live) return;
        if (!res.ok) throw new Error(body.error ?? "Couldn't read your holdings.");
        // An empty wallet: say nothing.
        if (body.status === "none") setBrief(null);
        else if (body.brief) setBrief(body.brief);
        if (body.status === "budget_blocked") setNote("The Claude budget is used up for today, so today's notes on your holdings come tomorrow.");
      })
      .catch((err) => live && setNote(err instanceof Error ? err.message : "Couldn't read your holdings."))
      .finally(() => live && setWriting(false));
    return () => {
      live = false;
    };
  }, [hasWallet, canSave, initial]);

  if (!canSave || !hasWallet || !brief) return null;
  const rows = [...brief.covered, ...brief.uncovered.map((u) => ({ ...u, note: "", ids: [] as string[], news: [] }))].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  if (rows.length === 0) return null;
  return (
    <section className="settle border-t border-line pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[12px] text-muted">Your holdings</p>
        <span className="flex items-baseline gap-1.5">
          <AnimatedNumber value={brief.totalUsd} format={compactUsd} className="num text-[14px]" />
          <span className="text-[10.5px] text-faint">{writing ? <span className="shimmer-text">updating</span> : ago(brief.generatedAt)}</span>
        </span>
      </div>
      <p className="mt-1.5 text-[12.5px] leading-[1.5] text-fg/85">{brief.line}</p>
      {/* One segment per holding, sized by value, growing in on arrival. */}
      <div className="mt-2.5 flex h-1 gap-px overflow-hidden rounded-full bg-hover">
        {rows.slice(0, 10).map((r, i) => (
          <span key={r.key} className="bg-accent transition-[flex-grow] duration-700 ease-out-soft" style={{ flexGrow: grown ? Math.max(0.4, r.share * 100) : 0.001, opacity: 1 - i * 0.08 }} title={`${r.symbol} ${Math.round(r.share * 100)}%`} />
        ))}
        {brief.stablesUsd > 0 && brief.totalUsd > 0 ? <span className="bg-faint/40 transition-[flex-grow] duration-700 ease-out-soft" style={{ flexGrow: grown ? (brief.stablesUsd / brief.totalUsd) * 100 : 0.001 }} title="Stablecoins" /> : null}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {rows.slice(0, 4).map((r) => (
          <span key={r.key} className="inline-flex h-6 items-center gap-1.5 rounded-full bg-hover px-2 text-[11.5px]">
            <AssetIcon src={r.image} symbol={r.symbol} size={13} />
            <span className="font-medium">{r.symbol}</span>
            {r.change24h !== null ? <span className={`num ${tone(r.change24h)}`}>{pct(r.change24h)}</span> : null}
            {r.longs + r.shorts > 0 ? (
              <span className="num text-faint">
                <span className="text-up">{r.longs}</span>/<span className="text-down">{r.shorts}</span>
              </span>
            ) : null}
          </span>
        ))}
      </div>
      <button type="button" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded} className="tap mt-2.5 flex items-center gap-1 text-[11.5px] text-muted hover:text-fg">
        {expanded ? "Less" : `What sources say about ${rows.length === 1 ? "it" : `all ${rows.length}`}`}
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={`transition-transform duration-300 ease-out-soft ${expanded ? "rotate-180" : ""}`} aria-hidden><path d="M4 6l4 4 4-4" /></svg>
      </button>
      <div className="expand" data-open={expanded}>
        <div>
          <ul className="mt-2">
            {rows.map((r, i) => (
              <li key={r.key} className="ask-row relative border-t border-line py-2.5 pr-7" style={{ "--i": i } as React.CSSProperties}>
                <p className="flex items-center gap-2 text-[12.5px]">
                  <AssetIcon src={r.image} symbol={r.symbol} size={14} />
                  <span className="font-medium">{r.symbol}</span>
                  <span className="num text-faint">{Math.round(r.share * 100)}%</span>
                  <span className="num ml-auto text-muted">{compactUsd(r.valueUsd)}</span>
                </p>
                <p className={`mt-1 text-[12px] leading-[1.45] ${r.note ? "text-muted" : "text-faint"}`}>{r.note || (brief.added?.includes(r.key) ? "New since today's notes · covered in tomorrow's brief" : `Nothing in your feed on it · ${r.chain.split(",").map((c) => CHAIN[c] ?? c).join(", ")}`)}</p>
                {r.news.map((n) => (
                  <a key={n.url} href={n.url} target="_blank" rel="noopener noreferrer" className="mt-1 block text-[11.5px] text-faint underline decoration-line-strong underline-offset-2 hover:text-fg">{n.title}</a>
                ))}
                <AskHint className="absolute right-0 top-2" question={`What are my sources saying about ${r.symbol}, which I hold, and what has price done since?`} />
              </li>
            ))}
          </ul>
        </div>
      </div>
      {note ? <p className="mt-2 text-[11px] text-faint">{note}</p> : null}
    </section>
  );
}
