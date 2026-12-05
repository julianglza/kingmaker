"use client";

const EVENT = "kingmaker:sign-in";

/** Open the sign-in sheet from anywhere. The sheet is mounted once, in the layout. */
export function openSignIn(reason?: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { reason } }));
}

export function onOpenSignIn(fn: (reason?: string) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<{ reason?: string }>).detail?.reason);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
