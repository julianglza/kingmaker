"use client";

import { useEffect, useState } from "react";
import { handleProblem } from "@/lib/identity";

export type HandleState = { kind: "idle" } | { kind: "checking" } | { kind: "ok" } | { kind: "bad"; problem: string };

/** Checks a handle as it is typed: rules here at once, availability with the server after a pause. */
export function useHandleCheck(handle: string, current: string | null): HandleState {
  const [state, setState] = useState<HandleState>({ kind: "idle" });
  useEffect(() => {
    const h = handle.trim().replace(/^@/, "").toLowerCase();
    if (h === "" || h === current) {
      setState({ kind: "idle" });
      return;
    }
    const problem = handleProblem(h);
    if (problem) {
      setState({ kind: "bad", problem });
      return;
    }
    setState({ kind: "checking" });
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/account/handle?h=${encodeURIComponent(h)}`, { signal: ctrl.signal });
        const body = (await res.json()) as { ok?: boolean; problem?: string };
        setState(body.ok ? { kind: "ok" } : { kind: "bad", problem: body.problem ?? "Not available" });
      } catch {
        // Aborted by the next keystroke, or offline: saving checks again.
      }
    }, 350);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [handle, current]);
  return state;
}

const input = "h-10 w-full rounded-[10px] border border-line bg-bg px-3 text-[13.5px] text-fg outline-none transition-colors placeholder:text-faint hover:border-line-strong focus:border-line-strong";

/** Name and handle, as the first-visit step and the profile's edit form both ask for them. */
export function ProfileFields({ name, setName, handle, setHandle, check, nameError }: { name: string; setName: (v: string) => void; handle: string; setHandle: (v: string) => void; check: HandleState; nameError?: string | null }) {
  return (
    <div className="flex flex-col gap-3.5">
      <label className="flex flex-col gap-1.5">
        <span className="label">Name</span>
        <input data-autofocus data-1p-ignore data-lpignore="true" value={name} maxLength={40} autoComplete="name" onChange={(e) => setName(e.target.value)} placeholder="Your name" className={input} />
        {nameError ? <span className="text-[12px] text-down">{nameError}</span> : null}
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="label">Handle</span>
        <span className={`${input} field-frame flex items-center gap-0.5`}>
          <span className="text-faint">@</span>
          <input
            data-1p-ignore
            data-lpignore="true"
            autoComplete="off"
            value={handle}
            maxLength={20}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setHandle(e.target.value.replace(/^@/, "").toLowerCase().replace(/[^a-z0-9_]/g, ""))}
            placeholder="handle"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
          />
          <span className="grid w-4 shrink-0 place-items-center" aria-hidden>
            {check.kind === "checking" ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-faint" /> : null}
            {check.kind === "ok" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="step-in text-up">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            ) : null}
          </span>
        </span>
        <span className={`min-h-[16px] text-[12px] transition-colors ${check.kind === "bad" ? "text-down" : "text-faint"}`} aria-live="polite">
          {check.kind === "bad" ? check.problem : check.kind === "ok" ? "Available" : "Letters, numbers and underscores"}
        </span>
      </label>
    </div>
  );
}
