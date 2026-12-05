"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Avatar } from "@/components/account/avatar";
import { ProfileFields, useHandleCheck } from "@/components/account/profile-fields";
import { Sheet } from "@/components/account/sheet";
import { GoogleLogo } from "@/components/account/sign-in";
import { Pill } from "@/components/ui";
import type { SignInMethod, WalletRow } from "@/lib/account";
import { CHAIN_LABEL, shortAddress, type Chain } from "@/lib/identity";
import { supabaseBrowser } from "@/lib/supabase/browser";

export function ChainGlyph({ chain, size = 16 }: { chain: Chain; size?: number }) {
  if (chain === "ethereum") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted">
        <path d="M8 1.5L3.8 8.3 8 10.8l4.2-2.5L8 1.5z" fill="currentColor" opacity="0.9" />
        <path d="M8 11.7L3.8 9.2 8 14.5l4.2-5.3L8 11.7z" fill="currentColor" opacity="0.6" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <defs>
        <linearGradient id="sol-g" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#9945FF" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <path d="M4.2 10.6h9.3l-1.7 1.9H2.5zM4.2 3.5h9.3l-1.7 1.9H2.5zM11.8 7.05H2.5l1.7 1.9h9.3z" fill="url(#sol-g)" />
    </svg>
  );
}

const panelHead = "flex h-10 items-center gap-2 border-b border-line px-3.5";

interface HeroData {
  local: boolean;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  seed: string;
  joined: string | null;
  plan: string | null;
  admin: boolean;
  waitlisted: boolean;
}

/** Who you are: photo, name and handle, editable in place. */
export function Hero({ me }: { me: HeroData }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(me.name ?? "");
  const [handle, setHandle] = useState(me.handle ?? "");
  const check = useHandleCheck(handle, me.handle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/account", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ displayName: name, handle }) });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(body.error ?? "Couldn't save.");
      return;
    }
    setEditing(false);
    router.refresh();
  }

  const joined = me.joined ? new Date(me.joined).toLocaleDateString("en-US", { month: "long", year: "numeric" }) : null;
  const changed = name.trim() !== (me.name ?? "") || handle !== (me.handle ?? "");

  return (
    <section className="panel settle mb-2.5 overflow-hidden">
      <div className="flex flex-wrap items-center gap-4 p-5">
        <Avatar src={me.avatarUrl} seed={me.seed} name={editing ? name : me.name} size={64} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[20px] font-semibold tracking-[-0.02em]">{me.name ?? "Unnamed"}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
            {me.local ? <span>Sign-in isn&apos;t set up on this install, so everything is kept for this machine.</span> : null}
            {me.handle ? <span>@{me.handle}</span> : null}
            {joined ? (
              <>
                {me.handle ? <span className="text-faint">·</span> : null}
                <span>Joined {joined}</span>
              </>
            ) : null}
          </p>
          {!me.local ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {me.waitlisted ? <Pill tone="warn">On the waitlist</Pill> : <Pill>{me.plan === "free" || !me.plan ? "Free plan" : me.plan}</Pill>}
              {me.admin ? <Pill tone="accent">Admin</Pill> : null}
            </div>
          ) : null}
        </div>
        {!me.local && !editing ? (
          <button onClick={() => setEditing(true)} className="tap h-8 rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong">
            Edit profile
          </button>
        ) : null}
      </div>
      <div className="expand" data-open={editing}>
        <div>
          <form
            className="border-t border-line p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="max-w-[420px]">
              <ProfileFields name={name} setName={setName} handle={handle} setHandle={setHandle} check={check} />
              {error ? <p className="step-in mt-1 text-[12.5px] text-down">{error}</p> : null}
              <div className="mt-4 flex gap-2">
                <button type="submit" disabled={busy || !changed || !name.trim() || check.kind === "bad" || check.kind === "checking"} className="tap h-9 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90 disabled:opacity-40">
                  {busy ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setName(me.name ?? "");
                    setHandle(me.handle ?? "");
                    setError(null);
                  }}
                  className="tap h-9 rounded-lg px-4 text-[13px] text-muted hover:bg-raised hover:text-fg"
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}

/** The ways into this account. Google can be added to an account made another way. */
export function Methods({ methods }: { methods: SignInMethod[] }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasGoogle = methods.some((m) => m.provider === "google");

  async function linkGoogle() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabaseBrowser().auth.linkIdentity({ provider: "google", options: { redirectTo: `${window.location.origin}/auth/callback?next=/profile` } });
    if (err) {
      setBusy(false);
      setError(/manual linking/i.test(err.message) ? "Adding Google to an account isn't switched on yet." : err.message);
    }
  }

  return (
    <section className="panel settle overflow-hidden">
      <div className={panelHead}>
        <h3 className="text-[12.5px] font-medium">Sign-in methods</h3>
        <span className="num ml-auto text-[11px] text-faint">{methods.length}</span>
      </div>
      <ul>
        {methods.map((m, i) => (
          <li key={`${m.provider}-${i}`} className="stagger flex min-h-[52px] items-center gap-3 border-b border-line px-3.5 py-2" style={{ "--i": i } as React.CSSProperties}>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-raised">
              {m.provider === "google" ? (
                <GoogleLogo size={15} />
              ) : m.provider === "wallet" && m.chain ? (
                <ChainGlyph chain={m.chain} />
              ) : (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="text-muted" aria-hidden>
                  <rect x="1.5" y="3" width="13" height="10" rx="2" />
                  <path d="M2 4l6 5 6-5" />
                </svg>
              )}
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13.5px] font-medium">{m.provider === "google" ? "Google" : m.provider === "email" ? "Email code" : `${m.chain ? CHAIN_LABEL[m.chain] : ""} wallet`}</span>
              <span className={`mt-0.5 block truncate text-[12px] text-muted ${m.provider === "wallet" ? "num" : ""}`} title={m.address}>
                {m.label}
              </span>
            </span>
            <span className="text-[11.5px] text-faint">Since {new Date(m.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
          </li>
        ))}
      </ul>
      {!hasGoogle ? (
        <div className="px-3.5 py-3">
          <button onClick={linkGoogle} disabled={busy} className="tap flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-[12.5px] hover:border-line-strong disabled:opacity-50">
            <GoogleLogo size={13} />
            {busy ? "Opening Google…" : "Add Google"}
          </button>
          {error ? <p className="step-in mt-2 text-[12px] text-down">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

/** Wallets on the account: the one signed in with (verified), and any added to watch. */
export function Wallets({ wallets, editable }: { wallets: WalletRow[]; editable: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const act = (fn: () => Promise<Response>, hide?: string) =>
    start(async () => {
      if (hide) setHidden((h) => new Set(h).add(hide));
      await fn();
      router.refresh();
    });

  const list = wallets.filter((w) => !hidden.has(w.id));
  return (
    <section className="panel settle overflow-hidden">
      <div className={panelHead}>
        <h3 className="text-[12.5px] font-medium">Wallets</h3>
        <span className="num ml-auto text-[11px] text-faint">{list.length}</span>
      </div>
      {list.length === 0 ? (
        <p className="px-3.5 py-5 text-[12.5px] leading-[1.55] text-muted">No wallet yet. Connect or paste a Solana address under Portfolio to see your holdings beside what your sources say about them.</p>
      ) : (
        <ul className={pending ? "opacity-80 transition-opacity" : "transition-opacity"}>
          {list.map((w, i) => (
            <li key={w.id} className="stagger group flex min-h-[52px] items-center gap-3 border-b border-line px-3.5 py-2 last:border-b-0" style={{ "--i": i } as React.CSSProperties}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-raised">
                <ChainGlyph chain={w.network} />
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="num block truncate text-[13.5px] font-medium" title={w.address}>
                  {shortAddress(w.address)}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted">
                  {CHAIN_LABEL[w.network]} · {w.verified ? "Signed in with" : "Watched"}
                </span>
              </span>
              {w.is_primary ? <Pill tone="accent">Primary</Pill> : null}
              {editable && !w.is_primary && w.network === "solana" ? (
                <button onClick={() => act(() => fetch("/api/account/wallets", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: w.id }) }))} className="tap h-7 rounded-lg px-2.5 text-[12px] text-muted opacity-100 hover:bg-raised hover:text-fg md:opacity-0 md:group-hover:opacity-100">
                  Make primary
                </button>
              ) : null}
              {editable && !w.verified ? (
                <button
                  onClick={() => act(() => fetch(`/api/account/wallets?id=${w.id}`, { method: "DELETE" }), w.id)}
                  aria-label={`Remove ${shortAddress(w.address)}`}
                  className="tap grid h-7 w-7 place-items-center rounded-lg text-faint opacity-100 hover:bg-raised hover:text-down md:opacity-0 md:group-hover:opacity-100"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Sign out, and closing the account for good. */
export function AccountActions({ handle }: { handle: string | null }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = handle ?? "delete";

  async function signOut(scope: "local" | "global") {
    await supabaseBrowser().auth.signOut({ scope });
    router.push("/");
    router.refresh();
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/account", { method: "DELETE" });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setBusy(false);
      setError(body.error ?? "Couldn't delete the account.");
      return;
    }
    await supabaseBrowser().auth.signOut({ scope: "local" }).catch(() => {});
    router.push("/");
    router.refresh();
  }

  const row = "flex min-h-[56px] flex-wrap items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0";
  return (
    <section className="panel settle overflow-hidden">
      <div className={row}>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13.5px] font-medium">Sign out</span>
          <span className="mt-0.5 block text-[12px] text-muted">On this device, or everywhere you&apos;re signed in.</span>
        </span>
        <button onClick={() => signOut("global")} className="tap h-8 rounded-lg px-3 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
          Everywhere
        </button>
        <button onClick={() => signOut("local")} className="tap h-8 rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong">
          Sign out
        </button>
      </div>
      <div className={row}>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13.5px] font-medium">Delete account</span>
          <span className="mt-0.5 block text-[12px] text-muted">Removes your profile, layout, watchlist, wallets and alerts. This can&apos;t be undone.</span>
        </span>
        <button onClick={() => setConfirming(true)} className="tap h-8 rounded-lg px-3.5 text-[12.5px] text-down hover:bg-down-soft">
          Delete account
        </button>
      </div>

      <Sheet open={confirming} onClose={() => !busy && setConfirming(false)} label="Delete account" dismissable={!busy}>
        <form
          className="px-6 pb-6 pt-7"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed === word) void remove();
          }}
        >
          <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Delete your account?</h2>
          <p className="mt-1.5 text-[13px] leading-[1.55] text-muted">
            Your profile, home layout, watchlist, wallets and alerts are deleted for good. Type <span className="num text-fg">{word}</span> to confirm.
          </p>
          <input data-autofocus value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} className="num mt-4 h-10 w-full rounded-[10px] border border-line bg-bg px-3 text-[13.5px] outline-none focus:border-line-strong" aria-label="Confirmation" />
          {error ? <p className="step-in mt-2 text-[12.5px] text-down">{error}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="tap h-9 rounded-lg px-4 text-[13px] text-muted hover:bg-raised hover:text-fg">
              Keep account
            </button>
            <button type="submit" disabled={typed !== word || busy} className="tap h-9 rounded-lg bg-down px-4 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-35">
              {busy ? "Deleting…" : "Delete for good"}
            </button>
          </div>
        </form>
      </Sheet>
    </section>
  );
}
