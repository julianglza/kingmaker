"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { ChainGlyph } from "@/components/account/chain-glyph";
import { Pill, Skeleton } from "@/components/ui";
import type { WalletRow } from "@/lib/account";
import { pct, tone } from "@/lib/format";
import { shortAddress } from "@/lib/identity";

interface Token {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  chain?: string;
  coingeckoId?: string | null;
}
interface Call {
  id: string;
  direction: string | null;
  thesis: string;
  return_pct: number | null;
  symbol: string;
  coingecko_id?: string | null;
  who: string;
}
interface Result {
  address: string;
  network?: "solana" | "ethereum";
  tokens: Token[];
  calls: Call[];
}

const CHAIN_NAMES: Record<string, string> = { base: "Base", arbitrum: "Arbitrum", optimism: "Optimism", bsc: "BNB Chain" };
const usd = (n: number | null) => (n === null ? "–" : `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2 })}`);
const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : 4 });

function TokenIcon({ t }: { t: Token }) {
  if (t.image) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={t.image} alt="" width={28} height={28} className="h-7 w-7 shrink-0 rounded-full bg-raised object-cover" />;
  }
  return <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-semibold text-muted">{t.symbol.slice(0, 2)}</span>;
}

/**
 * The portfolio: the chosen wallet's tokens (Solana, or EVM across Ethereum, Base, Arbitrum,
 * Optimism and BNB Chain), priced, each with what the sources said about
 * it folded underneath. Read-only: only public balances are read, nothing is signed.
 */
export function Portfolio({ wallets, editable }: { wallets: WalletRow[]; editable: boolean }) {
  const router = useRouter();
  const solana = wallets.filter((w) => w.network === "solana" || w.network === "ethereum");
  const primary = solana.find((w) => w.is_primary) ?? solana[0] ?? null;
  const chainOf = (a: string | null) => (a?.startsWith("0x") ? "ethereum" : "solana") as "solana" | "ethereum";
  const [address, setAddress] = useState<string | null>(primary?.address ?? null);
  const [data, setData] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(solana.length === 0);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState(false);
  const [openToken, setOpenToken] = useState<string | null>(null);
  const menuBox = useRef<HTMLDivElement>(null);

  async function load(value: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/wallet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: value.trim() }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn't read that wallet.");
      setData(body as Result);
      setAddress(value.trim());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that wallet.");
      return false;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (address) void load(address);
    // Loads once, for the wallet the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => !menuBox.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [menu]);

  // EVM addresses are saved in one spelling and may be typed in another: the same wallet either way.
  const same = (a: string, b: string | null) => (a.startsWith("0x") ? a.toLowerCase() === b?.toLowerCase() : a === b);

  async function choose(w: WalletRow) {
    setMenu(false);
    if (same(w.address, address)) return;
    setData(null);
    // Reading a wallet makes it the one shown here; the Holdings module shows every saved wallet merged.
    if (await load(w.address)) router.refresh();
  }

  async function remove(w: WalletRow) {
    setMenu(false);
    await fetch(`/api/account/wallets?id=${w.id}`, { method: "DELETE" });
    if (same(w.address, address)) {
      // The wallet on screen is gone: show the next one, or the box to add one when none is left.
      setData(null);
      setAddress(null);
      const next = solana.find((x) => x.id !== w.id);
      if (next) void load(next.address);
      else setAdding(true);
    }
    router.refresh();
  }

  async function watch(value: string) {
    if (await load(value)) {
      setAdding(false);
      setDraft("");
      router.refresh();
    }
  }

  /** Reads the address from a Solana or EVM wallet in the browser. Nothing is signed. */
  async function fromBrowserWallet() {
    const w = window as unknown as {
      phantom?: { solana?: { connect: () => Promise<{ publicKey: { toString(): string } }> } };
      solana?: { connect: () => Promise<{ publicKey: { toString(): string } }> };
      ethereum?: { request: (args: { method: string }) => Promise<string[]> };
    };
    const provider = w.phantom?.solana ?? w.solana;
    try {
      if (provider) {
        const { publicKey } = await provider.connect();
        await watch(publicKey.toString());
      } else if (w.ethereum) {
        const [account] = await w.ethereum.request({ method: "eth_requestAccounts" });
        if (account) await watch(account);
      } else setError("No wallet in this browser. Paste an address instead.");
    } catch {
      setError("The wallet didn't connect.");
    }
  }

  const total = data?.tokens.reduce((sum, t) => sum + (t.valueUsd ?? 0), 0) ?? 0;
  const callsBySymbol = new Map<string, Call[]>();
  // Calls are keyed by coin id where the feed knows it, so two tokens sharing a ticker never share calls.
  for (const c of data?.calls ?? []) {
    const key = c.coingecko_id ?? c.symbol.toUpperCase();
    callsBySymbol.set(key, [...(callsBySymbol.get(key) ?? []), c]);
  }

  return (
    <section className="panel settle">
      <div className="flex h-12 items-center gap-2 border-b border-line px-4">
        <h3 className="text-[13px] font-medium">Portfolio</h3>
        {address ? (
          <div ref={menuBox} className="relative ml-auto">
            <button onClick={() => setMenu((m) => !m)} aria-expanded={menu} className={`tap flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[12.5px] hover:border-line-strong ${menu ? "border-line-strong bg-raised" : ""}`}>
              <ChainGlyph chain={chainOf(address)} size={13} />
              <span className="num">{shortAddress(address)}</span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`text-faint transition-transform duration-300 ease-out-soft ${menu ? "rotate-180" : ""}`} aria-hidden>
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
            {menu ? (
              <div className="rise panel floating absolute right-0 top-10 z-30 w-[260px] p-1.5 shadow-[0_20px_60px_-12px_rgb(0_0_0/0.65)]" role="menu">
                {solana.map((w) => (
                  <div key={w.id} className="group flex items-center rounded-lg hover:bg-raised">
                    <button role="menuitemradio" aria-checked={w.address === address} onClick={() => choose(w)} className="flex h-10 min-w-0 flex-1 items-center gap-2.5 px-2.5 text-left">
                      <ChainGlyph chain={w.network} size={14} />
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="num block truncate text-[12.5px]">{shortAddress(w.address)}</span>
                        <span className="block text-[11px] text-faint">{w.verified ? "Signed in with" : "Watched"}</span>
                      </span>
                      {w.address === address ? (
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-fg" aria-hidden>
                          <path d="M3.5 8.5l3 3 6-7" />
                        </svg>
                      ) : null}
                    </button>
                    {editable && !w.verified ? (
                      <button onClick={() => remove(w)} aria-label={`Stop watching ${shortAddress(w.address)}`} className="tap mr-1 grid h-7 w-7 place-items-center rounded-md text-faint opacity-0 hover:text-down group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                          <path d="M4 4l8 8M12 4l-8 8" />
                        </svg>
                      </button>
                    ) : null}
                  </div>
                ))}
                <div className="my-1 h-px bg-line" />
                <button
                  onClick={() => {
                    setMenu(false);
                    setAdding(true);
                  }}
                  className="tap flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] text-muted hover:bg-raised hover:text-fg"
                >
                  <span className="grid w-[14px] place-items-center text-[15px] leading-none">+</span>
                  Watch another wallet
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="expand" data-open={adding}>
        <div>
          <form
            className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) void watch(draft);
            }}
          >
            <span className="field-frame flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-[10px] border border-line bg-bg px-3 hover:border-line-strong">
              <ChainGlyph chain={chainOf(draft.trim() || null)} size={13} />
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Paste a Solana or EVM address"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                data-1p-ignore
                className="num min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:font-sans placeholder:text-faint"
                aria-label="Wallet address"
              />
            </span>
            <button type="submit" disabled={!draft.trim() || loading} className="tap h-9 rounded-[10px] bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90 disabled:opacity-40">
              {loading && draft ? "Reading…" : "Add"}
            </button>
            <button type="button" onClick={fromBrowserWallet} className="tap h-9 rounded-[10px] border border-line px-3.5 text-[12.5px] hover:border-line-strong">
              Use my wallet
            </button>
            {solana.length > 0 ? (
              <button type="button" onClick={() => setAdding(false)} className="tap h-9 rounded-[10px] px-2.5 text-[12.5px] text-muted hover:text-fg">
                Cancel
              </button>
            ) : null}
          </form>
        </div>
      </div>

      {error ? <p className="step-in px-4 pt-3 text-[12.5px] text-down">{error}</p> : null}

      {!address && !adding ? null : loading && !data ? (
        <div className="p-4">
          <Skeleton rows={3} height={44} />
        </div>
      ) : data ? (
        <>
          <div className="flex items-end justify-between gap-3 px-4 pb-3 pt-4">
            <div>
              <AnimatedNumber value={total} format={usd} className="num block text-[28px] font-medium leading-none tracking-[-0.03em]" />
              <p className="mt-1.5 text-[12px] text-muted">{data.tokens.length === 0 ? "No tokens yet" : `${data.tokens.length} token${data.tokens.length === 1 ? "" : "s"}`}</p>
            </div>
          </div>
          {data.tokens.length === 0 ? (
            <div className="pb-2" />
          ) : (
            <ul className="pb-1.5">
              {data.tokens.map((t, i) => {
                const calls = callsBySymbol.get(t.coingeckoId ?? t.symbol.toUpperCase()) ?? [];
                const isOpen = openToken === t.mint;
                return (
                  <li key={t.mint} className="stagger border-t border-line first:border-t-0" style={{ "--i": i } as React.CSSProperties}>
                    <button
                      onClick={() => calls.length > 0 && setOpenToken(isOpen ? null : t.mint)}
                      disabled={calls.length === 0}
                      aria-expanded={calls.length > 0 ? isOpen : undefined}
                      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${calls.length > 0 ? "row cursor-pointer" : "cursor-default"}`}
                    >
                      <TokenIcon t={t} />
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[13.5px] font-medium">{t.symbol}</span>
                          {calls.length > 0 ? (
                            <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                              {calls.length} {calls.length === 1 ? "call" : "calls"}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] text-faint">
                          <span className="num">{amount(t.amount)}</span> {t.name ?? ""}
                          {t.chain && t.chain !== "solana" && t.chain !== "ethereum" ? <span className="text-faint"> · {CHAIN_NAMES[t.chain] ?? t.chain}</span> : null}
                        </span>
                      </span>
                      <span className="text-right leading-tight">
                        <span className="num block text-[13.5px]">{usd(t.valueUsd)}</span>
                        <span className="num block text-[11.5px] text-faint">{total > 0 ? `${Math.round(((t.valueUsd ?? 0) / total) * 100)}%` : ""}</span>
                      </span>
                    </button>
                    {calls.length > 0 ? (
                      <div className="expand" data-open={isOpen}>
                        <div>
                          <ul className="mx-4 mb-3 overflow-hidden rounded-[10px] border border-line">
                            {calls.map((c) => (
                              <li key={c.id}>
                                <Link href={`/?open=${c.id}`} className="row flex items-center gap-2 border-b border-line px-3 py-2 text-[12.5px] last:border-b-0">
                                  <span className="truncate font-medium">{c.who}</span>
                                  {c.direction === "long" || c.direction === "short" ? <Pill tone={c.direction === "long" ? "up" : "down"}>{c.direction === "long" ? "Long" : "Short"}</Pill> : null}
                                  <span className="min-w-0 flex-1 truncate text-muted">{c.thesis}</span>
                                  {c.return_pct !== null ? <span className={`num ${tone(c.return_pct)}`}>{pct(c.return_pct)}</span> : null}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}
