"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { randomName, suggestHandle } from "@/lib/identity";
import type { ViewerSummary } from "@/lib/viewer";
import { Avatar } from "./avatar";
import { ProfileFields, useHandleCheck } from "./profile-fields";
import { AutoHeight, Sheet } from "./sheet";

/**
 * The first visit after signing in asks one thing: what to be called. Name and handle come
 * prefilled (from Google, the email or the wallet), so most people only press Continue. Someone on
 * the waitlist is told so next.
 */
export function Onboarding({ me }: { me: ViewerSummary }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  const [stage, setStage] = useState<"name" | "waitlist">("name");
  const [name, setNameState] = useState(me.name ?? "");
  // A generated name ("Amber Falcon") comes with its own handle; a real name gets one made from it.
  const [handle, setHandleState] = useState(() => {
    const generated = randomName(me.seed);
    return me.name === generated.name ? generated.handle : me.name ? suggestHandle(me.name) : "";
  });
  // The handle follows the name until it is typed in by hand.
  const [handleTouched, setHandleTouched] = useState(false);
  const setName = (v: string) => {
    setNameState(v);
    if (!handleTouched) setHandle(v.trim() ? suggestHandle(v) : "", false);
  };
  const setHandle = (v: string, byHand = true) => {
    setHandleState(v);
    if (byHand) setHandleTouched(true);
  };
  const check = useHandleCheck(handle, null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/account", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ displayName: name, handle, onboard: true }) });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(body.error ?? "Couldn't save. Try again.");
      return;
    }
    if (me.waitlisted) {
      setStage("waitlist");
      return;
    }
    leave();
  }

  /** Close the sheet, and only once it has slid away show the page as it is now. */
  function leave() {
    setOpen(false);
    setTimeout(() => router.refresh(), 280);
  }

  const ready = name.trim().length > 0 && handle.length >= 3 && check.kind !== "bad" && check.kind !== "checking" && !busy;

  return (
    <Sheet open={open} onClose={() => {}} label="Welcome" dismissable={false}>
      <AutoHeight>
        <div key={stage} className="step-in px-6 pb-6 pt-7 md:px-7 md:pt-8">
          {stage === "name" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (ready) void save();
              }}
            >
              <div className="flex items-center gap-3.5">
                <Avatar src={me.avatarUrl} seed={me.seed} name={name} size={52} />
                <div className="min-w-0">
                  <h2 className="text-[19px] font-semibold tracking-[-0.02em]">Welcome to Kingmaker</h2>
                  <p className="mt-0.5 truncate text-[13px] text-muted">{me.identity ? `Signed in as ${me.identity}` : "Choose how you appear"}</p>
                </div>
              </div>
              <div className="mt-6">
                <ProfileFields name={name} setName={setName} handle={handle} setHandle={setHandle} check={check} />
              </div>
              {error ? <p className="step-in mt-2 text-[12.5px] text-down">{error}</p> : null}
              <button type="submit" disabled={!ready} className="tap mt-5 h-10 w-full rounded-[10px] bg-fg text-[13.5px] font-medium text-bg hover:opacity-90 disabled:opacity-40">
                {busy ? "Saving…" : "Continue"}
              </button>
            </form>
          ) : (
            <div className="flex flex-col items-center py-2 text-center">
              <span className="relative grid h-12 w-12 place-items-center rounded-2xl bg-raised">
                <span className="absolute h-2.5 w-2.5 animate-ping rounded-full bg-accent/50" />
                <span className="h-2.5 w-2.5 rounded-full bg-accent" />
              </span>
              <h2 className="mt-5 text-[17px] font-semibold tracking-[-0.015em]">You&apos;re on the list</h2>
              <p className="mt-1.5 max-w-[300px] text-[13px] leading-[1.55] text-muted">
                Kingmaker lets people in a few at a time. Look around meanwhile; your layout, watchlist and alerts start saving once you&apos;re in.
              </p>
              <button
                onClick={leave}
                className="tap mt-6 h-9 rounded-lg bg-fg px-5 text-[13px] font-medium text-bg hover:opacity-90"
              >
                Look around
              </button>
            </div>
          )}
        </div>
      </AutoHeight>
    </Sheet>
  );
}
