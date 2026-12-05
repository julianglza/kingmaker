"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export interface HomeContext {
  editing: boolean;
  remove: (key: string) => void;
  config: Record<string, Record<string, string>>;
  setConfig: (key: string, patch: Record<string, string>) => void;
}

export const HomeCtx = createContext<HomeContext>({ editing: false, remove: () => {}, config: {}, setConfig: () => {} });

export function useConfig(key: string, defaults: Record<string, string>) {
  const { config, setConfig } = useContext(HomeCtx);
  return [{ ...defaults, ...config[key] }, (patch: Record<string, string>) => setConfig(key, patch)] as const;
}

/** The shell every module sits in: a title bar that doubles as the drag handle, and a scrolling body. */
export function Frame({ id, title, href, controls, children }: { id: string; title: string; href?: string; controls?: ReactNode; children: ReactNode }) {
  const { editing, remove } = useContext(HomeCtx);
  const body = useRef<HTMLDivElement>(null);
  const more = useMore(body);
  return (
    <section className="panel flex h-full flex-col overflow-hidden">
      <div className="panel-head flex h-10 shrink-0 select-none items-center gap-2 px-4">
        {editing ? (
          <svg width="10" height="14" viewBox="0 0 10 14" className="shrink-0 text-faint" aria-hidden>
            {[2, 7, 12].map((y) => [2, 8].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" fill="currentColor" />))}
          </svg>
        ) : null}
        {href && !editing ? (
          <Link href={href} className="tap text-[12.5px] font-medium hover:text-muted">
            {title}
          </Link>
        ) : (
          <h2 className="text-[12.5px] font-medium">{title}</h2>
        )}
        <div className="no-drag ml-auto flex min-w-0 items-center gap-1.5">
          {controls}
          {editing ? (
            <button onClick={() => remove(id)} aria-label={`Remove ${title}`} className="tap grid h-6 w-6 place-items-center rounded-md text-muted hover:bg-down-soft hover:text-down">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </div>
      </div>
      <div ref={body} data-more={more} className="module-body scroll-thin @container min-h-0 flex-1">
        {children}
      </div>
    </section>
  );
}

/** True while a module's body has more below its bottom edge, so the cut-off row fades out instead of being sliced. */
function useMore(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
    // The body's own size and its content's size both decide it; content grows as it loads and animates in.
    const resize = new ResizeObserver(check);
    const watch = () => {
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
      check();
    };
    watch();
    const content = new MutationObserver(watch);
    content.observe(el, { childList: true });
    // Rows slide in with a small offset, which overflows for a moment; check again once they settle.
    const events = ["scroll", "animationend", "transitionend"] as const;
    for (const e of events) el.addEventListener(e, check, { passive: true });
    return () => {
      resize.disconnect();
      content.disconnect();
      for (const e of events) el.removeEventListener(e, check);
    };
  }, [ref]);
  return more;
}

export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export interface ModuleDef {
  title: string;
  about: string;
  component: () => ReactNode;
  w: number;
  h: number;
  minW: number;
  minH: number;
}

