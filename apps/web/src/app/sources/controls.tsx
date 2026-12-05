"use client";

import { useEffect, useOptimistic, useState, useTransition } from "react";
import { Segmented } from "@/components/segmented";
import { createFeed, enableFeed, muteSource, removeFeed } from "./actions";

/** False on the first frame, true after: marks start at zero and grow to their value. */
export function useGrown(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return on;
}

export function Switch({ on, onChange, label, busy }: { on: boolean; onChange: (next: boolean) => void; label: string; busy?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      aria-busy={busy || undefined}
      onClick={() => onChange(!on)}
      className={`tap relative h-[18px] w-[30px] shrink-0 rounded-full border ${on ? "border-accent/35 bg-accent-soft" : "border-line-strong bg-raised"}`}
    >
      <span className={`absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full transition-[left,background-color] duration-300 ease-out-soft ${on ? "left-[14px] bg-accent" : "left-[2px] bg-faint"}`} />
    </button>
  );
}

/** On means the source is listened to; off mutes it everywhere. */
export function MuteSwitch({ id, name, muted }: { id: string; name: string; muted: boolean }) {
  const [shown, setShown] = useOptimistic(muted);
  const [busy, start] = useTransition();
  return (
    <Switch
      on={!shown}
      busy={busy}
      label={shown ? `Unmute ${name}` : `Mute ${name}`}
      onChange={(listen) =>
        start(async () => {
          setShown(!listen);
          await muteSource(id, !listen);
        })
      }
    />
  );
}

export function FeedSwitch({ id, name, enabled }: { id: string; name: string; enabled: boolean }) {
  const [shown, setShown] = useOptimistic(enabled);
  const [busy, start] = useTransition();
  return (
    <Switch
      on={shown}
      busy={busy}
      label={shown ? `Disable ${name}` : `Enable ${name}`}
      onChange={(next) =>
        start(async () => {
          setShown(next);
          await enableFeed(id, next);
        })
      }
    />
  );
}

export function RemoveFeed({ id, name }: { id: string; name: string }) {
  const [busy, start] = useTransition();
  return (
    <button type="button" disabled={busy} aria-label={`Remove ${name}`} onClick={() => start(async () => void (await removeFeed(id)))} className="tap text-[11.5px] text-faint hover:text-down disabled:opacity-40">
      Remove
    </button>
  );
}

const KINDS = [
  { value: "youtube", label: "Show" },
  { value: "rss", label: "Newsletter" },
];

/** Add a YouTube channel or an RSS feed. Problems are shown under the field. */
export function AddFeed() {
  const [kind, setKind] = useState("youtube");
  const [value, setValue] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  function submit() {
    const input = value.trim();
    if (!input) {
      setNote({ ok: false, text: kind === "youtube" ? "Enter a channel" : "Enter a feed address" });
      return;
    }
    setNote(null);
    start(async () => {
      const result = await createFeed(kind, input);
      if (result.ok) {
        setValue("");
        setNote({ ok: true, text: `Added ${result.name}` });
      } else setNote({ ok: false, text: result.error });
    });
  }

  return (
    <div className="px-3.5 py-3">
      {/* The field belongs to this form by id, so the Show / Newsletter buttons never submit it. */}
      <form
        id="add-feed"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          size="sm"
          options={KINDS}
          value={kind}
          onChange={(k) => {
            setKind(k);
            setNote(null);
          }}
        />
        <input
          form="add-feed"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (note) setNote(null);
          }}
          aria-label={kind === "youtube" ? "YouTube channel" : "Feed address"}
          aria-invalid={note && !note.ok ? true : undefined}
          placeholder={kind === "youtube" ? "@handle, channel address or id" : "https://example.com/feed"}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          maxLength={400}
          className={`tap h-8 min-w-[180px] flex-1 rounded-lg border bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong ${note && !note.ok ? "border-down" : "border-line"}`}
        />
        <button form="add-feed" disabled={busy} className="tap h-8 shrink-0 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90 disabled:opacity-50">
          {busy ? "Adding" : "Add"}
        </button>
      </div>
      <div className="expand" data-open={note !== null}>
        <div>
          <p role="status" className={`pt-2 text-[12px] ${note?.ok ? "text-up" : "text-down"}`}>
            {note?.text ?? " "}
          </p>
        </div>
      </div>
    </div>
  );
}
