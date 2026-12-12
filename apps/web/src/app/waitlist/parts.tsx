"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { openSignIn } from "@/components/account/open";
import { supabaseBrowser } from "@/lib/supabase/browser";

/** The email box. Says the same thing whether or not the address was already on the list. */
export function JoinForm() {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    setError(null);
    try {
      const res = await fetch("/api/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, website }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Couldn't save that. Try again.");
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
      setState("idle");
    }
  }

  if (state === "done") {
    return (
      <div className="settle rounded-xl border border-line bg-raised/60 px-5 py-4 text-center">
        <p className="text-[15px] font-medium">You&apos;re on the list.</p>
        <p className="mt-1 text-[13.5px] text-muted">We&apos;ll email {email} when Kingmaker goes live.</p>
      </div>
    );
  }

  return (
    <div>
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="waitlist-email">Email</label>
        <input
          id="waitlist-email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder="you@email.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="h-12 w-full min-w-0 rounded-xl sm:flex-1 border border-line-strong bg-surface/80 px-5 text-[15px] backdrop-blur outline-none transition-colors duration-200 placeholder:text-faint focus:border-accent/60"
        />
        {/* Hidden from people; filled only by bots. */}
        <input type="text" tabIndex={-1} autoComplete="off" aria-hidden value={website} onChange={(e) => setWebsite(e.target.value)} className="hidden" name="website" />
        <button type="submit" disabled={state === "busy"} className="tap h-12 shrink-0 rounded-xl bg-fg px-6 text-[14.5px] font-medium text-bg hover:opacity-90 disabled:opacity-60">
          {state === "busy" ? "Joining…" : "Get early access"}
        </button>
      </form>
      {error ? (
        <p role="alert" className="mt-2.5 text-center text-[12.5px] text-down">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SignInLink() {
  return (
    <button type="button" onClick={() => openSignIn()} className="tap h-9 rounded-lg border border-line px-4 text-[14px] text-muted hover:border-line-strong hover:text-fg">
      Sign in
    </button>
  );
}

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await supabaseBrowser().auth.signOut();
        router.refresh();
      }}
      className="tap h-10 rounded-xl border border-line px-4 text-[13.5px] text-muted hover:bg-raised hover:text-fg disabled:opacity-60"
    >
      Sign out
    </button>
  );
}
