"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Segmented } from "@/components/segmented";
import { Chat } from "./chat";

/** How the page is shared: reading (chat folded to a rail), both side by side, or the chat in focus. */
export type Mode = "read" | "split" | "chat";

const MIN = 360;
const MAX = 760;
const DEFAULT = 440;
const RAIL = 52;
const GUTTER = 10;
const KEY = "research.layout";

function load(): { width: number; mode: Mode } {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { width?: number; mode?: Mode } | null;
    return { width: Math.min(MAX, Math.max(MIN, saved?.width ?? DEFAULT)), mode: saved?.mode === "read" || saved?.mode === "chat" ? saved.mode : "split" };
  } catch {
    return { width: DEFAULT, mode: "split" };
  }
}

function Rail({ label, onOpen, icon, shown }: { label: string; onOpen: () => void; icon: React.ReactNode; shown: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      tabIndex={shown ? 0 : -1}
      aria-hidden={!shown}
      aria-label={`Open ${label}`}
      data-shown={shown}
      className={`rail-fade panel tap group absolute inset-y-0 left-0 z-10 flex w-[52px] flex-col items-center gap-3 py-4 text-muted hover:text-fg ${shown ? "opacity-100" : "pointer-events-none opacity-0"}`}
    >
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-raised transition-transform duration-300 ease-out-soft group-hover:scale-105">{icon}</span>
      <span className="text-[11.5px] font-medium [writing-mode:vertical-rl]">{label}</span>
    </button>
  );
}

const ChatIcon = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M2.5 4.5a2 2 0 012-2h7a2 2 0 012 2v5a2 2 0 01-2 2H7l-3 2.5v-2.5h0a2 2 0 01-1.5-2z" />
  </svg>
);
const BriefIcon = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
    <path d="M3.5 3.5h9M3.5 6.5h9M3.5 9.5h6M3.5 12.5h4" />
  </svg>
);

/**
 * The research page's layout. On large screens the brief is the main column and the chat a panel
 * beside it: drag the edge to resize it (double-click resets, arrow keys nudge), fold it to a rail to
 * read, or give it focus for a long conversation. The choice is remembered on this device.
 *
 * Changing modes animates one thing, the chat panel's width in pixels, so the motion is continuous.
 * While a panel shrinks to a rail its content keeps its last width and fades out, instead of
 * re-wrapping every frame, and the rail fades in over it; growing back runs the other way. Both
 * panels stay mounted, so a running answer or an open call survives folding. On phones the two are
 * tabs. A question sent from the brief opens the chat if it is folded away.
 */
export function ResearchShell({
  brief,
  suggestions,
  canAsk,
  allowance = null,
}: {
  brief: React.ReactNode;
  suggestions: string[];
  canAsk: boolean;
  /** Questions a member may still ask today; null when not limited. */
  allowance?: { left: number; limit: number } | null;
}) {
  const [width, setWidth] = useState(DEFAULT);
  const [mode, setModeState] = useState<Mode>("split");
  const [tab, setTab] = useState<"brief" | "ask">("brief");
  const [dragging, setDragging] = useState(false);
  const [ready, setReady] = useState(false);
  const [total, setTotal] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = load();
    setWidth(saved.width);
    setModeState(saved.mode);
    // Sizes settle before transitions switch on, so the saved layout does not animate in on load.
    const f = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    return () => cancelAnimationFrame(f);
  }, []);

  // The panel widths are computed in pixels from the row's width, so every change can animate.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setTotal(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const save = useCallback((next: { width?: number; mode?: Mode }) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ width: Math.round(next.width ?? width), mode: next.mode ?? mode }));
    } catch {
      // Storage may be unavailable (private windows); the layout still works for this visit.
    }
  }, [width, mode]);

  const setMode = useCallback((m: Mode) => {
    setModeState(m);
    save({ mode: m });
  }, [save]);

  // Each tab opens at its top, not wherever the other one was scrolled to.
  const switchTab = (next: "brief" | "ask") => {
    setTab(next);
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    const onAsk = () => {
      setTab((t) => {
        if (t !== "ask") window.scrollTo({ top: 0 });
        return "ask";
      });
      setModeState((m) => (m === "read" ? "split" : m));
    };
    window.addEventListener("research:ask", onAsk);
    return () => window.removeEventListener("research:ask", onAsk);
  }, []);

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const right = box.current?.getBoundingClientRect().right ?? window.innerWidth;
    setDragging(true);
    let latest = width;
    const move = (ev: PointerEvent) => {
      latest = Math.min(MAX, Math.max(MIN, right - ev.clientX - GUTTER / 2));
      setWidth(latest);
    };
    const up = () => {
      setDragging(false);
      save({ width: latest });
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Widths in pixels: the chat's in every mode, and the width each panel's content keeps while it is folded.
  const split = total > 0 ? Math.min(width, Math.max(MIN, total - GUTTER - 420)) : width;
  const chatWidth = mode === "read" ? RAIL : mode === "chat" ? Math.max(RAIL, total - RAIL - GUTTER) : split;
  const briefContent = Math.max(0, total - GUTTER - split);
  const animate = ready && !dragging;
  const vars = {
    "--chat-w": `${chatWidth}px`,
    "--brief-inner": mode === "chat" ? `${briefContent}px` : "100%",
    // Folding the chat away keeps its content at the side-by-side width while it fades; otherwise it fills the panel.
    "--chat-inner": mode === "read" ? `${split}px` : "100%",
  } as React.CSSProperties;

  return (
    <div ref={box} style={vars} className={`flex flex-col gap-2.5 lg:h-[calc(100vh-28px)] lg:min-h-0 lg:flex-row lg:gap-0 ${dragging ? "select-none" : ""} ${animate ? "layout-animate" : ""}`}>
      <div className="sticky top-2 z-30 flex justify-center lg:hidden">
        <div className="rounded-xl bg-surface/80 p-1 backdrop-blur-md">
          <Segmented options={[{ value: "brief", label: "Brief" }, { value: "ask", label: "Ask" }]} value={tab} onChange={switchTab} />
        </div>
      </div>

      {/* The brief: takes what the chat leaves. Folded, its content holds its width, fades, and a rail fades in. */}
      <div className={`relative min-w-0 lg:flex-1 lg:overflow-hidden ${tab === "brief" ? "" : "max-lg:hidden"}`}>
        <div data-folded={mode === "chat"} className={`fold-content h-full lg:w-[var(--brief-inner)] ${mode === "chat" ? "lg:pointer-events-none lg:opacity-0" : "opacity-100"}`} inert={mode === "chat" ? true : undefined}>
          {brief}
        </div>
        <div className="hidden lg:block">
          <Rail label="Brief" icon={BriefIcon} onOpen={() => setMode("split")} shown={mode === "chat"} />
        </div>
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chat"
        tabIndex={mode === "split" ? 0 : -1}
        onPointerDown={mode === "split" ? startDrag : undefined}
        onDoubleClick={() => {
          setWidth(DEFAULT);
          save({ width: DEFAULT });
        }}
        onKeyDown={(e) => {
          if (mode !== "split" || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          const next = Math.min(MAX, Math.max(MIN, width + (e.key === "ArrowLeft" ? 24 : -24)));
          setWidth(next);
          save({ width: next });
        }}
        className={`group relative hidden w-2.5 shrink-0 lg:block ${mode === "split" ? "cursor-col-resize" : ""}`}
      >
        <span className={`absolute left-1/2 w-[3px] -translate-x-1/2 rounded-full transition-[background-color,top,bottom,opacity] duration-300 ease-out-soft ${mode === "split" ? "group-hover:inset-y-[30%] group-hover:bg-line-strong group-focus-visible:bg-accent" : "opacity-0"} ${dragging ? "inset-y-[25%] bg-accent" : "inset-y-[40%] bg-transparent"}`} />
      </div>

      {/* The chat: its width is the one animated value. Folded, its content holds its width and fades under a rail. */}
      <div className={`chat-panel relative min-w-0 shrink-0 lg:w-[var(--chat-w)] lg:overflow-hidden ${tab === "ask" ? "h-[calc(100dvh-172px)] md:h-[calc(100dvh-80px)] lg:h-auto" : "max-lg:hidden"}`}>
        <div data-folded={mode === "read"} className={`fold-content h-full lg:w-[var(--chat-inner)] ${mode === "read" ? "lg:pointer-events-none lg:opacity-0" : "opacity-100"}`} inert={mode === "read" ? true : undefined}>
          <Chat suggestions={suggestions} canAsk={canAsk} mode={mode} setMode={setMode} allowance={allowance} />
        </div>
        <div className="hidden lg:block">
          <Rail label="Ask" icon={ChatIcon} onOpen={() => setMode("split")} shown={mode === "read"} />
        </div>
      </div>
    </div>
  );
}
