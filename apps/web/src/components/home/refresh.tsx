"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ago } from "@/lib/format";
import { reloadModules } from "./use-module";

interface Totals {
  posts: number;
  episodes: number;
  trades: number;
  read: number;
  signals: number;
  calls: number;
  priced: number;
  xCost: number;
  claudeCost: number;
}

interface State {
  status: "running" | "done" | "failed";
  step: "sources" | "transcripts" | "reading" | "pricing" | "marking" | "brief" | "done";
  startedAt: string;
  finishedAt?: string;
  totals: Totals;
  notes: string[];
  auto?: boolean;
  error?: string;
}

const STEP: Record<State["step"], string> = {
  sources: "Fetching sources",
  transcripts: "Getting transcripts",
  reading: "Reading new posts",
  pricing: "Pricing calls",
  marking: "Marking to market",
  brief: "Writing today's brief",
  done: "Finishing",
};
const ORDER: State["step"][] = ["sources", "transcripts", "reading", "pricing", "marking", "brief"];

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(t: Totals): string {
  const fetched = [t.posts ? count(t.posts, "post") : "", t.episodes ? count(t.episodes, "episode") : "", t.trades ? count(t.trades, "position") : ""].filter(Boolean);
  const cost = t.xCost + t.claudeCost;
  return [fetched.length > 0 ? `${fetched.join(", ")} fetched` : "Nothing new", t.signals ? `${count(t.signals, "signal")} (${count(t.calls, "call")})` : "", cost > 0 ? `$${cost.toFixed(2)} spent` : ""].filter(Boolean).join(" · ");
}

/** How often the open app asks whether a feed is due. Asking is free; the feeds' own intervals set the cost. */
const AUTO_CHECK_MS = 60_000;

function until(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const min = Math.round((new Date(iso).getTime() - now) / 60_000);
  return min <= 0 ? "due now" : min < 60 ? `in ${min}m` : `in ${Math.round(min / 60)}h`;
}

/**
 * Keeps the feed fresh. While the app is open and automatic refresh is on, it asks every minute
 * whether any feed is due and the server starts a run only when one is, polling just those feeds
 * (X every 15 minutes, shows and traders hourly). A click fetches every source now. The button
 * shows the step a run is on, then what it found and what it cost, and the modules reload
 * themselves when it finishes.
 */
export function Refresh() {
  const [state, setState] = useState<State | null>(null);
  const [running, setRunning] = useState(false);
  const [auto, setAuto] = useState(true);
  // Only the admin fetches (it spends on paid APIs); for everyone else the button is not shown.
  const [allowed, setAllowed] = useState(false);
  const [nextDue, setNextDue] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const wasRunning = useRef(false);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);

  const check = useCallback(async () => {
    try {
      const res = await fetch("/api/refresh");
      if (!res.ok) return;
      const body = (await res.json()) as { state: State | null; running: boolean; auto: boolean; nextDue: string | null; canRefresh?: boolean };
      setAllowed(body.canRefresh !== false);
      setState(body.state);
      setRunning(body.running);
      setAuto(body.auto);
      setNextDue(body.nextDue);
    } catch {
      // The next poll will try again.
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  // Automatic refresh: on load, every minute while the tab is in view, and on coming back to it.
  useEffect(() => {
    if (!auto || !allowed) return;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ due: true }) });
        const body = (await res.json()) as { state?: State | null; running?: boolean; nextDue?: string | null };
        if (body.running && body.state) {
          setState(body.state);
          setRunning(true);
        }
        if (body.nextDue !== undefined) setNextDue(body.nextDue);
      } catch {
        // Try again on the next tick.
      }
    };
    void tick();
    const timer = setInterval(tick, AUTO_CHECK_MS);
    const onVisible = () => document.visibilityState === "visible" && void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [auto, allowed]);

  async function toggleAuto() {
    const next = !auto;
    setAuto(next);
    await fetch("/api/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ auto: next }) }).catch(() => setAuto(!next));
  }

  const show = () => {
    if (closing.current) clearTimeout(closing.current);
    if (!running && state) setOpen(true);
  };
  const hide = () => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = setTimeout(() => setOpen(false), 180);
  };

  // While a run is going, ask every two seconds; otherwise only keep the "ago" label fresh.
  useEffect(() => {
    const timer = setInterval(() => (running ? void check() : setNow(Date.now())), running ? 2000 : 60_000);
    return () => clearInterval(timer);
  }, [running, check]);

  // The moment a run ends: reload every module and show what it did. An automatic run speaks up
  // only when it found something; otherwise it just reloads quietly.
  useEffect(() => {
    if (wasRunning.current && !running) {
      reloadModules();
      setNow(Date.now());
      void check();
      wasRunning.current = running;
      const quiet = state?.auto && state.status === "done" && state.totals.signals === 0;
      if (quiet) return;
      setOpen(true);
      const timer = setTimeout(() => setOpen(false), 9000);
      return () => clearTimeout(timer);
    }
    wasRunning.current = running;
  }, [running, state, check]);

  async function start() {
    if (running) return;
    setFailed(null);
    setOpen(false);
    setRunning(true);
    try {
      const res = await fetch("/api/refresh", { method: "POST" });
      const body = (await res.json()) as { state?: State; running?: boolean; error?: string };
      if (!res.ok || !body.state) {
        setRunning(false);
        setFailed(body.error ?? "Could not start the refresh.");
        setOpen(true);
        return;
      }
      setState(body.state);
    } catch {
      setRunning(false);
      setFailed("Could not start the refresh.");
      setOpen(true);
    }
  }

  const at = state ? ORDER.indexOf(state.step) : -1;
  const last = state?.finishedAt ?? null;
  const problem = failed ?? (state?.status === "failed" ? (state.error ?? "The refresh failed.") : null);
  const quietRun = running && state?.auto;
  if (!allowed) return null;
  return (
    <div className="relative" onMouseEnter={show} onMouseLeave={hide}>
      <button
        onClick={start}
        disabled={running}
        aria-label={running ? `Refreshing: ${state ? STEP[state.step] : "starting"}` : "Refresh now"}
        className={`tap flex h-8 items-center gap-2 rounded-lg px-3 text-[12.5px] ${running ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"}`}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={running ? "animate-spin [animation-duration:1.1s]" : "transition-transform duration-500 ease-out-soft group-hover:rotate-45"}>
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
          <path d="M13.6 2.2v2.6H11" />
        </svg>
        {quietRun ? (
          <span className="whitespace-nowrap">Updating</span>
        ) : running ? (
          <span className="flex items-center gap-2">
            <span key={state?.step} className="settle whitespace-nowrap">
              {state ? STEP[state.step] : "Starting"}
            </span>
            <span className="flex items-center gap-[3px]" aria-hidden>
              {ORDER.map((step, i) => (
                <span key={step} className={`h-[3px] w-[10px] rounded-full transition-colors duration-500 ${i < at ? "bg-fg/70" : i === at ? "bg-fg" : "bg-line-strong"}`} />
              ))}
            </span>
          </span>
        ) : (
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            {auto ? <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-up" aria-hidden /> : null}
            Refresh
            {last ? <span className="text-faint">{ago(last, now)}</span> : null}
          </span>
        )}
      </button>
      {open && !running && (state || problem) ? (
        <div className="rise panel floating absolute right-0 top-10 z-50 w-[300px] px-3.5 pt-3 shadow-2xl shadow-black/50" role="status">
          {problem ? (
            <p className="text-[12.5px] leading-snug text-down">{problem}</p>
          ) : state ? (
            <>
              <p className="text-[12.5px] font-medium leading-snug">{summary(state.totals)}</p>
              {state.totals.read > 0 ? <p className="mt-1 text-[11.5px] text-muted">{count(state.totals.read, "item")} read, {count(state.totals.priced, "call")} priced</p> : null}
              {state.notes.map((note) => (
                <p key={note} className="mt-1.5 text-[11.5px] leading-snug text-warn">
                  {note}
                </p>
              ))}
            </>
          ) : null}
          <div className="-mx-3.5 mt-3 flex items-center gap-3 border-t border-line px-3.5 py-2.5">
            <div className="min-w-0 flex-1 leading-snug">
              <p className="text-[12px] font-medium">Automatic</p>
              <p className="text-[11px] text-muted">{auto ? `While open. Next fetch ${until(nextDue, now) ?? "when a feed is due"}` : "Off. Refresh by hand"}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={auto}
              aria-label="Refresh automatically"
              onClick={toggleAuto}
              className={`tap relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-300 ${auto ? "bg-up" : "bg-line-strong"}`}
            >
              <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-[left] duration-300 ease-out-soft ${auto ? "left-[16px]" : "left-[2px]"}`} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
