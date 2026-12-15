"use client";

import Link from "next/link";
import { useMemo, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { openSignIn } from "@/components/account/open";
import { Segmented } from "@/components/segmented";
import { Avatar } from "@/components/ui";
import { ago } from "@/lib/format";
import type { MyAccount, MyCatalog, MyGroup } from "@/lib/sources";
import { hideForMe } from "./actions";
import { Switch } from "./controls";
import { RequestSource } from "@/components/feedback/forms";

/**
 * What goes into one person's feed. Every source is read for everyone; here each person keeps
 * sources, or whole groups of them, out of their own feed, research and holdings notes. Nothing
 * here changes what anyone else sees, or what the platform reads and pays for.
 */

type Shown = "all" | "on" | "off";
const SHOWN: { value: Shown; label: string }[] = [
  { value: "all", label: "All" },
  { value: "on", label: "Shown" },
  { value: "off", label: "Hidden" },
];

const stagger = (i: number) => ({ "--i": Math.min(i, 24) }) as CSSProperties;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`shrink-0 text-faint transition-transform duration-300 ease-out-soft ${open ? "rotate-90" : ""}`}>
      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface State {
  sources: Set<string>;
  feeds: Set<string>;
}

/** The hidden sets as the server sent them. */
function initial(data: MyCatalog): State {
  const groups = [...data.lists, ...data.traders, ...data.newsletters];
  const accounts = [...groups.flatMap((g) => g.accounts), ...data.shows.flatMap((s) => [s.show, ...s.guests])];
  return {
    sources: new Set(accounts.filter((a) => a.hidden).map((a) => a.id)),
    feeds: new Set(groups.filter((g) => g.hidden).map((g) => g.id)),
  };
}

function matches(a: MyAccount, term: string): boolean {
  return !term || a.name.toLowerCase().includes(term) || (a.handle ?? "").toLowerCase().includes(term);
}

/** Who it is (an X handle; the section already says what kind), what it has said, and when it last posted. */
function Meta({ a, now }: { a: MyAccount; now: number }) {
  const takes = a.signals - a.calls;
  const parts: ReactNode[] = [];
  if (a.kind === "x_account" && a.handle) parts.push(<span key="h" className="font-sans">@{a.handle}</span>);
  parts.push(
    <span key="c">
      {a.calls} <span className="font-sans">{a.calls === 1 ? "call" : "calls"}</span> · {takes} <span className="font-sans">{takes === 1 ? "take" : "takes"}</span>
    </span>,
  );
  if (a.lastItemAt) parts.push(<span key="t" className="font-sans" title="Last active">{ago(a.lastItemAt, now)}</span>);
  return (
    <span className="num mt-0.5 block truncate text-[11px] text-faint">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? " · " : null}
          {p}
        </span>
      ))}
    </span>
  );
}

function AccountCell({
  a,
  on,
  locked,
  canSave,
  onToggle,
  now,
  i,
}: {
  a: MyAccount;
  on: boolean;
  /** Hidden with its whole group: shown dimmed, with its own switch out of reach until the group is back. */
  locked: string | null;
  canSave: boolean;
  onToggle: (next: boolean) => void;
  now: number;
  i: number;
}) {
  const visible = on && !locked;
  return (
    <li className="stagger row flex items-center gap-3 border-b border-r border-line px-3.5" style={stagger(i)}>
      <Link href={`/source/${a.id}`} className={`flex h-[54px] min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-300 ${visible ? "" : "opacity-40"}`}>
        <Avatar src={a.avatar} name={a.name} size={28} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[12.5px] font-medium">{a.name}</span>
          <Meta a={a} now={now} />
        </span>
      </Link>
      <span title={locked ? `Hidden with ${locked}` : undefined} className={locked ? "pointer-events-none opacity-40" : ""}>
        <Switch on={visible} label={visible ? `Hide ${a.name} from my feed` : `Show ${a.name} in my feed`} onChange={(next) => (canSave ? onToggle(next) : openSignIn("Sign in to choose what your feed shows."))} />
      </span>
    </li>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <ul className="-mb-px -mr-px grid sm:grid-cols-2 xl:grid-cols-3">{children}</ul>;
}

function Section({ title, count, children }: { title: string; count: string; children: ReactNode }) {
  return (
    <section className="panel settle mb-4 overflow-hidden">
      <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
        <h2 className="text-[12.5px] font-medium">{title}</h2>
        <span className="num text-[11px] text-faint">{count}</span>
      </div>
      {children}
    </section>
  );
}

interface GroupProps {
  g: MyGroup;
  noun: string;
  state: State;
  open: boolean;
  filtering: boolean;
  keep: (a: MyAccount) => boolean;
  /** Whether the account still reaches the feed through another group that is shown. */
  elsewhere: (a: MyAccount, group: string) => boolean;
  onOpen: () => void;
  toggle: (kind: "source" | "feed", id: string, hide: boolean) => void;
  canSave: boolean;
  now: number;
}

/** A group (an X list, the traders, the newsletter inbox): one switch for all of it, and each account inside. */
function GroupBlock({ g, noun, state, open, filtering, keep, elsewhere, onOpen, toggle, canSave, now }: GroupProps) {
  const rows = g.accounts.filter(keep);
  if (filtering && rows.length === 0) return null;
  const isOpen = filtering || open;
  const groupOn = !state.feeds.has(g.id);
  const showing = groupOn ? g.accounts.filter((a) => !state.sources.has(a.id)).length : 0;
  return (
    <div className="border-b border-line last:border-0">
      <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-1.5">
        <button type="button" onClick={onOpen} aria-expanded={isOpen} className="tap flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <span className="-ml-1 grid h-6 w-6 shrink-0 place-items-center rounded-md hover:bg-hover">
            <Chevron open={isOpen} />
          </span>
          <span className={`min-w-0 flex-1 leading-tight transition-opacity duration-300 ${groupOn ? "" : "opacity-45"}`}>
            <span className="block truncate text-[13px] font-medium">{g.name}</span>
            <span className="num mt-0.5 block text-[11px] text-faint">
              {groupOn ? (
                <>
                  {showing} <span className="font-sans">of</span> {g.accounts.length} <span className="font-sans">{noun} in your feed</span>
                </>
              ) : (
                <span className="font-sans">Hidden from your feed</span>
              )}
            </span>
          </span>
        </button>
        <Switch on={groupOn} label={groupOn ? `Hide all of ${g.name}` : `Show ${g.name} again`} onChange={(next) => toggle("feed", g.id, !next)} />
      </div>
      <div className="expand" data-open={isOpen}>
        <div className="border-t border-line">
          {isOpen ? (
            <Grid>
              {rows.map((a, i) => (
                <AccountCell
                  key={a.id}
                  a={a}
                  i={i}
                  now={now}
                  canSave={canSave}
                  on={!state.sources.has(a.id)}
                  locked={groupOn || elsewhere(a, g.id) ? null : g.name}
                  onToggle={(next) => toggle("source", a.id, !next)}
                />
              ))}
            </Grid>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function MySources({ data, canSave, now }: { data: MyCatalog; canSave: boolean; now: number }) {
  const [state, setState] = useState<State>(() => initial(data));
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();
  const term = q.trim().toLowerCase().replace(/^@/, "");

  /** Saved in the background; the switch moves at once and moves back if saving fails. */
  function toggle(kind: "source" | "feed", id: string, hide: boolean) {
    if (!canSave) return openSignIn("Sign in to choose what your feed shows.");
    const key = kind === "source" ? "sources" : "feeds";
    const apply = (h: boolean) =>
      setState((s) => {
        const next = new Set(s[key]);
        if (h) next.add(id);
        else next.delete(id);
        return { ...s, [key]: next };
      });
    apply(hide);
    setError(null);
    start(async () => {
      const ok = await hideForMe(kind, id, hide).catch(() => false);
      if (!ok) {
        apply(!hide);
        setError("That change was not saved. Try again.");
      }
    });
  }
  const flip = (id: string) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  // An account reaches the feed when it is not hidden itself and not every group it comes from is hidden.
  const groupsOf = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const g of [...data.lists, ...data.traders, ...data.newsletters]) for (const a of g.accounts) out.set(a.id, [...(out.get(a.id) ?? []), g.id]);
    return out;
  }, [data]);
  const visible = (a: MyAccount) => {
    if (state.sources.has(a.id)) return false;
    const groups = groupsOf.get(a.id) ?? [];
    return groups.length === 0 || groups.some((id) => !state.feeds.has(id));
  };
  const everyone = useMemo(() => {
    const seen = new Map<string, MyAccount>();
    for (const g of [...data.lists, ...data.traders, ...data.newsletters]) for (const a of g.accounts) seen.set(a.id, a);
    for (const s of data.shows) for (const a of [s.show, ...s.guests]) seen.set(a.id, a);
    return [...seen.values()];
  }, [data]);
  const shownCount = everyone.filter(visible).length;
  const hiddenAny = state.sources.size + state.feeds.size > 0;

  const keep = (a: MyAccount) => matches(a, term) && (shown === "all" || (shown === "on" ? visible(a) : !visible(a)));
  const filtering = term !== "" || shown !== "all";

  function resetAll() {
    for (const id of state.sources) toggle("source", id, false);
    for (const id of state.feeds) toggle("feed", id, false);
  }

  const group = (g: MyGroup, noun: string) => (
    <GroupBlock
      key={g.id}
      g={g}
      noun={noun}
      state={state}
      open={open.has(g.id)}
      filtering={filtering}
      keep={keep}
      elsewhere={(a, id) => (groupsOf.get(a.id) ?? []).some((other) => other !== id && !state.feeds.has(other))}
      onOpen={() => flip(g.id)}
      toggle={toggle}
      canSave={canSave}
      now={now}
    />
  );
  const shows = data.shows.filter((s) => keep(s.show) || s.guests.some(keep));
  const count = (list: MyAccount[]) => {
    const unique = [...new Map(list.map((a) => [a.id, a])).values()];
    return `${unique.filter(visible).length} of ${unique.length}`;
  };
  const nothing = filtering && !data.lists.some((g) => g.accounts.some(keep)) && shows.length === 0 && ![...data.traders, ...data.newsletters].some((g) => g.accounts.some(keep));

  return (
    <div className="settle">
      {!canSave ? (
        <div className="panel mb-4 flex flex-wrap items-center gap-3 px-3.5 py-3">
          <p className="min-w-0 flex-1 text-[12.5px] text-muted">Everything is in your feed. Sign in to hide the sources you do not want.</p>
          <button type="button" onClick={() => openSignIn("Sign in to choose what your feed shows.")} className="tap h-8 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90">
            Sign in
          </button>
        </div>
      ) : null}

      <div className="panel mb-4 overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3">
          <p className="min-w-0 flex-1 text-[13px] font-medium leading-tight">
            <span className="num">{shownCount}</span> of <span className="num">{everyone.length}</span> sources in your feed
          </p>
          {hiddenAny && canSave ? (
            <button type="button" onClick={resetAll} className="tap h-8 shrink-0 rounded-lg border border-line px-3 text-[12px] text-muted hover:border-line-strong hover:text-fg">
              Show everything
            </button>
          ) : null}
          <RequestSource />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3.5 py-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a source"
            aria-label="Find a source"
            spellCheck={false}
            className="tap h-8 min-w-[180px] flex-1 rounded-lg border border-line bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong"
          />
          <Segmented size="sm" options={SHOWN} value={shown} onChange={setShown} />
        </div>
        <div className="expand" data-open={error !== null}>
          <div>
            <p role="status" className="px-3.5 pb-2 text-[12px] text-down">
              {error ?? " "}
            </p>
          </div>
        </div>
      </div>

      {nothing ? (
        <p className="panel mb-4 px-3.5 py-4 text-center text-[12.5px] text-faint">
          {shown === "off" && !hiddenAny && !term ? "You have not hidden anything. Everything is in your feed." : "No sources match."}
        </p>
      ) : null}

      {data.lists.some((g) => !filtering || g.accounts.some(keep)) ? (
        <Section title="X lists" count={count(data.lists.flatMap((l) => l.accounts))}>
          {data.lists.map((g) => group(g, "accounts"))}
        </Section>
      ) : null}

      {shows.length ? (
        <Section title="Shows" count={count(data.shows.map((s) => s.show))}>
          <Grid>
            {shows
              .filter((s) => keep(s.show))
              .map((s, i) => (
                <AccountCell key={s.show.id} a={s.show} i={i} now={now} canSave={canSave} on={!state.sources.has(s.show.id)} locked={null} onToggle={(next) => toggle("source", s.show.id, !next)} />
              ))}
          </Grid>
          {data.shows.some((s) => s.guests.length) && !filtering ? (
            <div className="flex flex-wrap gap-1.5 border-t border-line px-3.5 py-2.5">
              <span className="label mr-1 self-center">Hosts and guests</span>
              {data.shows
                .filter((s) => s.guests.length)
                .map((s) => (
                  <button
                    key={s.show.id}
                    type="button"
                    aria-pressed={open.has(s.show.id)}
                    onClick={() => flip(s.show.id)}
                    className={`tap h-7 rounded-lg border px-2.5 text-[11.5px] ${open.has(s.show.id) ? "border-line-strong bg-hover text-fg" : "border-line text-muted hover:text-fg"}`}
                  >
                    {s.show.name} · {s.guests.length}
                  </button>
                ))}
            </div>
          ) : null}
          {shows
            .filter((s) => s.guests.length > 0 && (filtering ? s.guests.some(keep) : open.has(s.show.id)))
            .map((s) => (
              <div key={s.show.id} className="settle border-t border-line">
                <p className="label px-3.5 pb-1.5 pt-2.5">On {s.show.name}</p>
                <Grid>
                  {s.guests.filter(keep).map((g, j) => (
                    <AccountCell
                      key={g.id}
                      a={g}
                      i={j}
                      now={now}
                      canSave={canSave}
                      on={!state.sources.has(g.id)}
                      locked={state.sources.has(s.show.id) ? s.show.name : null}
                      onToggle={(next) => toggle("source", g.id, !next)}
                    />
                  ))}
                </Grid>
              </div>
            ))}
        </Section>
      ) : null}

      {data.traders.some((g) => !filtering || g.accounts.some(keep)) ? (
        <Section title="Traders" count={count(data.traders.flatMap((t) => t.accounts))}>
          {data.traders.map((g) => group(g, "wallets"))}
        </Section>
      ) : null}

      {data.newsletters.some((g) => !filtering || g.accounts.some(keep)) ? (
        <Section title="Newsletters" count={count(data.newsletters.flatMap((n) => n.accounts))}>
          {data.newsletters.map((g) => group(g, "newsletters"))}
        </Section>
      ) : null}

      <RequestSource look="line" />
    </div>
  );
}
