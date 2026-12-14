"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { MODULES } from "@/components/home/modules";
import { PERSONAL_MODULES } from "@/components/home/modules-personal";
import { ModuleSeed } from "@/components/home/use-module";
import { Mark } from "@/components/nav";

/** The screen is laid out as on a large monitor, where Home has room to breathe, and scaled to fit. */
const SCREEN_W = 1760;
const SCREEN_H = 1000;
/** How much of the screen's height is shown before the page ends. */
const SHOWN = 0.74;
/** The phone preview's design size: the feed as it lays out on a common phone. */
const PHONE_W = 356;
const PHONE_H = 420;

/** The preview's box at its final size on each screen, so nothing moves when it fills in. */
const BOX_WIDE = { aspectRatio: `${SCREEN_W} / ${SCREEN_H * SHOWN}` };
const BOX_PHONE = { aspectRatio: `${PHONE_W} / ${PHONE_H}`, maxHeight: PHONE_H };

const ALL = { ...MODULES, ...PERSONAL_MODULES };

function Module({ id, area }: { id: string; area?: string }) {
  const Component = ALL[id]!.component;
  return (
    <div className="min-h-0 min-w-0" style={area ? { gridArea: area } : undefined}>
      <Component />
    </div>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d={d} />
    </svg>
  );
}

const NAV = [
  "M4 11l8-7 8 7v9h-5v-6H9v6H4v-9z",
  "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM16.2 16.2L20 20",
  "M4 17l5-6 4 3 7-9",
  "M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19m16 0v-1.5a3.5 3.5 0 0 0-2.5-3.35M14.5 4.2a3.5 3.5 0 0 1 0 6.6M13.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z",
];

/** Home as the app draws it on a laptop: the collapsed sidebar, the title bar, and the default modules in their places. */
function Screen({ width }: { width: number }) {
  return (
    <div className="flex bg-bg text-left" style={{ width, height: SCREEN_H }}>
      <aside className="flex w-[60px] shrink-0 flex-col items-center border-r border-line">
        <div className="flex h-12 items-center text-fg">
          <Mark />
        </div>
        <nav className="flex flex-col items-center gap-0.5 pt-1">
          {NAV.map((d, i) => (
            <span key={d} className={`grid h-9 w-10 place-items-center rounded-lg ${i === 0 ? "bg-raised text-fg" : "text-muted"}`}>
              <Icon d={d} />
            </span>
          ))}
        </nav>
        <div className="mt-auto flex flex-col items-center gap-3 pb-3">
          <span className="h-7 w-7 rounded-full bg-gradient-to-br from-[#e0789a] to-[#8f6bd6]" />
          <span className="grid h-9 w-10 place-items-center text-faint">
            <Icon d="M9 4v16M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
          </span>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col px-4 pb-4">
        <div className="flex h-12 shrink-0 items-center justify-between">
          <h1 className="text-[15px] font-semibold tracking-[-0.01em]">Home</h1>
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6" />
            </svg>
            <span className="h-1.5 w-1.5 rounded-full bg-up" />
            Refresh <span className="mr-4 text-faint">now</span>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.2" />
              <rect x="9" y="1.5" width="5.5" height="5.5" rx="1.2" />
              <rect x="1.5" y="9" width="5.5" height="5.5" rx="1.2" />
              <rect x="9" y="9" width="5.5" height="5.5" rx="1.2" />
            </svg>
            Customize
          </span>
        </div>
        {/* Home's default layout (DEFAULT_LAYOUT in the dashboard): 12 columns, 24 rows, 10px apart. */}
        <div className="grid min-h-0 flex-1 gap-[10px]" style={{ gridTemplateColumns: "repeat(12, minmax(0, 1fr))", gridTemplateRows: "repeat(24, minmax(0, 1fr))" }}>
          <Module id="brief" area="1 / 1 / 15 / 4" />
          <Module id="watchlist" area="15 / 1 / 25 / 4" />
          <Module id="feed" area="1 / 4 / 25 / 10" />
          <Module id="top" area="1 / 10 / 9 / 13" />
          <Module id="confluence" area="9 / 10 / 17 / 13" />
          <Module id="positions" area="17 / 10 / 25 / 13" />
        </div>
      </div>
    </div>
  );
}

/** Draws the screen at its full size and scales it down to the width it is given. */
function Fitted() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setWidth(el.clientWidth);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = width ? Math.min(1, width / SCREEN_W) : 0;
  return (
    <div ref={box} className="relative w-full overflow-hidden" style={BOX_WIDE}>
      {scale ? (
        <div className="fade-in absolute inset-0">
          <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `scale(${scale})` }}>
            <Screen width={SCREEN_W} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The feed alone, for a phone. On narrower phones it is laid out at the common size and scaled down
 * to fit, so rows keep their layout instead of wrapping and crowding.
 */
function PhoneFitted() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setWidth(el.clientWidth);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = width && width < PHONE_W ? width / PHONE_W : 1;
  return (
    <div ref={box} className="relative w-full overflow-hidden" style={BOX_PHONE}>
      {/* Drawn in the browser only, once measured, like the wide screen: times and dates then read in
          the visitor's own time zone, and the server's copy can't disagree with it. */}
      {width ? (
        <div className="fade-in">
          <div className="preview-phone p-1.5" style={scale < 1 ? { width: PHONE_W, height: PHONE_H, transform: `scale(${scale})`, transformOrigin: "top left" } : { height: PHONE_H }}>
            <Module id="feed" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface Snapshot {
  /** When the snapshot was taken. The preview's clock stands still at this moment. */
  capturedAt: string;
  /** What each module shows, by module key (see ModuleSeed). */
  data: Record<string, unknown>;
}

/**
 * The home dashboard's real modules, drawn from a fixed snapshot instead of fetching: the full
 * screen on wider windows, the feed alone on a phone. A still picture: the clock is the snapshot's
 * own (see useNow), so every age and date reads as it did when it was taken, and nothing can be
 * clicked or focused.
 */
export function RealDashboard({ snapshot }: { snapshot: Snapshot }) {
  const data = useMemo(() => ({ ...snapshot.data, now: Date.parse(snapshot.capturedAt) }), [snapshot]);
  return (
    <ModuleSeed value={data}>
      <div inert aria-label="A preview of the Kingmaker dashboard" role="img" className="pointer-events-none select-none">
        <div className="hidden md:block">
          <Fitted />
        </div>
        <div className="md:hidden">
          <PhoneFitted />
        </div>
      </div>
    </ModuleSeed>
  );
}
