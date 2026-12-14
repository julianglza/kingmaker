"use client";

import { useSeeded } from "./use-module";
import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

type Config = Record<string, Record<string, string>>;

/**
 * Every module's settings, held where a module can listen for its own. A module is redrawn when
 * its settings change, and not when another module's do.
 */
export interface ConfigStore {
  get: () => Config;
  subscribe: (listener: () => void) => () => void;
  /** Swap in the whole set: after a load, a reset, or one module's change. */
  replace: (next: Config) => void;
  set: (key: string, patch: Record<string, string>) => void;
}

export function configStore(initial: Config, set: ConfigStore["set"]): ConfigStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replace: (next) => {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
    set,
  };
}

/**
 * What the home page shares with its modules, kept apart by how often each changes, so customizing
 * the layout redraws the title bars and not the lists inside them.
 */
export const ConfigCtx = createContext<ConfigStore>(configStore({}, () => {}));
export const EditCtx = createContext<{ editing: boolean; remove: (key: string) => void }>({ editing: false, remove: () => {} });
/** Phones and narrow windows: modules sit in one column and the page itself scrolls. */
export const StackedCtx = createContext(false);

export function useConfig(key: string, defaults: Record<string, string>) {
  const store = useContext(ConfigCtx);
  const own = useSyncExternalStore(
    store.subscribe,
    () => store.get()[key],
    () => store.get()[key],
  );
  return [{ ...defaults, ...own }, (patch: Record<string, string>) => store.set(key, patch)] as const;
}

/** The shell every module sits in: a title bar that doubles as the drag handle, and a scrolling body. */
/**
 * A module whose data could not be loaded says so and offers another try, instead of looking like
 * a module with nothing in it. Retrying asks every module on screen to load again.
 */
export function Failed({ what = "This" }: { what?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="settle grid h-full min-h-[120px] place-items-center px-6 py-6 text-center">
      <div>
        <p className="text-[13.5px] font-medium">{what} couldn&apos;t load</p>
        <p className="mt-1 text-[12.5px] text-muted">It&apos;s on our side. Your data is fine.</p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            window.dispatchEvent(new Event("kingmaker:reload"));
            setTimeout(() => setBusy(false), 1500);
          }}
          className="tap mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] text-muted hover:border-line-strong hover:text-fg disabled:opacity-50"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden className={busy ? "animate-spin" : ""}>
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
          </svg>
          {busy ? "Trying" : "Try again"}
        </button>
      </div>
    </div>
  );
}

export function Frame({ id, title, href, controls, failed = false, children }: { id: string; title: string; href?: string; controls?: ReactNode; /** The module's data failed to load and there is nothing older to show. */ failed?: boolean; children: ReactNode }) {
  const { editing, remove } = useContext(EditCtx);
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
          <Link href={href} className="tap shrink-0 whitespace-nowrap text-[12.5px] font-medium hover:text-muted">
            {title}
          </Link>
        ) : (
          <h2 className="shrink-0 whitespace-nowrap text-[12.5px] font-medium">{title}</h2>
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
        {failed ? <Failed what={title} /> : children}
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
  // A still preview (the waitlist page) gives its own moment, so ages read as when it was captured.
  const fixed = useSeeded<number>("now");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return fixed ?? now;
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

