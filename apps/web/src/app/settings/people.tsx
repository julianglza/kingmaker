"use client";

import { useOptimistic, useState, useTransition } from "react";
import { Avatar } from "@/components/account/avatar";
import { Empty, Pill } from "@/components/ui";
import type { Member, WaitlistEntry } from "@/lib/account";
import { inviteWaitlisted, resendInvite, setMemberAccess, type InviteResult } from "./actions";

/** A line under a row saying what happened to the invite email just sent. */
type Note = { tone: "up" | "down" | "muted"; text: string };

function noteFor(result: InviteResult | false, email: string | null, none: string): Note {
  if (result === false) return { tone: "down", text: "That didn't save. Try again." };
  if (result.sent === true) return { tone: "up", text: `Invite emailed${email ? ` to ${email}` : ""}` };
  if (result.sent === false) return { tone: "down", text: `Let in, but the email didn't send: ${result.error}` };
  return { tone: "muted", text: none };
}

function NoteLine({ note }: { note: Note | undefined }) {
  if (!note) return null;
  const color = note.tone === "up" ? "text-up" : note.tone === "down" ? "text-down" : "text-muted";
  return (
    <span role="status" className={`settle mt-1 block text-[11.5px] ${color}`}>
      {note.text}
    </span>
  );
}

/** Everyone with an account. The admin lets people in (which emails them an invite), or sends them back. */
export function People({ rows }: { rows: Member[] }) {
  const [list, apply] = useOptimistic(rows, (cur, change: { id: string; access: Member["access"] }) => cur.map((m) => (m.user_id === change.id ? { ...m, access: change.access } : m)));
  const [, start] = useTransition();
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = list.filter((m) => m.access === "waitlist").length;

  if (list.length === 0) return <div className="panel"><Empty title="Nobody yet" /></div>;
  return (
    <section className="panel settle overflow-hidden">
      <div className="flex h-10 items-center gap-2 border-b border-line px-3.5">
        <h3 className="text-[12.5px] font-medium">Accounts</h3>
        <span className="num text-[11px] text-faint">{list.length}</span>
        {waiting > 0 ? <span className="ml-auto text-[11.5px] text-muted">{waiting} waiting</span> : null}
      </div>
      <ul className="scroll-thin max-h-[420px]">
        {list.map((m, i) => {
          const toggle = (access: Member["access"]) =>
            start(async () => {
              apply({ id: m.user_id, access });
              setBusy(m.user_id);
              const result = await setMemberAccess(m.user_id, access);
              setBusy(null);
              setNotes((n) => ({ ...n, [m.user_id]: access === "active" ? noteFor(result, m.email, "Let in. They sign in with their wallet or Google.") : { tone: "muted", text: "Moved to the waitlist." } }));
            });
          return (
            <li key={m.user_id} className="stagger row flex min-h-[52px] items-center gap-3 border-b border-line px-3.5 py-2 last:border-b-0" style={{ "--i": i } as React.CSSProperties}>
              <Avatar seed={m.user_id} name={m.display_name} size={28} />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-medium">{m.display_name ?? "Unnamed"}</span>
                  {m.role === "admin" ? <Pill tone="accent">Admin</Pill> : null}
                  {m.invited_via === "link" ? <Pill>Invite link</Pill> : null}
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-muted">{[m.handle ? `@${m.handle}` : null, m.email].filter(Boolean).join(" · ") || "Wallet"}</span>
                <NoteLine note={notes[m.user_id]} />
              </span>
              {m.role === "admin" ? null : m.access === "waitlist" ? (
                <button onClick={() => toggle("active")} disabled={busy === m.user_id} className="tap h-7 rounded-lg bg-fg px-3 text-[12px] font-medium text-bg hover:opacity-90 disabled:opacity-60">
                  {busy === m.user_id ? "Sending…" : "Let in"}
                </button>
              ) : (
                <button onClick={() => toggle("waitlist")} disabled={busy === m.user_id} className="tap h-7 rounded-lg px-3 text-[12px] text-muted hover:bg-raised hover:text-fg disabled:opacity-60">
                  {busy === m.user_id ? "Moving…" : "Move to waitlist"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * Emails left on the waitlist page. Inviting one lets that address in and emails it an invite; they
 * sign in at the site with it, get their code, and the app opens (an account already waiting is let
 * in at once). An invited address that has not signed in yet can be sent the invite again.
 */
export function Waitlist({ rows }: { rows: WaitlistEntry[] }) {
  const [list, apply] = useOptimistic(rows, (cur, id: string) => cur.map((w) => (w.id === id ? { ...w, invited_at: w.invited_at ?? new Date().toISOString() } : w)));
  const [, start] = useTransition();
  const [copied, setCopied] = useState(false);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = list.filter((w) => !w.invited_at);

  async function copy() {
    await navigator.clipboard.writeText(waiting.map((w) => w.email).join(", "));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const send = (w: WaitlistEntry, first: boolean) =>
    start(async () => {
      if (first) apply(w.id);
      setBusy(w.id);
      const result = first ? await inviteWaitlisted(w.id) : await resendInvite(w.id);
      setBusy(null);
      const note = noteFor(result, w.email, "");
      setNotes((n) => ({ ...n, [w.id]: first ? note : { ...note, text: note.text.replace("Let in, but the email", "The email") } }));
    });

  return (
    <section className="panel settle overflow-hidden">
      <div className="flex h-10 items-center gap-2 border-b border-line px-3.5">
        <h3 className="text-[12.5px] font-medium">Waitlist</h3>
        <span className="num text-[11px] text-faint">{list.length}</span>
        {waiting.length > 0 ? (
          <button onClick={copy} className="tap ml-auto h-7 rounded-lg px-2.5 text-[11.5px] text-muted hover:bg-raised hover:text-fg">
            {copied ? "Copied" : `Copy ${waiting.length} waiting`}
          </button>
        ) : null}
      </div>
      {list.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted">Nobody has left an email yet.</p>
      ) : (
        <ul className="scroll-thin max-h-[420px]">
          {list.map((w) => {
            const signedIn = w.account === "active";
            return (
              <li key={w.id} className="row flex min-h-[46px] items-center gap-3 border-b border-line px-3.5 py-2 last:border-b-0">
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[13.5px]">{w.email}</span>
                  <span className="mt-0.5 block text-[11.5px] text-faint">
                    Joined {day(w.created_at)}
                    {w.invited_at ? ` · invited ${day(w.invited_at)}` : ""}
                    {signedIn ? " · signed in" : w.account === "waitlist" ? " · has an account, waiting" : ""}
                  </span>
                  <NoteLine note={notes[w.id]} />
                </span>
                {!w.invited_at ? (
                  <button onClick={() => send(w, true)} disabled={busy === w.id} className="tap h-7 rounded-lg bg-fg px-3 text-[12px] font-medium text-bg hover:opacity-90 disabled:opacity-60">
                    {busy === w.id ? "Sending…" : "Invite"}
                  </button>
                ) : signedIn ? (
                  <span className="text-[12px] text-muted">Invited</span>
                ) : (
                  <button onClick={() => send(w, false)} disabled={busy === w.id} className="tap h-7 rounded-lg border border-line px-3 text-[12px] text-muted hover:border-line-strong hover:text-fg disabled:opacity-60">
                    {busy === w.id ? "Sending…" : "Send again"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="border-t border-line px-3.5 py-2.5 text-[11.5px] leading-relaxed text-faint">
        Inviting lets that address in and emails them an invite to sign in. Didn't arrive? Send it again.
      </p>
    </section>
  );
}
