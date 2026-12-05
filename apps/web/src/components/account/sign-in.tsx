"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mark } from "@/components/nav";
import { CHAIN_LABEL } from "@/lib/identity";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { onOpenSignIn } from "./open";
import { AutoHeight, Sheet } from "./sheet";
import { mobileWalletLinks, walletError, watchWallets, type FoundWallet } from "./wallets";

const CODE_LENGTH = 6;
const RESEND_AFTER = 60;
/** Shown by the wallet when it asks to sign. One line: wallets reject line breaks in it. */
const STATEMENT = "Sign in to Kingmaker. This is free and does not send a transaction.";

type Step = { kind: "choose" } | { kind: "code"; email: string } | { kind: "wallet"; wallet: FoundWallet } | { kind: "done" };

export function GoogleLogo({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className="spin" aria-hidden>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
      <path d="M14.2 8A6.2 6.2 0 0 0 8 1.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function WalletIcon({ wallet, size = 22 }: { wallet: Pick<FoundWallet, "icon" | "name">; size?: number }) {
  if (wallet.icon) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={wallet.icon} alt="" width={size} height={size} className="shrink-0 rounded-[6px]" />;
  }
  return (
    <span style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-[6px] bg-raised text-muted">
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
        <rect x="1.5" y="3.5" width="13" height="10" rx="2" />
        <path d="M10.5 8.5h1.5M1.5 6h11" />
      </svg>
    </span>
  );
}

const friendlyAuthError = (message: string, step: "send" | "verify" = "send") => {
  if (/rate limit|too many|security purposes/i.test(message)) return "Too many tries. Wait a minute, then try again.";
  if (/api key|apikey|jwt|unauthorized/i.test(message)) return "Sign-in isn't set up correctly yet. Try again later.";
  if (step === "verify" && /expired|invalid|token/i.test(message)) return "That code didn't work. Check it, or send a new one.";
  if (/email address .* invalid|invalid email/i.test(message)) return "That email address doesn't look right.";
  if (/provider is not enabled|unsupported provider/i.test(message)) return "This sign-in option isn't switched on yet.";
  if (/signups not allowed/i.test(message)) return "New accounts are closed right now.";
  return message || "Something went wrong. Try again.";
};

/**
 * The sign-in sheet, mounted once in the layout and opened from anywhere with openSignIn(). Three
 * ways in: Google, a code sent by email, or a wallet signing a message. Signing in makes the
 * account the first time; there is no separate sign-up.
 */
export function SignInSheet() {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which option the error came from, so it shows beside that option.
  const [errorAt, setErrorAt] = useState<"top" | "wallet">("top");
  const [wallets, setWallets] = useState<FoundWallet[]>([]);
  const [resendIn, setResendIn] = useState(0);
  const [mobile, setMobile] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(
    () =>
      onOpenSignIn((why) => {
        setReason(why ?? null);
        setStep({ kind: "choose" });
        setError(null);
        setBusy(null);
        setOpen(true);
      }),
    [],
  );

  useEffect(() => {
    if (!open) return;
    setMobile(/Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
    return watchWallets(setWallets);
  }, [open]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const close = useCallback(() => setOpen(false), []);

  /** Signed in: a short tick, then the page reloads its data as the new person. */
  const finish = useCallback(() => {
    setStep({ kind: "done" });
    setBusy(null);
    setTimeout(() => {
      setOpen(false);
      router.refresh();
    }, 750);
  }, [router]);

  async function google() {
    setBusy("google");
    setError(null);
    setErrorAt("top");
    const next = encodeURIComponent(pathname || "/");
    const { error: err } = await supabaseBrowser().auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${window.location.origin}/auth/callback?next=${next}` } });
    if (err) {
      setBusy(null);
      setError(friendlyAuthError(err.message));
    }
    // Otherwise the browser is on its way to Google.
  }

  async function sendCode(address = email) {
    const value = address.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setErrorAt("top");
      setError("Enter a valid email address.");
      return;
    }
    setBusy("email");
    setError(null);
    setErrorAt("top");
    const { error: err } = await supabaseBrowser().auth.signInWithOtp({
      email: value,
      options: { shouldCreateUser: true, emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(pathname || "/")}` },
    });
    setBusy(null);
    if (err) {
      setError(friendlyAuthError(err.message));
      return;
    }
    setCode("");
    setResendIn(RESEND_AFTER);
    setStep({ kind: "code", email: value });
    setTimeout(() => codeInput.current?.focus(), 380);
  }

  async function verify(token: string, address: string) {
    setBusy("verify");
    setError(null);
    const { error: err } = await supabaseBrowser().auth.verifyOtp({ email: address, token, type: "email" });
    if (err) {
      setBusy(null);
      setCode("");
      setError(friendlyAuthError(err.message, "verify"));
      codeInput.current?.focus();
      return;
    }
    finish();
  }

  async function connect(wallet: FoundWallet) {
    setStep({ kind: "wallet", wallet });
    setBusy("wallet");
    setError(null);
    try {
      const prepared = await wallet.prepare();
      const { error: err } =
        prepared.chain === "solana"
          ? await supabaseBrowser().auth.signInWithWeb3({ chain: "solana", wallet: prepared.wallet, statement: STATEMENT })
          : await supabaseBrowser().auth.signInWithWeb3({ chain: "ethereum", wallet: prepared.wallet, statement: STATEMENT });
      if (err) throw err;
      finish();
    } catch (err) {
      setBusy(null);
      setErrorAt("wallet");
      setError(walletError(err, wallet.name));
    }
  }

  const sol = wallets.filter((w) => w.chain === "solana");
  const eth = wallets.filter((w) => w.chain === "ethereum");

  return (
    <Sheet open={open} onClose={close} label="Sign in" dismissable={step.kind !== "done"}>
      <AutoHeight>
        <div key={step.kind} className="step-in px-6 pb-6 pt-7 md:px-7 md:pt-8">
          {step.kind === "choose" ? (
            <>
              <span className="grid h-10 w-10 place-items-center rounded-[12px] border border-line bg-raised text-fg">
                <Mark size={19} />
              </span>
              <h2 className="mt-5 text-[19px] font-semibold tracking-[-0.02em]">Sign in to Kingmaker</h2>
              <p className="mt-1 text-[13.5px] leading-[1.5] text-muted">{reason ?? "Your home, watchlist, wallet and alerts, on every device."}</p>

              <button onClick={google} disabled={busy !== null} className="tap mt-6 flex h-10 w-full items-center justify-center gap-2.5 rounded-[10px] bg-fg text-[13.5px] font-medium text-bg hover:opacity-90 disabled:opacity-60">
                {busy === "google" ? <Spinner /> : <GoogleLogo />}
                Continue with Google
              </button>

              <form
                className="field-frame mt-2.5 flex h-10 items-center rounded-[10px] border border-line bg-bg pl-3 pr-1 transition-colors hover:border-line-strong"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendCode();
                }}
              >
                <input
                  data-autofocus
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="you@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-faint"
                  aria-label="Email"
                />
                <button type="submit" disabled={busy !== null || email.trim() === ""} className="tap flex h-8 items-center gap-1.5 rounded-[7px] px-3 text-[12.5px] font-medium text-fg hover:bg-raised disabled:text-faint disabled:hover:bg-transparent">
                  {busy === "email" ? <Spinner size={12} /> : null}
                  Email me a code
                </button>
              </form>
              <div className="expand" data-open={error !== null && errorAt === "top"}>
                <div>
                  <p role="alert" className="pt-2 text-[12.5px] text-down">
                    {errorAt === "top" ? error : null}
                  </p>
                </div>
              </div>

              <div className="my-5 flex items-center gap-3 text-[11.5px] text-faint">
                <span className="h-px flex-1 bg-line" />
                or use a wallet
                <span className="h-px flex-1 bg-line" />
              </div>

              {wallets.length > 0 ? (
                <ul className="-mx-2">
                  {[...sol, ...eth].map((w, i) => (
                    <li key={w.id} className="stagger" style={{ "--i": i } as React.CSSProperties}>
                      <button onClick={() => connect(w)} disabled={busy !== null} className="tap press-row flex h-11 w-full items-center gap-3 rounded-[10px] px-2 text-left hover:bg-raised disabled:opacity-50">
                        <WalletIcon wallet={w} />
                        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{w.name}</span>
                        <span className="rounded-md bg-raised px-1.5 py-0.5 text-[11px] text-muted">{CHAIN_LABEL[w.chain]}</span>
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-faint" aria-hidden>
                          <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : mobile ? (
                <div>
                  <p className="text-[12.5px] leading-[1.5] text-muted">Open Kingmaker in your wallet&apos;s browser to sign in with it.</p>
                  <div className="mt-2.5 grid grid-cols-3 gap-2">
                    {mobileWalletLinks(typeof window === "undefined" ? "" : window.location.href).map((l) => (
                      <a key={l.name} href={l.href} className="tap flex h-9 items-center justify-center rounded-[10px] border border-line text-[12.5px] font-medium hover:border-line-strong">
                        {l.name}
                      </a>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="rounded-[10px] bg-raised/60 px-3.5 py-3 text-[12.5px] leading-[1.5] text-muted">
                  No wallet found in this browser. Install{" "}
                  <a href="https://phantom.com/download" target="_blank" rel="noreferrer" className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">
                    Phantom
                  </a>{" "}
                  for Solana or{" "}
                  <a href="https://metamask.io/download" target="_blank" rel="noreferrer" className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">
                    MetaMask
                  </a>{" "}
                  for Ethereum, then come back.
                </p>
              )}

              {error && errorAt === "wallet" ? <p className="step-in mt-4 text-[12.5px] text-down">{error}</p> : null}

              <p className="mt-6 text-[11.5px] leading-[1.5] text-faint">
                By continuing you agree to the{" "}
                <Link href="/terms" onClick={close} className="text-muted hover:text-fg">
                  Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" onClick={close} className="text-muted hover:text-fg">
                  Privacy Policy
                </Link>
                .
              </p>
            </>
          ) : step.kind === "code" ? (
            <>
              <button
                onClick={() => {
                  setStep({ kind: "choose" });
                  setError(null);
                }}
                className="tap -ml-2 flex h-8 items-center gap-1 rounded-lg px-2 text-[12.5px] text-muted hover:bg-raised hover:text-fg"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                  <path d="M10 3.5L5.5 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Back
              </button>
              <h2 className="mt-4 text-[19px] font-semibold tracking-[-0.02em]">Check your email</h2>
              <p className="mt-1 text-[13.5px] leading-[1.5] text-muted">
                We sent a {CODE_LENGTH}-digit code to <span className="text-fg">{step.email}</span>.
              </p>

              {/* One real input carries the code (paste and the phone's code autofill work); the boxes draw it. */}
              <label className="relative mt-6 block cursor-text">
                <input
                  ref={codeInput}
                  data-autofocus
                  value={code}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={CODE_LENGTH}
                  disabled={busy === "verify"}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                    setCode(v);
                    setError(null);
                    if (v.length === CODE_LENGTH) void verify(v, step.email);
                  }}
                  className="absolute inset-0 h-full w-full opacity-0"
                  aria-label="Code"
                />
                <span className="grid gap-2" style={{ gridTemplateColumns: `repeat(${CODE_LENGTH}, minmax(0, 1fr))` }} aria-hidden>
                  {Array.from({ length: CODE_LENGTH }, (_, i) => {
                    const ch = code[i];
                    const caret = i === code.length && busy !== "verify";
                    return (
                      <span
                        key={i}
                        className={`num grid h-12 place-items-center rounded-[10px] border text-[20px] font-medium transition-[border-color,background-color,transform] duration-200 ${
                          error ? "border-down/50" : caret ? "border-line-strong bg-raised/60" : ch ? "border-line-strong" : "border-line"
                        } ${ch ? "scale-100" : ""}`}
                      >
                        {busy === "verify" && i === CODE_LENGTH - 1 ? <Spinner size={16} /> : ch ?? (caret ? <span className="h-5 w-px animate-pulse bg-fg/70" /> : "")}
                      </span>
                    );
                  })}
                </span>
              </label>

              {error ? <p className="step-in mt-3 text-[12.5px] text-down">{error}</p> : null}

              <p className="mt-5 text-[12.5px] text-muted">
                Didn&apos;t get it?{" "}
                {resendIn > 0 ? (
                  <span className="num text-faint">Send again in {resendIn}s</span>
                ) : (
                  <button onClick={() => sendCode(step.email)} className="text-fg hover:underline">
                    Send a new code
                  </button>
                )}
              </p>
            </>
          ) : step.kind === "wallet" ? (
            <div className="flex flex-col items-center pb-1 pt-2 text-center">
              <span className="relative grid h-16 w-16 place-items-center">
                {busy ? <span className="wait-ring absolute inset-0 rounded-[20px] border border-accent/60" /> : null}
                <span className="grid h-16 w-16 place-items-center rounded-[20px] border border-line bg-raised">
                  <WalletIcon wallet={step.wallet} size={34} />
                </span>
              </span>
              <h2 className="mt-5 text-[17px] font-semibold tracking-[-0.015em]">{busy ? `Approve in ${step.wallet.name}` : "Not signed in"}</h2>
              <p className="mt-1.5 max-w-[290px] text-[13px] leading-[1.55] text-muted">
                {busy ? `${step.wallet.name} will ask you to sign a message. It's free and doesn't move any funds.` : (error ?? "Something went wrong.")}
              </p>
              <div className="mt-6 flex gap-2">
                <button
                  onClick={() => {
                    setStep({ kind: "choose" });
                    setBusy(null);
                    setError(null);
                  }}
                  className="tap h-9 rounded-lg px-4 text-[13px] text-muted hover:bg-raised hover:text-fg"
                >
                  {busy ? "Cancel" : "Back"}
                </button>
                {busy ? null : (
                  <button onClick={() => connect(step.wallet)} className="tap h-9 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90">
                    Try again
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center py-6 text-center">
              <span className="grid h-14 w-14 place-items-center rounded-full bg-up-soft text-up">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12.5l4.5 4.5L19 7.5" className="check-draw" />
                </svg>
              </span>
              <h2 className="mt-4 text-[17px] font-semibold tracking-[-0.015em]">You&apos;re in</h2>
            </div>
          )}
        </div>
      </AutoHeight>
    </Sheet>
  );
}
