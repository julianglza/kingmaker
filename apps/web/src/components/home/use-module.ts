"use client";

import { createContext, useContext, useEffect, useState } from "react";

const cache = new Map<string, unknown>();
const raw = new Map<string, string>();
const inflight = new Map<string, Promise<unknown>>();

async function load(url: string): Promise<unknown> {
  let pending = inflight.get(url);
  if (!pending) {
    pending = fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        // Nothing changed since the last fetch: hand back the same object, so nothing re-renders.
        if (raw.get(url) === text && cache.has(url)) return cache.get(url);
        const data: unknown = JSON.parse(text);
        raw.set(url, text);
        cache.set(url, data);
        return data;
      })
      .finally(() => inflight.delete(url));
    inflight.set(url, pending);
  }
  return pending;
}

/** Ask every module on screen to fetch again now, for when something has changed all the data at once. */
export function reloadModules(): void {
  window.dispatchEvent(new Event("kingmaker:reload"));
}

/**
 * Data handed to modules instead of fetched, by module key ("feed", "watchlist"…; a feed filter as
 * "feed:trades"). Used to show real modules in a still preview where the data endpoints are closed.
 */
const Seed = createContext<Record<string, unknown> | null>(null);
export const ModuleSeed = Seed.Provider;
/** A value given by the seed under this key, if there is one (the waitlist preview); never set in the app. */
export function useSeeded<T>(key: string): T | undefined {
  return useContext(Seed)?.[key] as T | undefined;
}

/**
 * Data for one module. Shows what it already has at once, then refreshes in the background, so
 * switching views and re-opening the page never shows a blank panel.
 */
export function useModule<T>(key: string, params: Record<string, string> = {}, refreshSeconds = 120): { data: T | undefined; loading: boolean; failed: boolean } {
  const seed = useContext(Seed);
  const search = new URLSearchParams(params).toString();
  const url = `/api/m/${key}${search ? `?${search}` : ""}`;
  const [state, setState] = useState<{ url: string; data: T | undefined; failed: boolean }>({ url, data: cache.get(url) as T | undefined, failed: false });

  useEffect(() => {
    if (seed) return;
    let live = true;
    const run = () =>
      load(url)
        .then((data) => live && setState((s) => (s.url === url && s.data === data && !s.failed ? s : { url, data: data as T, failed: false })))
        .catch(() => live && setState((s) => ({ url, data: s.url === url ? s.data : undefined, failed: true })));
    setState((s) => (s.url === url ? s : { url, data: cache.get(url) as T | undefined, failed: false }));
    void run();
    const timer = setInterval(() => document.visibilityState === "visible" && void run(), refreshSeconds * 1000);
    window.addEventListener("kingmaker:reload", run);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("kingmaker:reload", run);
    };
  }, [url, refreshSeconds, seed]);

  if (seed) {
    const value = (params.filter ? seed[`${key}:${params.filter}`] : undefined) ?? seed[key];
    return { data: value as T | undefined, loading: false, failed: value === undefined };
  }

  const data = state.url === url ? state.data : (cache.get(url) as T | undefined);
  return { data, loading: data === undefined && !state.failed, failed: state.failed && data === undefined };
}
