"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ChainGlyph } from "@/components/account/chain-glyph";
import { ProfileFields, useHandleCheck } from "@/components/account/profile-fields";
import { Sheet } from "@/components/account/sheet";
import { GoogleLogo } from "@/components/account/sign-in";
import { Pill } from "@/components/ui";
import type { SignInMethod } from "@/lib/account";
import { CHAIN_LABEL, shortAddress, type Chain } from "@/lib/identity";
import { supabaseBrowser } from "@/lib/supabase/browser";

export interface HeroData {
  local: boolean;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  seed: string;
  joined: string | null;
  admin: boolean;
  waitlisted: boolean;
  /** The sign-in wallet, shown as a chip that copies the full address. */
  wallet: { chain: Chain; address: string } | null;
  email: string | null;
}

function CopyChip({ chain, address }: { chain: Chain; address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        await navigator.clipboard.writeText(address).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      title="Copy address"
      className="tap flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-[12px] text-muted hover:border-line-strong hover:text-fg"
    >
      <ChainGlyph chain={chain} size={12} />
      <span className="num">{shortAddress(address)}</span>
      <span className="relative grid h-3 w-3 place-items-center" aria-hidden>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={`absolute transition-[opacity,transform] duration-300 ease-out-soft ${copied ? "scale-75 opacity-0" : "opacity-100"}`}>
          <rect x="5" y="5" width="8.5" height="8.5" rx="2" />
          <path d="M11 5V4a1.5 1.5 0 0 0-1.5-1.5h-5A1.5 1.5 0 0 0 3 4v5.5A1.5 1.5 0 0 0 4.5 11H5" />
        </svg>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={`absolute text-up transition-[opacity,transform] duration-300 ease-out-soft ${copied ? "opacity-100" : "scale-75 opacity-0"}`}>
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      </span>
      <span className="sr-only">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** Who you are: photo, name, handle and how you signed in, editable in place. */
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
    <section className="panel settle overflow-hidden">
      <div className="flex items-center gap-4 p-5">
        <Avatar src={me.avatarUrl} seed={me.seed} name={editing ? name : me.name} size={64} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[20px] font-semibold tracking-[-0.02em]">{me.name ?? "Unnamed"}</h2>
            {me.admin && !me.local ? <Pill tone="accent">Admin</Pill> : null}
            {me.waitlisted ? <Pill tone="warn">Waitlist</Pill> : null}
          </div>
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {me.local ? "Sign-in isn't set up here, so everything is kept on this machine." : [me.handle ? `@${me.handle}` : null, joined ? `Joined ${joined}` : null].filter(Boolean).join(" · ")}
          </p>
          {me.wallet || me.email ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {me.wallet ? <CopyChip chain={me.wallet.chain} address={me.wallet.address} /> : null}
              {me.email ? <span className="flex h-7 items-center rounded-full border border-line px-2.5 text-[12px] text-muted">{me.email}</span> : null}
            </div>
          ) : null}
        </div>
        {!me.local && !editing ? (
          <button onClick={() => setEditing(true)} className="tap h-8 shrink-0 self-start rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong">
            Edit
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
            <div className="max-w-[400px]">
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

const sectionHead = "flex h-12 items-center border-b border-line px-4";
const row = "flex min-h-[56px] items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0";

function MethodIcon({ m }: { m: Pick<SignInMethod, "provider" | "chain"> }) {
  return (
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
  );
}

/** The ways into this account, and adding Google to one made with a wallet or an email. */
export function SignIn({ methods }: { methods: SignInMethod[] }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasGoogle = methods.some((m) => m.provider === "google");

  async function linkGoogle() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabaseBrowser().auth.linkIdentity({ provider: "google", options: { redirectTo: `${window.location.origin}/auth/callback?next=/profile` } });
    if (err) {
      setBusy(false);
      setError(/manual linking|provider is not enabled|unsupported provider/i.test(err.message) ? "Google sign-in isn't switched on yet." : err.message);
    }
  }

  return (
    <section className="panel settle overflow-hidden">
      <div className={sectionHead}>
        <h3 className="text-[13px] font-medium">Sign-in</h3>
      </div>
      <ul>
        {methods.map((m, i) => (
          <li key={`${m.provider}-${i}`} className={row}>
            <MethodIcon m={m} />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13.5px] font-medium">{m.provider === "google" ? "Google" : m.provider === "email" ? "Email code" : `${m.chain ? CHAIN_LABEL[m.chain] : ""} wallet`}</span>
              <span className={`mt-0.5 block truncate text-[12px] text-muted ${m.provider === "wallet" ? "num" : ""}`} title={m.address}>
                {m.label}
              </span>
            </span>
            <span className="text-[11.5px] text-faint">Since {new Date(m.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
          </li>
        ))}
        {!hasGoogle ? (
          <li className={row}>
            <MethodIcon m={{ provider: "google" }} />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block text-[13.5px] font-medium">Google</span>
              <span className="mt-0.5 block text-[12px] text-muted">{error ?? "Also sign in with your Google account"}</span>
            </span>
            <button onClick={linkGoogle} disabled={busy} className="tap h-8 rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong disabled:opacity-50">
              {busy ? "Opening…" : "Connect"}
            </button>
          </li>
        ) : null}
      </ul>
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

  return (
    <section className="panel settle overflow-hidden">
      <div className={sectionHead}>
        <h3 className="text-[13px] font-medium">Account</h3>
      </div>
      <div className={row}>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13.5px] font-medium">Sign out</span>
          <button onClick={() => signOut("global")} className="mt-0.5 text-[12px] text-muted hover:text-fg">
            Or sign out on every device
          </button>
        </span>
        <button onClick={() => signOut("local")} className="tap h-8 rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong">
          Sign out
        </button>
      </div>
      <div className={row}>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13.5px] font-medium">Delete account</span>
          <span className="mt-0.5 block text-[12px] text-muted">Your profile, layout, watchlist, wallets and alerts, for good.</span>
        </span>
        <button onClick={() => setConfirming(true)} className="tap h-8 rounded-lg px-3.5 text-[12.5px] text-down hover:bg-down-soft">
          Delete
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
          <input data-autofocus data-1p-ignore value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} className="num mt-4 h-10 w-full rounded-[10px] border border-line bg-bg px-3 text-[13.5px] outline-none focus:border-line-strong" aria-label="Confirmation" />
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
