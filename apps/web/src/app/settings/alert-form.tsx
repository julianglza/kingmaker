"use client";

import { useOptimistic, useRef, useState, useTransition } from "react";
import { Segmented } from "@/components/segmented";
import { Select } from "@/components/select";
import { Switch } from "../sources/controls";
import { createAlert, deleteAlert, toggleAlert } from "./actions";

type Kind = "price_cross" | "pct_move" | "new_call" | "call_resolved" | "source_post";

const KINDS: { value: Kind; label: string }[] = [
  { value: "price_cross", label: "Price crosses" },
  { value: "pct_move", label: "Price moves" },
  { value: "new_call", label: "New call" },
  { value: "call_resolved", label: "Call resolves" },
  { value: "source_post", label: "Source posts" },
];

const DIRECTIONS = [
  { value: "above", label: "Above" },
  { value: "below", label: "Below" },
];

const FORM = "new-alert";

const field = "tap h-8 rounded-lg border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none placeholder:text-faint hover:border-line-strong focus:border-line-strong";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

/** New alert: pick what to watch, then only the fields that kind needs. */
export function AlertForm({ assets, sources }: { assets: { id: string; symbol: string }[]; sources: { id: string; name: string }[] }) {
  const [kind, setKind] = useState<Kind>("price_cross");
  const [direction, setDirection] = useState("above");
  const [busy, start] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const [asset, setAsset] = useState("");
  const [source, setSource] = useState("");
  // The choice a kind cannot do without, when the form was sent without it.
  const [missing, setMissing] = useState<"asset" | "source" | null>(null);
  const priced = kind === "price_cross" || kind === "pct_move";
  const wantsAsset = kind !== "source_post";
  const wantsSource = !priced;
  return (
    <div className="border-b border-line p-3.5">
      {/* The fields belong to this form by id, so the option rows (which are plain buttons) never submit it. */}
      <form
        id={FORM}
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          if (priced && !asset) return setMissing("asset");
          if (kind === "source_post" && !source) return setMissing("source");
          setMissing(null);
          const data = new FormData(e.currentTarget);
          start(async () => {
            await createAlert(data);
            form.current?.reset();
            setAsset("");
            setSource("");
          });
        }}
      />
      <input form={FORM} type="hidden" name="kind" value={kind} />
      <div className="scroll-x mb-3 flex rounded-lg">
        <Segmented options={KINDS} value={kind} onChange={setKind} />
      </div>
      <div key={kind} className="settle flex flex-wrap items-end gap-2.5">
        {wantsAsset ? (
          <Field label="Asset">
            <Select
              form={FORM}
              name="asset"
              label="Asset"
              value={asset}
              onChange={(v) => {
                setAsset(v);
                setMissing(null);
              }}
              options={[{ value: "", label: priced ? "Choose" : "Any", disabled: priced }, ...assets.map((a) => ({ value: a.id, label: a.symbol }))]}
              className={`w-[112px] ${missing === "asset" ? "[&>button]:!border-down" : ""}`}
            />
          </Field>
        ) : null}
        {kind === "price_cross" ? (
          <>
            <div className="flex flex-col gap-1">
              <span className="label">Direction</span>
              <input form={FORM} type="hidden" name="direction" value={direction} />
              <Segmented options={DIRECTIONS} value={direction} onChange={setDirection} />
            </div>
            <Field label="Price">
              <span className="relative">
                <span className="num pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-faint">$</span>
                <input form={FORM} name="value" type="number" inputMode="decimal" step="any" min="0" required placeholder="0" className={`${field} num w-32 pl-6`} />
              </span>
            </Field>
          </>
        ) : null}
        {kind === "pct_move" ? (
          <Field label="Move">
            <span className="relative">
              <input form={FORM} name="value" type="number" inputMode="decimal" step="any" min="0" max="1000" required placeholder="5" className={`${field} num w-24 pr-7`} />
              <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-faint">%</span>
            </span>
          </Field>
        ) : null}
        {wantsSource ? (
          <Field label="Source">
            <Select
              form={FORM}
              name="source"
              label="Source"
              value={source}
              onChange={(v) => {
                setSource(v);
                setMissing(null);
              }}
              options={[{ value: "", label: kind === "source_post" ? "Choose" : "Any", disabled: kind === "source_post" }, ...sources.map((s) => ({ value: s.id, label: s.name }))]}
              className={`w-[176px] ${missing === "source" ? "[&>button]:!border-down" : ""}`}
            />
          </Field>
        ) : null}
        <button form={FORM} disabled={busy} className="tap h-8 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90 disabled:opacity-50">
          {busy ? "Adding" : "Add alert"}
        </button>
      </div>
    </div>
  );
}

/** One saved alert: pause or resume with the switch, or delete it. */
export function AlertRow({ id, text, enabled, index }: { id: string; text: string; enabled: boolean; index: number }) {
  const [shown, setShown] = useOptimistic(enabled);
  const [gone, setGone] = useOptimistic(false);
  const [busy, start] = useTransition();
  const send = (action: (form: FormData) => Promise<void>) => {
    const data = new FormData();
    data.set("id", id);
    return action(data);
  };
  if (gone) return null;
  return (
    <li className="stagger row flex h-11 items-center gap-3 border-b border-line px-3.5 last:border-0" style={{ "--i": index } as React.CSSProperties}>
      <span className={`min-w-0 flex-1 truncate text-[12.5px] transition-colors duration-300 ${shown ? "" : "text-faint"}`}>{text}</span>
      <button
        type="button"
        disabled={busy}
        aria-label={`Delete alert: ${text}`}
        onClick={() =>
          start(async () => {
            setGone(true);
            await send(deleteAlert);
          })
        }
        className="tap text-[11.5px] text-faint hover:text-down"
      >
        Delete
      </button>
      <Switch
        on={shown}
        busy={busy}
        label={shown ? `Pause alert: ${text}` : `Resume alert: ${text}`}
        onChange={(next) =>
          start(async () => {
            setShown(next);
            await send(toggleAlert);
          })
        }
      />
    </li>
  );
}
