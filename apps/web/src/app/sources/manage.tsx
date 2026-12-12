"use client";

import Link from "next/link";
import { useMemo, useOptimistic, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { Segmented } from "@/components/segmented";
import { Avatar, Empty, Pill } from "@/components/ui";
import { ago } from "@/lib/format";
import type { ManagedAccount, ManagedFeed, ManagedShow, PendingConfirmation, SourceManager } from "@/lib/sources";
import { changeFeedName, confirmationDone } from "./actions";
import { FeedSwitch, MuteSwitch, RemoveFeed } from "./controls";
import { kindLabel } from "./kinds";

const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

/** The billing page a provider names in an out-of-credits error, when it is one we know. */
export function billingLink(raw: string): string | null {
  if (!/\b402\b|credits? depleted|payment required/i.test(raw)) return null;
  const url = raw.match(/https:\/\/console\.x\.com[^"\s]*/)?.[0];
  return url ?? null;
}

/**
 * A feed's last error, said plainly. What a service sends back is often a block of JSON; the row
 * shows what it means and what to do, and the full text stays in the tooltip.
 */
export function plainError(raw: string): string {
  if (/\b402\b|credits? depleted|payment required/i.test(raw)) return "Out of credits: nothing new is being fetched. Add credits with the provider to resume.";
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid.*(key|token)/i.test(raw)) return "The provider rejected the key. Check that it is still valid.";
  if (/\b429\b|rate.?limit|too many requests/i.test(raw)) return "Rate limited by the provider. It will be tried again shortly.";
  if (/\b5\d\d\b|timeout|timed out|ECONN|ENOTFOUND|fetch failed/i.test(raw)) return "The provider did not answer. It will be tried again shortly.";
  // Anything else: the message without the JSON around it.
  const text = raw.replace(/\{[\s\S]*\}/g, "").replace(/\s+/g, " ").trim();
  return (text || "Could not be read").slice(0, 140);
}

type Shown = "all" | "on" | "off";

const SHOWN: { value: Shown; label: string }[] = [
  { value: "all", label: "All" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`shrink-0 text-faint transition-transform duration-300 ease-out-soft ${open ? "rotate-90" : ""}`}>
      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Green when the feed last read fine, red when it failed, grey when off or not read yet. */
function Health({ feed }: { feed: ManagedFeed }) {
  const tone = !feed.enabled ? "bg-faint" : feed.lastError ? "bg-down" : feed.lastSuccessAt ? "bg-up" : "bg-faint";
  const title = !feed.enabled ? "Off" : feed.lastError ? feed.lastError : feed.lastSuccessAt ? "Reading" : "Not read yet";
  return <span title={title} className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone}`} />;
}

function Section({ title, count, note, children }: { title: string; count?: number; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel settle mb-4 overflow-hidden">
      <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
        <h2 className="text-[12.5px] font-medium">{title}</h2>
        {count !== undefined ? <span className="num text-[11px] text-faint">{count}</span> : null}
        {note ? <span className="label ml-auto truncate">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** The feed's name, renamed in place: click it, type, press Enter. */
function FeedName({ id, name }: { id: string; name: string }) {
  const [shown, setShown] = useOptimistic(name);
  const [editing, setEditing] = useState(false);
  const [, start] = useTransition();
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} title="Rename" className="tap min-w-0 truncate text-left text-[13px] font-medium hover:underline">
        {shown}
      </button>
    );
  }
  const save = (value: string) => {
    setEditing(false);
    const next = value.trim();
    if (!next || next === shown) return;
    start(async () => {
      setShown(next);
      await changeFeedName(id, next);
    });
  };
  return (
    <input
      autoFocus
      defaultValue={shown}
      maxLength={60}
      aria-label="Feed name"
      onBlur={(e) => save(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") save(e.currentTarget.value);
        if (e.key === "Escape") setEditing(false);
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-bg px-2 text-[13px] font-medium outline-none"
    />
  );
}

/** One account with its activity and its switch. Off hides it everywhere and stops reading its posts. */
function AccountCell({ a, now, i }: { a: ManagedAccount; now: number; i: number }) {
  const takes = a.signals - a.calls;
  const who = a.kind === "x_account" && a.handle ? `@${a.handle}` : kindLabel(a);
  return (
    <li className="stagger row flex items-center gap-3 border-b border-r border-line px-3.5" style={stagger(Math.min(i, 24))}>
      <Link href={`/source/${a.id}`} className={`flex h-[52px] min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-300 ${a.muted ? "opacity-45" : ""}`}>
        <Avatar src={a.avatar} name={a.name} size={28} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[12.5px] font-medium">{a.name}</span>
          <span className="num mt-0.5 block truncate text-[11px] text-faint">
            <span className="font-sans">{who}</span> · {a.calls} <span className="font-sans">{a.calls === 1 ? "call" : "calls"}</span> · {takes}{" "}
            <span className="font-sans">{takes === 1 ? "take" : "takes"}</span>
          </span>
        </span>
        <span className="num shrink-0 text-[11px] text-faint" title={a.lastItemAt ? `Last posted ${new Date(a.lastItemAt).toLocaleString()}` : "Nothing stored yet"}>
          {a.lastItemAt ? ago(a.lastItemAt, now) : "–"}
        </span>
      </Link>
      <MuteSwitch id={a.id} name={a.name} muted={a.muted} />
    </li>
  );
}

/** Accounts in a grid, with a search and an on/off filter once there are enough to need them. */
function AccountGrid({ accounts, now, empty }: { accounts: ManagedAccount[]; now: number; empty: string }) {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase().replace(/^@/, "");
    return accounts.filter(
      (a) =>
        (shown === "all" || (shown === "on" ? !a.muted : a.muted)) &&
        (!term || a.name.toLowerCase().includes(term) || (a.handle ?? "").toLowerCase().includes(term)),
    );
  }, [accounts, q, shown]);
  if (accounts.length === 0) return <p className="px-3.5 py-3 text-[12px] text-faint">{empty}</p>;
  return (
    <>
      {accounts.length > 6 ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find an account"
            aria-label="Find an account"
            spellCheck={false}
            className="tap h-7 min-w-[160px] flex-1 rounded-lg border border-line bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong"
          />
          <Segmented size="sm" options={SHOWN} value={shown} onChange={setShown} />
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="px-3.5 py-3 text-[12px] text-faint">No accounts match</p>
      ) : (
        <ul className="-mb-px -mr-px grid sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((a, i) => (
            <AccountCell key={a.id} a={a} now={now} i={i} />
          ))}
        </ul>
      )}
    </>
  );
}

/** A feed that brings in many accounts (an X list, the tracked traders): open it to switch them one by one. */
function AccountFeed({ feed, now, noun, defaultOpen = false, hint }: { feed: ManagedFeed; now: number; noun: string; defaultOpen?: boolean; hint?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const off = feed.accounts.filter((a) => a.muted).length;
  return (
    <div className="border-b border-line last:border-0">
      <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-1.5">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? `Hide ${feed.name}'s accounts` : `Show ${feed.name}'s accounts`} className="tap -ml-1 grid h-6 w-6 shrink-0 place-items-center rounded-md hover:bg-hover">
          <Chevron open={open} />
        </button>
        <Health feed={feed} />
        <span className={`min-w-0 flex-1 leading-tight transition-opacity duration-300 ${feed.enabled ? "" : "opacity-45"}`}>
          <span className="flex min-w-0 items-center gap-2">
            <FeedName id={feed.id} name={feed.name} />
          </span>
          <span className="num mt-0.5 block truncate text-[11px] text-faint">
            {feed.accounts.length} <span className="font-sans">{noun}</span>
            {off ? (
              <>
                {" "}· {off} <span className="font-sans">off</span>
              </>
            ) : null}{" "}
            · {feed.items.toLocaleString("en-US")} <span className="font-sans">items · {feed.lastSuccessAt ? <span title="Last read">{ago(feed.lastSuccessAt, now)}</span> : "not read yet"}</span>
          </span>
          {hint ? <span className="mt-0.5 block truncate text-[11px] text-muted">{hint}</span> : null}
          {feed.lastError && feed.enabled ? (
            <span className="mt-0.5 block truncate text-[11px] text-down" title={feed.lastError}>
              {plainError(feed.lastError)}
              {/* Where to fix it, when the provider's own message says where. */}
              {billingLink(feed.lastError) ? (
                <a href={billingLink(feed.lastError)!} target="_blank" rel="noreferrer" className="tap ml-1.5 underline decoration-down/40 underline-offset-2 hover:decoration-down">
                  Open billing ↗
                </a>
              ) : null}
            </span>
          ) : null}
        </span>
        {feed.removable ? <RemoveFeed id={feed.id} name={feed.name} /> : null}
        <FeedSwitch id={feed.id} name={feed.name} enabled={feed.enabled} />
      </div>
      <div className="expand" data-open={open}>
        <div className="border-t border-line">
          {open ? <AccountGrid accounts={feed.accounts} now={now} empty={`No ${noun} yet: they appear after the first read.`} /> : null}
        </div>
      </div>
    </div>
  );
}

/** A show: its own switch, a switch for each part of the channel it is read from, and its guests. */
function ShowRow({ show, now, i }: { show: ManagedShow; now: number; i: number }) {
  const [open, setOpen] = useState(false);
  const a = show.show;
  const on = show.feeds.some((f) => f.enabled);
  return (
    <li className="stagger border-b border-line last:border-0" style={stagger(i)}>
      <div className="flex min-h-[56px] items-center gap-3 px-3.5 py-2">
        {a ? (
          <Link href={`/source/${a.id}`} className={`flex min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-300 ${a.muted || !on ? "opacity-45" : ""}`}>
            <Avatar src={a.avatar} name={a.name} size={30} />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13px] font-medium">{show.name}</span>
              <span className="num mt-0.5 block truncate text-[11px] text-faint">
                {a.calls} <span className="font-sans">{a.calls === 1 ? "call" : "calls"}</span> · {a.signals - a.calls} <span className="font-sans">takes</span> · {a.items}{" "}
                <span className="font-sans">episodes{a.lastItemAt ? <span title="Latest episode"> · {ago(a.lastItemAt, now)}</span> : null}</span>
              </span>
            </span>
          </Link>
        ) : (
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-[13px] font-medium">{show.name}</span>
            <span className="mt-0.5 block text-[11px] text-faint">Not read yet</span>
          </span>
        )}
        {show.guests.length ? (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="tap flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-fg">
            {show.guests.length} {show.guests.length === 1 ? "person" : "people"} <Chevron open={open} />
          </button>
        ) : null}
        {a ? <MuteSwitch id={a.id} name={show.name} muted={a.muted} /> : null}
      </div>
      <div className="flex flex-wrap gap-1.5 px-3.5 pb-2.5 pl-[58px]">
        {show.feeds.map((f) => (
          <span key={f.id} className={`flex h-7 items-center gap-2 rounded-lg border border-line bg-bg pl-2 pr-1 ${f.enabled ? "" : "opacity-60"}`} title={f.lastError ?? f.name}>
            <Health feed={f} />
            <span className="text-[11.5px] text-muted">{f.label}</span>
            <span className="num text-[10.5px] text-faint">{f.items}</span>
            {f.removable ? <RemoveFeed id={f.id} name={f.name} /> : null}
            <FeedSwitch id={f.id} name={f.name} enabled={f.enabled} />
          </span>
        ))}
      </div>
      <div className="expand" data-open={open}>
        <div className="border-t border-line">{open ? <AccountGrid accounts={show.guests} now={now} empty="No one heard yet" /> : null}</div>
      </div>
    </li>
  );
}

/**
 * A newsletter asking the inbox to confirm a subscription. The link came in an email, so where it
 * goes is shown beside it, and opening it is left to the admin.
 */
function ConfirmationRow({ c, now }: { c: PendingConfirmation; now: number }) {
  const [busy, start] = useTransition();
  return (
    <li className="row flex min-h-[52px] items-center gap-3 border-b border-line px-3.5 py-1.5 last:border-0">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn" />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12.5px] font-medium">{c.newsletter}</span>
        <span className="mt-0.5 block truncate text-[11px] text-faint">
          {c.subject ?? "Confirm your subscription"} · {ago(c.receivedAt, now)}
        </span>
      </span>
      <a href={c.link} target="_blank" rel="noopener noreferrer nofollow" className="tap shrink-0 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-line-strong" title={c.link}>
        Confirm on <span className="font-medium">{c.host}</span> ↗
      </a>
      <button type="button" disabled={busy} onClick={() => start(async () => void (await confirmationDone(c.id)))} className="tap shrink-0 text-[11.5px] text-faint hover:text-fg disabled:opacity-40">
        Done
      </button>
    </li>
  );
}

function FeedRowSimple({ feed, now }: { feed: ManagedFeed; now: number }) {
  return (
    <li className="row flex min-h-[48px] items-center gap-3 border-b border-line px-3.5 py-1.5 last:border-0">
      <Health feed={feed} />
      <span className={`min-w-0 flex-1 leading-tight ${feed.enabled ? "" : "opacity-45"}`}>
        <FeedName id={feed.id} name={feed.name} />
        <span className="num mt-0.5 block truncate text-[11px] text-faint">
          {feed.items.toLocaleString("en-US")} <span className="font-sans">issues · {feed.lastSuccessAt ? <span title="Last read">{ago(feed.lastSuccessAt, now)}</span> : "not read yet"}</span>
        </span>
      </span>
      {feed.removable ? <RemoveFeed id={feed.id} name={feed.name} /> : null}
      <FeedSwitch id={feed.id} name={feed.name} enabled={feed.enabled} />
    </li>
  );
}

/** Everything the feed is built from, with a switch for each feed and each account in it. */
export function Manager({ data, now, addForm }: { data: SourceManager; now: number; addForm: ReactNode }) {
  const xAccounts = new Set(data.lists.flatMap((l) => l.accounts.map((a) => a.id)));
  return (
    <>
      <Section title="X lists" count={data.lists.length} note={`${xAccounts.size} accounts · paid per post read`}>
        {data.lists.length === 0 ? <Empty title="No X lists" /> : data.lists.map((l) => <AccountFeed key={l.id} feed={l} now={now} noun="accounts" />)}
      </Section>
      <Section title="Shows" count={data.shows.length} note="Each show's lives, videos and podcast switch separately">
        {data.shows.length === 0 ? (
          <Empty title="No shows" />
        ) : (
          <ul>
            {data.shows.map((s, i) => (
              <ShowRow key={s.key} show={s} now={now} i={i} />
            ))}
          </ul>
        )}
      </Section>
      {data.traders.length ? (
        <Section title="Traders" count={data.traders.reduce((n, t) => n + t.accounts.length, 0)} note="Hyperliquid · switching one off hides it">
          {data.traders.map((t) => (
            <AccountFeed key={t.id} feed={t} now={now} noun="wallets" />
          ))}
        </Section>
      ) : null}
      <Section
        title="Newsletters"
        count={data.inboxes.reduce((n, f) => n + f.accounts.length, 0) + data.newsletters.length}
        note="By email from the newsletter inbox, or by RSS"
      >
        {data.confirmations.length ? (
          <div className="border-b border-line">
            <p className="label px-3.5 pb-1 pt-2.5">Waiting for you to confirm</p>
            <ul>
              {data.confirmations.map((c) => (
                <ConfirmationRow key={c.id} c={c} now={now} />
              ))}
            </ul>
          </div>
        ) : null}
        {data.inboxes.map((f) => (
          <AccountFeed
            key={f.id}
            feed={f}
            now={now}
            noun="newsletters"
            hint={
              <>
                Subscribe with <span className="font-medium text-fg">{f.ref}</span>
              </>
            }
          />
        ))}
        {data.inboxes.length === 0 ? (
          <p className="border-b border-line px-3.5 py-3 text-[12px] text-faint">
            No newsletter inbox yet. Most newsletters only send email: set the IMAP_* values in .env, then run{" "}
            <code className="num text-muted">npm run cli -- feed:add email &lt;inbox address&gt;</code>.
          </p>
        ) : null}
        {data.newsletters.length ? (
          <ul>
            {data.newsletters.map((n) => (
              <FeedRowSimple key={n.id} feed={n} now={now} />
            ))}
          </ul>
        ) : null}
      </Section>
      <section className="panel settle mb-4 overflow-hidden">
        <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
          <h2 className="text-[12.5px] font-medium">Add a source</h2>
          <Pill>Admin</Pill>
        </div>
        {addForm}
      </section>
    </>
  );
}
