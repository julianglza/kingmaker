"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { Empty, Pill, Skeleton } from "@/components/ui";
import { pct, tone } from "@/lib/format";

interface Token {
  mint: string;
  symbol: string;
  name: string | null;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
}
interface Call {
  id: string;
  type: string;
  direction: string | null;
  thesis: string;
  outcome: string;
  return_pct: number | null;
  called_at: string;
  symbol: string;
  who: string;
}
interface Result {
  address: string;
  tokens: Token[];
  calls: Call[];
}

interface Provider {
  connect: () => Promise<{ publicKey: { toString(): string } }>;
}

const usd = (n: number | null) => (n === null ? "–" : `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2 })}`);

/** A Solana wallet's holdings, priced, beside the calls sources made on them. Read-only. */
export function Holdings({ saved }: { saved: string | null }) {
  const router = useRouter();
  const first = useRef(true);
  const [address, setAddress] = useState(saved ?? "");
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load(value: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/wallet?address=${encodeURIComponent(value.trim())}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not read that wallet");
      setData(body as Result);
      // A new address is remembered by the server: show it in the wallet list.
      if (value.trim() !== saved) router.refresh();
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Could not read that wallet");
    } finally {
      setLoading(false);
    }
  }

  // Connecting only shares the public address. Nothing is signed and no transaction is requested.
  async function connect() {
    const w = window as unknown as { phantom?: { solana?: Provider }; solana?: Provider; solflare?: Provider };
    const provider = w.phantom?.solana ?? w.solana ?? w.solflare;
    if (!provider) {
      setError("No Solana wallet in this browser");
      return;
    }
    try {
      const { publicKey } = await provider.connect();
      const value = publicKey.toString();
      setAddress(value);
      await load(value);
    } catch {
      setError("The wallet did not connect");
    }
  }

  // The saved wallet loads by itself.
  useEffect(() => {
    if (first.current && saved) void load(saved);
    first.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const total = data?.tokens.reduce((sum, t) => sum + (t.valueUsd ?? 0), 0) ?? 0;
  const mentioned = new Set(data?.calls.map((c) => c.symbol.toUpperCase()));

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load(address);
        }}
        className="panel flex flex-wrap items-center gap-2 p-3"
      >
        <button type="button" onClick={connect} className="tap h-8 shrink-0 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90">
          Connect
        </button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          aria-label="Solana address"
          placeholder="Solana address"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          className={`num tap h-8 min-w-[180px] flex-1 rounded-lg border bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong ${error ? "border-down" : "border-line"}`}
        />
        <button disabled={loading || !address.trim()} className="tap h-8 shrink-0 rounded-lg border border-line px-3.5 text-[12.5px] hover:border-line-strong disabled:opacity-40">
          {loading ? "Reading" : "View"}
        </button>
        <Pill>Read-only</Pill>
      </form>

      <div className="expand" data-open={error !== null}>
        <div>
          <p role="alert" className="px-1 pt-2 text-[12px] text-down">
            {error ?? " "}
          </p>
        </div>
      </div>

      {loading && !data ? (
        <div className="mt-2.5">
          <Skeleton rows={3} height={40} />
        </div>
      ) : null}

      {data ? (
        <div className="settle mt-2.5 grid items-start gap-2.5 lg:grid-cols-2">
          <section className="panel overflow-hidden">
            <div className="flex h-[58px] items-center justify-between gap-3 border-b border-line px-3.5">
              <div className="leading-tight">
                <AnimatedNumber value={total} format={usd} className="num block text-[20px]" />
                <p className="label">Holdings</p>
              </div>
              <span className="num text-[11px] text-faint">{data.tokens.length}</span>
            </div>
            {data.tokens.length === 0 ? (
              <Empty title="No tokens" />
            ) : (
              <ul className="scroll-thin max-h-[420px]">
                {data.tokens.map((t, i) => (
                  <li key={t.mint} className="stagger row border-b border-line px-3.5 py-2 last:border-0" style={{ "--i": i } as React.CSSProperties}>
                    <div className="flex items-baseline gap-2.5">
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="truncate text-[12.5px] font-medium">{t.symbol}</span>
                        {mentioned.has(t.symbol.toUpperCase()) ? <Pill tone="accent">In feed</Pill> : null}
                      </span>
                      <span className="num text-[11.5px] text-muted">{t.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })}</span>
                      <span className="num w-20 text-right text-[12.5px]">{usd(t.valueUsd)}</span>
                    </div>
                    <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-raised">
                      <span className="block h-full rounded-full bg-accent transition-[width] duration-700 ease-out-soft" style={{ width: total > 0 ? `${((t.valueUsd ?? 0) / total) * 100}%` : 0 }} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="panel overflow-hidden">
            <div className="flex h-10 items-center border-b border-line px-3.5">
              <h3 className="text-[12.5px] font-medium">Calls</h3>
              <span className="num ml-auto text-[11px] text-faint">{data.calls.length}</span>
            </div>
            {data.calls.length === 0 ? (
              <Empty title="No calls" />
            ) : (
              <ul className="scroll-thin max-h-[438px]">
                {data.calls.map((c, i) => (
                  <li key={c.id}>
                    <Link href={`/?open=${c.id}`} className="stagger row block border-b border-line px-3.5 py-2.5" style={{ "--i": i } as React.CSSProperties}>
                      <div className="mb-1 flex items-center gap-2 text-[12.5px]">
                        <span className="font-medium">{c.symbol}</span>
                        {c.direction === "long" || c.direction === "short" ? <Pill tone={c.direction === "long" ? "up" : "down"}>{c.direction === "long" ? "Long" : "Short"}</Pill> : null}
                        <span className="truncate text-muted">{c.who}</span>
                        {c.return_pct !== null ? <span className={`num ml-auto ${tone(c.return_pct)}`}>{pct(c.return_pct)}</span> : null}
                      </div>
                      <p className="line-clamp-2 text-[12px] leading-relaxed text-muted">{c.thesis}</p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
