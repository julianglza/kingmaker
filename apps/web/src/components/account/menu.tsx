"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { viewAsMember } from "@/app/view-actions";
import { supabaseBrowser } from "@/lib/supabase/browser";
import type { ViewerSummary } from "@/lib/viewer";
import { Avatar } from "./avatar";
import { Onboarding } from "./onboarding";
import { openSignIn } from "./open";
import { loadFresh } from "./session";
import { SignInSheet } from "./sign-in";

const ITEM = "tap flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] text-muted hover:bg-raised hover:text-fg";

/**
 * The foot of the sidebar: who is signed in, with Profile, Settings and Sign out above it. A guest
 * sees Sign in. With no sign-in set up (one person, local install) it links to the profile.
 */
export function AccountMenu({ me }: { me: ViewerSummary }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  /**
   * The menu sits in its own layer, so the sidebar cannot clip it: above the button and as wide as
   * it when the sidebar is open, beside the button when it is collapsed to icons.
   */
  const toggle = () => {
    if (open) return setOpen(false);
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const collapsed = document.documentElement.dataset.nav === "collapsed";
    setPlace(
      collapsed
        ? { left: r.right + 8, bottom: window.innerHeight - r.bottom, width: 236, transformOrigin: "bottom left" }
        : { left: r.left, bottom: window.innerHeight - r.top + 6, width: Math.max(r.width, 220), transformOrigin: "bottom center" },
    );
    setOpen(true);
  };
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("resize", onResize);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  if (me.kind === "guest") {
    return (
      <button onClick={() => openSignIn()} className="tap mx-2.5 mb-1.5 flex h-9 items-center gap-3 rounded-lg bg-fg px-2.5 text-[13.5px] font-medium text-bg hover:opacity-90">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
          <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l4-4-4-4M14 12H4" />
        </svg>
        <span className="nav-label truncate">Sign in</span>
      </button>
    );
  }

  if (me.kind === "local") {
    return (
      <div className="mx-2.5 mb-1">
        <Link href="/profile" className="tap flex h-11 items-center gap-2.5 rounded-lg px-2 hover:bg-raised">
          <Avatar seed="local" name="You" size={24} />
          <span className="nav-label min-w-0 leading-tight">
            <span className="block truncate text-[13px] font-medium">This device</span>
            <span className="block truncate text-[11.5px] text-faint">No sign-in</span>
          </span>
        </Link>
        <button
          onClick={async () => {
            await viewAsMember(!me.previewing);
            router.refresh();
          }}
          className="nav-label tap mt-0.5 flex h-8 w-full items-center rounded-lg px-2 text-[12px] text-faint hover:bg-raised hover:text-fg"
        >
          {me.previewing ? "Back to admin view" : "View as a member"}
        </button>
      </div>
    );
  }

  async function signOut() {
    setOpen(false);
    await supabaseBrowser().auth.signOut();
    loadFresh();
  }

  return (
    <div className="mx-2.5 mb-1">
      <button
        ref={trigger}
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`tap flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-raised ${open ? "bg-raised" : ""}`}
      >
        <Avatar src={me.avatarUrl} seed={me.seed} name={me.name} size={24} />
        <span className="nav-label min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[13px] font-medium">{me.name ?? me.identity ?? "Your account"}</span>
          <span className="block truncate text-[11.5px] text-faint">{me.waitlisted ? "On the waitlist" : me.handle ? `@${me.handle}` : "Profile"}</span>
        </span>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="nav-label shrink-0 text-faint" aria-hidden>
          <path d="M5 6.5L8 3.5l3 3M5 9.5l3 3 3-3" />
        </svg>
      </button>
      {open && place
        ? createPortal(
            <div
              ref={box}
              role="menu"
              style={place}
              className="rise panel floating fixed z-[90] p-1.5 shadow-[0_20px_60px_-12px_rgb(0_0_0/0.65)]"
            >
              <div className="flex items-center gap-2.5 px-2 pb-2.5 pt-1.5">
                <Avatar src={me.avatarUrl} seed={me.seed} name={me.name} size={32} />
                <span className="min-w-0 leading-tight">
                  <span className="block truncate text-[13.5px] font-medium">{me.name ?? "Your account"}</span>
                  <span className="block truncate text-[12px] text-faint">{me.identity ?? (me.handle ? `@${me.handle}` : "")}</span>
                </span>
              </div>
              <div className="mb-1 h-px bg-line" />
              <Link href="/profile" role="menuitem" className={ITEM} onClick={() => setOpen(false)}>
                <MenuIcon d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0" />
                Profile
              </Link>
              {me.admin ? (
                <Link href="/settings" role="menuitem" className={ITEM} onClick={() => setOpen(false)}>
                  <MenuIcon d="M4 7h10m4 0h2M4 17h4m4 0h8M14 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM8 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0z" />
                  Settings
                </Link>
              ) : null}
              {me.canPreview ? (
                <button
                  role="menuitem"
                  className={ITEM}
                  onClick={async () => {
                    setOpen(false);
                    await viewAsMember(!me.previewing);
                    router.refresh();
                  }}
                >
                  <MenuIcon d={me.previewing ? "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" : "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"} />
                  {me.previewing ? "Back to admin view" : "View as a member"}
                </button>
              ) : null}
              <div className="my-1 h-px bg-line" />
              <button role="menuitem" onClick={signOut} className={ITEM}>
                <MenuIcon d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 16l4-4-4-4M19 12H9" />
                Sign out
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function MenuIcon({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d={d} />
    </svg>
  );
}

/**
 * While the admin views the app as a member, a slim bar says so on every page, so a missing admin
 * control is never mistaken for a bug, and it switches back in one click.
 */
export function PreviewBar({ me }: { me: ViewerSummary }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (!me.previewing) return null;
  return (
    <div className="sticky top-0 z-40 flex h-9 items-center justify-center gap-3 border-b border-accent/25 bg-accent-soft px-3 text-[12.5px] backdrop-blur-xl">
      <span className="truncate text-fg">
        <span className="sm:hidden">Viewing as a member</span>
        <span className="hidden sm:inline">You are seeing the app as a member does.</span>
      </span>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await viewAsMember(false);
          router.refresh();
          setBusy(false);
        }}
        className="tap shrink-0 rounded-md px-2 py-0.5 font-medium text-accent hover:bg-accent/15 disabled:opacity-50"
      >
        Back to admin view
      </button>
    </div>
  );
}

/** Sheets that belong to the whole app: sign-in, the first-visit step, and a failed sign-in's note. */
export function AccountLayer({ me, google }: { me: ViewerSummary; google: boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const note = params.get("signin");
  const guest = me.kind === "guest";

  useEffect(() => {
    if (note !== "failed" && note !== "wallet" && note !== "waitlist") return;
    // Drop the marker from the address, then offer to try again, (arriving from a wallet app's
    // link) open straight on the list of wallets, or (a Google sign-in turned away at the front
    // door) say they are on the waitlist.
    router.replace(pathname);
    if (note === "failed") setTimeout(() => openSignIn("That sign-in didn't finish. Try again."), 300);
    else if (note === "waitlist") setTimeout(() => openSignIn(undefined, "waitlisted"), 300);
    else if (guest) setTimeout(() => openSignIn(undefined, "wallets"), 300);
  }, [note, guest, pathname, router]);

  if (me.kind === "local") return null;
  return (
    <>
      <SignInSheet google={google} />
      {me.kind === "user" && !me.onboarded ? <Onboarding me={me} /> : null}
    </>
  );
}
