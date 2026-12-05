"use client";

import { useOptimistic, useState, useTransition } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { useGrown } from "../sources/controls";
import { updateLimits } from "./actions";

export interface Limit {
  provider: string;
  unit: string;
  daily: number;
  monthly: number;
  today: number;
  cycle: number;
}

const PROVIDER: Record<string, string> = { x: "X API", anthropic: "Claude", coingecko: "CoinGecko", hyperdash: "Hyperdash" };

function amount(n: number, unit: string): string {
  if (unit === "usd") return `$${n.toLocaleString("en-US", { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 })}`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 2)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1)}K`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

const share = (used: number, limit: number) => (limit > 0 ? Math.min(1, used / limit) : used > 0 ? 1 : 0);
const stroke = (ratio: number) => (ratio > 0.9 ? "var(--down)" : ratio > 0.7 ? "var(--warn)" : "var(--accent)");

const field = "num h-8 w-full min-w-0 rounded-lg border bg-bg px-2.5 text-[12.5px] outline-none focus:border-line-strong";

function Card({ limit, index }: { limit: Limit; index: number }) {
  const on = useGrown();
  const [shown, setShown] = useOptimistic({ daily: limit.daily, monthly: limit.monthly });
  const [open, setOpen] = useState(false);
  const [daily, setDaily] = useState(String(limit.daily));
  const [monthly, setMonthly] = useState(String(limit.monthly));
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const name = PROVIDER[limit.provider] ?? limit.provider;
  const day = share(limit.today, shown.daily);
  const month = share(limit.cycle, shown.monthly);
  const size = 56;
  const r = (size - 5) / 2;
  const c = 2 * Math.PI * r;

  const parse = (text: string) => (text.trim() === "" ? NaN : Number(text));
  function edit() {
    setDaily(String(shown.daily));
    setMonthly(String(shown.monthly));
    setError(null);
    setOpen((o) => !o);
  }
  function save() {
    const d = parse(daily);
    const m = parse(monthly);
    if (!Number.isFinite(d) || !Number.isFinite(m) || d < 0 || m < 0) {
      setError("Enter numbers, 0 or more");
      return;
    }
    setError(null);
    setOpen(false);
    start(async () => {
      setShown({ daily: d, monthly: m });
      const ok = await updateLimits(limit.provider, d, m);
      if (!ok) {
        setError("Not saved");
        setOpen(true);
      }
    });
  }

  return (
    <li className="panel stagger overflow-hidden" style={{ "--i": index } as React.CSSProperties}>
      <div className="flex h-10 items-center gap-2 border-b border-line px-3.5">
        <h3 className="truncate text-[12.5px] font-medium">{name}</h3>
        {limit.unit === "credits" ? <span className="label">credits</span> : null}
        <button type="button" onClick={edit} aria-expanded={open} aria-label={`Edit ${name} limits`} className="tap ml-auto text-[11.5px] text-muted hover:text-fg">
          {open ? "Cancel" : "Edit"}
        </button>
      </div>
      <div className="flex items-center gap-3.5 px-3.5 py-3.5">
        <div className="relative shrink-0" style={{ width: size, height: size }}>
          <svg width={size} height={size} className="-rotate-90" aria-hidden>
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" strokeWidth="4" />
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={stroke(day)} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${on ? c * day : 0} ${c}`} style={{ transition: "stroke-dasharray 0.7s var(--ease), stroke 0.3s var(--ease)" }} />
          </svg>
          <div className="absolute inset-0 grid place-items-center">
            <AnimatedNumber value={day * 100} format={(n) => `${n.toFixed(0)}%`} className="num text-[11.5px] leading-none" />
          </div>
        </div>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="label">Today</p>
          <p className="num mt-0.5 truncate text-[17px]">
            {amount(limit.today, limit.unit)}
            <span className="text-[12px] text-faint"> / {amount(shown.daily, limit.unit)}</span>
          </p>
          <div className="mt-2.5 flex items-baseline justify-between gap-2">
            <span className="label">Month</span>
            <span className="num truncate text-[11px] text-muted">
              {amount(limit.cycle, limit.unit)}
              <span className="text-faint"> / {amount(shown.monthly, limit.unit)}</span>
            </span>
          </div>
          <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-raised">
            <span className="block h-full rounded-full transition-[width] duration-700 ease-out-soft" style={{ width: on ? `${month * 100}%` : 0, background: stroke(month) }} />
          </span>
        </div>
      </div>
      <div className="expand" data-open={open}>
        <div>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            className="border-t border-line px-3.5 py-3"
          >
            <div className="flex items-end gap-2">
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="label">Daily</span>
                <input value={daily} onChange={(e) => setDaily(e.target.value)} type="number" inputMode="decimal" min="0" step="any" tabIndex={open ? 0 : -1} aria-invalid={error ? true : undefined} className={`${field} ${error ? "border-down" : "border-line"}`} />
              </label>
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="label">Monthly</span>
                <input value={monthly} onChange={(e) => setMonthly(e.target.value)} type="number" inputMode="decimal" min="0" step="any" tabIndex={open ? 0 : -1} aria-invalid={error ? true : undefined} className={`${field} ${error ? "border-down" : "border-line"}`} />
              </label>
              <button disabled={busy} tabIndex={open ? 0 : -1} className="tap h-8 shrink-0 rounded-lg bg-fg px-3 text-[12.5px] font-medium text-bg hover:opacity-90 disabled:opacity-50">
                Save
              </button>
            </div>
            {error ? (
              <p role="alert" className="mt-2 text-[12px] text-down">
                {error}
              </p>
            ) : null}
          </form>
        </div>
      </div>
    </li>
  );
}

/** Each provider's use today against its daily limit, with the month underneath. */
export function Limits({ limits }: { limits: Limit[] }) {
  return (
    <ul className="grid items-start gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
      {limits.map((l, i) => (
        <Card key={l.provider} limit={l} index={i} />
      ))}
    </ul>
  );
}
