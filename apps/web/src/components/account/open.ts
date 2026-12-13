"use client";

const EVENT = "kingmaker:sign-in";

/** Where the sheet opens: the three ways in, or straight on the list of wallets. */
export type SignInStart = "choose" | "wallets";

/** Open the sign-in sheet from anywhere. The sheet is mounted once, in the layout. */
export function openSignIn(reason?: string, start: SignInStart = "choose") {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { reason, start } }));
}

export function onOpenSignIn(fn: (reason: string | undefined, start: SignInStart) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<{ reason?: string; start?: SignInStart }>).detail;
    fn(detail?.reason, detail?.start === "wallets" ? "wallets" : "choose");
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
