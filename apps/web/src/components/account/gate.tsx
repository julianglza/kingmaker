"use client";

import { Mark } from "@/components/nav";
import { openSignIn } from "./open";

/** Shown where a page needs an account: what signing in gives, and the way in. */
export function SignInCard({ title, body }: { title: string; body: string }) {
  return (
    <div className="panel settle mx-auto mt-10 flex max-w-[420px] flex-col items-center px-8 py-10 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-raised text-fg">
        <Mark size={20} />
      </span>
      <h2 className="mt-5 text-[17px] font-semibold tracking-[-0.015em]">{title}</h2>
      <p className="mt-1.5 text-[13.5px] leading-[1.55] text-muted">{body}</p>
      <button onClick={() => openSignIn()} className="tap mt-6 h-9 rounded-lg bg-fg px-5 text-[13.5px] font-medium text-bg hover:opacity-90">
        Sign in
      </button>
    </div>
  );
}

/** Sign in, for the phone's title bar: there the sidebar that carries it on wider screens is not shown. */
export function SignInButton() {
  return (
    <button onClick={() => openSignIn()} className="tap h-8 rounded-lg bg-fg px-3.5 text-[13px] font-medium text-bg hover:opacity-90">
      Sign in
    </button>
  );
}

export function WaitlistCard() {
  return (
    <div className="panel settle mx-auto mt-10 flex max-w-[420px] flex-col items-center px-8 py-10 text-center">
      <span className="relative grid h-11 w-11 place-items-center rounded-xl bg-raised">
        <span className="absolute h-2 w-2 animate-ping rounded-full bg-accent/60" />
        <span className="h-2 w-2 rounded-full bg-accent" />
      </span>
      <h2 className="mt-5 text-[17px] font-semibold tracking-[-0.015em]">You&apos;re on the list</h2>
      <p className="mt-1.5 text-[13.5px] leading-[1.55] text-muted">
        Kingmaker is letting people in a few at a time. Look around in the meantime: your layout, watchlist and alerts save once you&apos;re in.
      </p>
    </div>
  );
}
