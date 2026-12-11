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
  { value: "x_list", label: "X list" },
  { value: "rss", label: "Newsletter" },
];

const UPLOADS = [
  { value: "lives", label: "Lives" },
  { value: "videos", label: "Videos" },
  { value: "all", label: "All uploads" },
];

const PLACEHOLDER: Record<string, string> = {
  youtube: "@handle, channel address or id",
  x_list: "https://x.com/i/lists/…",
  rss: "https://example.com/feed",
};

const MISSING: Record<string, string> = { youtube: "Enter a channel", x_list: "Enter a list address", rss: "Enter a feed address" };

/**
 * Add a show (a YouTube channel's lives, videos or every upload), an X list or a newsletter's RSS
 * feed. Problems are shown under the field.
 */
export function AddFeed() {
  const [kind, setKind] = useState("youtube");
  const [uploads, setUploads] = useState("lives");
  const [value, setValue] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  function submit() {
    const input = value.trim();
    if (!input) {
      setNote({ ok: false, text: MISSING[kind] ?? "Enter an address" });
      return;
    }
    setNote(null);
    start(async () => {
      const result = await createFeed(kind, input, { uploads: kind === "youtube" ? uploads : undefined, name: kind === "x_list" ? name : undefined });
      if (result.ok) {
        setValue("");
        setName("");
        setNote({ ok: true, text: `Added ${result.name}${kind === "x_list" ? ". Its posts are paid for per post read." : ""}` });
      } else setNote({ ok: false, text: result.error });
    });
  }

  return (
    <div className="px-3.5 py-3">
      {/* The fields belong to this form by id, so the kind buttons never submit it. */}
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
        {kind === "youtube" ? <Segmented size="sm" options={UPLOADS} value={uploads} onChange={setUploads} /> : null}
        {kind === "x_list" ? (
          <input
            form="add-feed"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="List name"
            placeholder="Name, like Crypto Research"
            maxLength={60}
            className="tap h-8 w-[200px] rounded-lg border border-line bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong"
          />
        ) : null}
        <input
          form="add-feed"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (note) setNote(null);
          }}
          aria-label={kind === "youtube" ? "YouTube channel" : kind === "x_list" ? "X list address" : "Feed address"}
          aria-invalid={note && !note.ok ? true : undefined}
          placeholder={PLACEHOLDER[kind]}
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
