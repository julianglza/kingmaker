"use client";

import { useRef, useState, type ReactNode } from "react";
import { Sheet } from "@/components/account/sheet";
import { Segmented } from "@/components/segmented";
import { MAX_BODY, MAX_TARGET, SOURCE_LABEL, SOURCE_TYPES, type FeedbackKind, type SourceType } from "@/lib/feedback-kinds";

/**
 * Two small ways to talk back: ask for a source to be read (from Sources), and send feedback, a
 * feature idea or a bug (from Profile). Both go to the admin's list in Settings.
 */

type Status = { state: "idle" } | { state: "sending" } | { state: "sent" } | { state: "error"; text: string };

function useSend() {
  const [status, setStatus] = useState<Status>({ state: "idle" });
  async function send(payload: Record<string, string>) {
    setStatus({ state: "sending" });
    try {
      const res = await fetch("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setStatus(res.ok ? { state: "sent" } : { state: "error", text: body.error ?? "Couldn't send that. Try again." });
    } catch {
      setStatus({ state: "error", text: "You look offline. Try again in a moment." });
    }
  }
  return { status, send, reset: () => setStatus({ state: "idle" }), clearError: () => status.state === "error" && setStatus({ state: "idle" }) };
}

const field = "tap w-full rounded-lg border bg-bg px-3 text-[13px] outline-none placeholder:text-faint focus:border-line-strong";

/** A field nobody sees. People leave it empty; simple bots fill it in, and their message is dropped. */
function Trap({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden value={value} onChange={(e) => onChange(e.target.value)} className="absolute -left-[9999px] h-px w-px opacity-0" />;
}

function Problem({ text }: { text: string | null }) {
  return (
    <div className="expand" data-open={text !== null}>
      <div>
        <p role="alert" className="pt-2 text-[12px] text-down">
          {text ?? " "}
        </p>
      </div>
    </div>
  );
}

function Sent({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div className="settle flex flex-col items-center px-6 py-8 text-center" role="status">
      <span className="grid h-11 w-11 place-items-center rounded-full bg-up-soft text-up">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
      <h3 className="mt-4 text-[15px] font-semibold tracking-[-0.01em]">{title}</h3>
      <p className="mt-1 max-w-[300px] text-[13px] leading-[1.55] text-muted">{body}</p>
      <div className="mt-5 flex gap-2">{children}</div>
    </div>
  );
}

const TARGET: Record<SourceType, { label: string; placeholder: string }> = {
  x: { label: "Handle", placeholder: "@handle or x.com link" },
  youtube: { label: "Channel", placeholder: "@channel or youtube.com link" },
  newsletter: { label: "Link", placeholder: "Substack, website or RSS address" },
  wallet: { label: "Wallet address", placeholder: "0x…" },
  other: { label: "Name or link", placeholder: "Who or what should we read?" },
};

/**
 * Ask for a source to be added. `look` picks the opener: a button for the top of Sources, or a
 * quiet line for the end of the list.
 */
export function RequestSource({ look = "button" }: { look?: "button" | "line" }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<SourceType>("x");
  const [target, setTarget] = useState("");
  const [trap, setTrap] = useState("");
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { status, send, reset, clearError } = useSend();
  const busy = status.state === "sending";

  function close() {
    if (busy) return;
    setOpen(false);
    // Cleared once the sheet has gone, so it does not empty while sliding away.
    if (status.state === "sent") setTimeout(again, 300);
  }
  function again() {
    setTarget("");
    setMissing(false);
    reset();
  }
  function submit() {
    if (!target.trim()) {
      setMissing(true);
      input.current?.focus();
      return;
    }
    void send({ kind: "source", sourceType: type, target, website: trap });
  }

  const opener =
    look === "button" ? (
      <button type="button" onClick={() => setOpen(true)} className="tap flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-[12px] text-muted hover:border-line-strong hover:text-fg">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
          <path d="M8 3v10M3 8h10" />
        </svg>
        Request a source
      </button>
    ) : (
      <p className="py-6 text-center text-[12.5px] text-faint">
        Missing someone?{" "}
        <button type="button" onClick={() => setOpen(true)} className="tap font-medium text-muted underline decoration-line-strong underline-offset-4 hover:text-fg">
          Request a source
        </button>
      </p>
    );

  const t = TARGET[type];
  return (
    <>
      {opener}
      <Sheet open={open} onClose={close} label="Request a source" dismissable={!busy} width={440}>
        {status.state === "sent" ? (
          <Sent title="Request sent" body="Thanks. Every request is looked at, and sources that fit show up here in Sources.">
            <button type="button" onClick={again} className="tap h-9 rounded-lg border border-line px-4 text-[13px] text-muted hover:border-line-strong hover:text-fg">
              Request another
            </button>
            <button type="button" onClick={close} autoFocus className="tap h-9 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90">
              Done
            </button>
          </Sent>
        ) : (
          <form
            className="relative px-6 pb-6 pt-6"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <h2 className="pr-8 text-[16px] font-semibold tracking-[-0.015em]">Request a source</h2>

            <fieldset className="mt-5">
              <legend className="mb-2 text-[12px] font-medium text-muted">Where they post</legend>
              <div className="flex flex-wrap gap-1.5">
                {SOURCE_TYPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={type === s}
                    onClick={() => {
                      setType(s);
                      setMissing(false);
                      clearError();
                      // Straight on to the handle: the type is chosen, the next thing to do is type.
                      input.current?.focus();
                    }}
                    className={`tap h-8 rounded-lg border px-3 text-[12.5px] ${type === s ? "border-line-strong bg-hover text-fg" : "border-line text-muted hover:text-fg"}`}
                  >
                    {SOURCE_LABEL[s]}
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="mt-4 block">
              <span className="mb-2 block text-[12px] font-medium text-muted">{t.label}</span>
              <input
                ref={input}
                data-autofocus
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value);
                  setMissing(false);
                  clearError();
                }}
                placeholder={t.placeholder}
                maxLength={MAX_TARGET}
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                aria-invalid={missing || undefined}
                className={`${field} h-10 ${missing ? "border-down" : "border-line"}`}
              />
            </label>

            <Trap value={trap} onChange={setTrap} />

            <Problem text={missing ? `Add the ${t.label.toLowerCase()} so we can find them.` : status.state === "error" ? status.text : null} />
            <button type="submit" disabled={busy} className="tap mt-4 h-10 w-full rounded-lg bg-fg text-[13.5px] font-medium text-bg hover:opacity-90 disabled:opacity-50">
              {busy ? "Sending" : "Send request"}
            </button>
          </form>
        )}
      </Sheet>
    </>
  );
}

type Note = Exclude<FeedbackKind, "source">;

const NOTES: { value: Note; label: string }[] = [
  { value: "feedback", label: "Feedback" },
  { value: "feature", label: "Feature request" },
  { value: "bug", label: "Bug" },
];

const PROMPT: Record<Note, string> = {
  feedback: "What's working, and what isn't?",
  feature: "What would make Kingmaker more useful to you?",
  bug: "What happened, and what did you expect instead?",
};

const THANKS: Record<Note, string> = {
  feedback: "Thanks for the feedback. It's read by the person building Kingmaker.",
  feature: "Thanks for the idea. Requests like this decide what gets built next.",
  bug: "Thanks for reporting it. It goes straight on the list to fix.",
};

/**
 * Feedback, a feature request or a bug, from Profile: a short card whose button opens the form in a
 * sheet. A signed-in person's note carries their account; a visitor's is sent without a name.
 */
export function FeedbackPanel() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Note>("feedback");
  const [text, setText] = useState("");
  const [trap, setTrap] = useState("");
  const [short, setShort] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const { status, send, reset, clearError } = useSend();
  const busy = status.state === "sending";
  const left = MAX_BODY - text.length;

  function submit() {
    if (text.trim().length < 3) {
      setShort(true);
      box.current?.focus();
      return;
    }
    void send({ kind, body: text, website: trap });
  }
  function again() {
    setText("");
    setShort(false);
    reset();
  }
  function close() {
    if (busy) return;
    setOpen(false);
    // Cleared once the sheet has gone, so it does not empty while sliding away.
    if (status.state === "sent") setTimeout(again, 300);
  }

  return (
    <section className="panel settle flex items-center gap-3 px-4 py-3.5">
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-[13px] font-medium">Feedback</span>
        <span className="mt-1 block text-[12px] text-muted">Ideas, feature requests or bugs</span>
      </span>
      <button type="button" onClick={() => setOpen(true)} className="tap h-8 shrink-0 rounded-lg border border-line px-3.5 text-[12.5px] text-fg hover:border-line-strong">
        Send feedback
      </button>

      <Sheet open={open} onClose={close} label="Send feedback" dismissable={!busy} width={480}>
        {status.state === "sent" ? (
          <Sent title="Sent" body={THANKS[kind]}>
            <button
              type="button"
              onClick={() => {
                again();
                // The box comes back on the next render; focus it once it is there.
                requestAnimationFrame(() => box.current?.focus());
              }}
              className="tap h-9 rounded-lg border border-line px-4 text-[13px] text-muted hover:border-line-strong hover:text-fg"
            >
              Send another
            </button>
            <button type="button" onClick={close} autoFocus className="tap h-9 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90">
              Done
            </button>
          </Sent>
        ) : (
          <form
            className="relative px-6 pb-6 pt-6"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <h2 className="pr-8 text-[16px] font-semibold tracking-[-0.015em]">Send feedback</h2>
            <div className="mt-4 flex">
              <Segmented
                size="sm"
                options={NOTES}
                value={kind}
                onChange={(k) => {
                  setKind(k);
                  clearError();
                  box.current?.focus();
                }}
              />
            </div>
            <textarea
              ref={box}
              data-autofocus
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setShort(false);
                clearError();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
              aria-label={NOTES.find((n) => n.value === kind)!.label}
              aria-invalid={short || undefined}
              placeholder={PROMPT[kind]}
              rows={5}
              maxLength={MAX_BODY}
              className={`${field} mt-3 min-h-[128px] resize-y py-2.5 leading-[1.5] ${short ? "border-down" : "border-line"}`}
            />
            <Trap value={trap} onChange={setTrap} />
            <Problem text={short ? "Write a few words first." : status.state === "error" ? status.text : null} />
            {left < 200 ? <p className={`pt-2 text-right text-[11.5px] ${left < 40 ? "text-down" : "text-faint"}`}>{left} characters left</p> : null}
            <button type="submit" disabled={busy} className="tap mt-4 h-10 w-full rounded-lg bg-fg text-[13.5px] font-medium text-bg hover:opacity-90 disabled:opacity-50">
              {busy ? "Sending" : "Send"}
            </button>
          </form>
        )}
      </Sheet>
    </section>
  );
}
