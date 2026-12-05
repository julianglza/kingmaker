"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import type { ViewerSummary } from "@/lib/viewer";
import { Avatar } from "./avatar";
import { Onboarding } from "./onboarding";
import { openSignIn } from "./open";
import { SignInSheet } from "./sign-in";

const ITEM = "tap flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] text-muted hover:bg-raised hover:text-fg";

/**
 * The foot of the sidebar: who is signed in, with Profile, Settings and Sign out above it. A guest
 * sees Sign in. With no sign-in set up (one person, local install) it links to the profile.
 */
export function AccountMenu({ me }: { me: ViewerSummary }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (me.kind === "guest") {
    return (
      <button onClick={() => openSignIn()} className="tap mx-2.5 mb-1 flex h-9 items-center gap-3 rounded-lg px-2.5 text-[13.5px] font-medium text-fg hover:bg-raised">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
          <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l4-4-4-4M14 12H4" />
        </svg>
        <span className="nav-label truncate">Sign in</span>
      </button>
    );
  }

  if (me.kind === "local") {
    return (
      <Link href="/profile" className="tap mx-2.5 mb-1 flex h-11 items-center gap-2.5 rounded-lg px-2 hover:bg-raised">
        <Avatar seed="local" name="You" size={24} />
        <span className="nav-label min-w-0 leading-tight">
          <span className="block truncate text-[13px] font-medium">This device</span>
          <span className="block truncate text-[11.5px] text-faint">No sign-in</span>
        </span>
      </Link>
    );
  }

  async function signOut() {
    setOpen(false);
    await supabaseBrowser().auth.signOut();
    router.refresh();
  }

  return (
    <div ref={box} className="relative mx-2.5 mb-1">
      {open ? (
        <div className="rise panel absolute bottom-[calc(100%+6px)] left-0 z-50 w-[220px] p-1.5 shadow-2xl shadow-black/50">
          <div className="px-2.5 pb-2 pt-1.5">
            <p className="truncate text-[13px] font-medium">{me.name ?? "Your account"}</p>
            {me.handle ? <p className="truncate text-[12px] text-faint">@{me.handle}</p> : null}
          </div>
          <div className="mb-1 h-px bg-line" />
          <Link href="/profile" className={ITEM}>
            Profile
          </Link>
          <Link href="/settings" className={ITEM}>
            Settings
          </Link>
          <div className="my-1 h-px bg-line" />
          <button onClick={signOut} className={ITEM}>
            Sign out
          </button>
        </div>
      ) : null}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`tap flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-raised ${open ? "bg-raised" : ""}`}
      >
        <Avatar src={me.avatarUrl} seed={me.seed} name={me.name} size={24} />
        <span className="nav-label min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[13px] font-medium">{me.name ?? "Your account"}</span>
          <span className="block truncate text-[11.5px] text-faint">{me.waitlisted ? "On the waitlist" : me.handle ? `@${me.handle}` : "Profile"}</span>
        </span>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="nav-label shrink-0 text-faint" aria-hidden>
          <path d="M5 6.5L8 3.5l3 3M5 9.5l3 3 3-3" />
        </svg>
      </button>
    </div>
  );
}

/** Sheets that belong to the whole app: sign-in, the first-visit step, and a failed sign-in's note. */
export function AccountLayer({ me }: { me: ViewerSummary }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const failed = params.get("signin") === "failed";

  useEffect(() => {
    if (!failed) return;
    // Drop the marker from the address, then offer to try again.
    router.replace(pathname);
    setTimeout(() => openSignIn("That sign-in didn't finish. Try again."), 300);
  }, [failed, pathname, router]);

  if (me.kind === "local") return null;
  return (
    <>
      <SignInSheet />
      {me.kind === "user" && !me.onboarded ? <Onboarding me={me} /> : null}
    </>
  );
}
