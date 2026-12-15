"use client";

const EVENT = "kingmaker:sign-in";

/**
 * Where the sheet opens: the three ways in, straight on the list of wallets, or (after an uninvited
 * Google sign-in was turned away) on the note that they are on the waitlist.
 */
export type SignInStart = "choose" | "wallets" | "waitlisted";

/**
 * Open the sign-in sheet from anywhere. The sheet is mounted once, in the layout. With `email`, an
 * address already checked at the front door, it sends that address its code straight away.
 */
export function openSignIn(reason?: string, start: SignInStart = "choose", email?: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { reason, start, email } }));
}

export function onOpenSignIn(fn: (reason: string | undefined, start: SignInStart, email: string | undefined) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<{ reason?: string; start?: SignInStart; email?: string }>).detail;
    const start = detail?.start === "wallets" || detail?.start === "waitlisted" ? detail.start : "choose";
    fn(detail?.reason, start, typeof detail?.email === "string" ? detail.email : undefined);
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
