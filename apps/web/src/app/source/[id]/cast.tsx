"use client";

import { useState, useTransition } from "react";
import { Segmented } from "@/components/segmented";
import { Pill } from "@/components/ui";
import type { CastMember, CastRole, ShowCast } from "@/lib/sources";
import { redraftShowCast, saveShowCast } from "../../sources/actions";

const ROLES: { value: CastRole; label: string }[] = [
  { value: "show", label: "Solo host" },
  { value: "host", label: "Host" },
  { value: "guest", label: "Guest" },
];

const ROLE_HINT: Record<CastRole, string> = {
  show: "The show is this one person: their calls are the show's own",
  host: "Co-host, scored on their own record",
  guest: "Recurring guest, scored on their own record",
};

interface Row {
  key: number;
  name: string;
  role: CastRole;
  aliases: string;
  handle: string;
}

let next = 0;
const toRow = (m: CastMember): Row => ({ key: next++, name: m.name, role: m.role, aliases: m.aliases.join(", "), handle: m.handle ?? "" });
const toMember = (r: Row): CastMember => ({
  name: r.name.trim(),
  role: r.role,
  aliases: r.aliases.split(",").map((a) => a.trim()).filter(Boolean),
  handle: r.handle.trim().replace(/^@/, "") || null,
});

const field = "tap h-8 rounded-lg border border-line bg-bg px-2.5 text-[12.5px] outline-none placeholder:text-faint focus:border-line-strong";

/**
 * The people on a show, as the reader of its episodes uses them to name who said what: spelled the
 * way the show spells them, with the ways captions mishear them. Drafted by the worker from the
 * show's own episodes; checked and corrected here.
 */
export function CastEditor({ id, data }: { id: string; data: ShowCast }) {
  const [rows, setRows] = useState<Row[]>(() => data.cast.map(toRow));
  const [dirty, setDirty] = useState(false);
  // A draft confirmed as it stands, in this visit.
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  const change = (key: number, patch: Partial<Row>) => {
    setRows((all) => {
      // One person can be the show; choosing another moves the role.
      const moved = patch.role === "show" ? all.map((r) => (r.role === "show" && r.key !== key ? { ...r, role: "host" as const } : r)) : all;
      return moved.map((r) => (r.key === key ? { ...r, ...patch } : r));
    });
    setDirty(true);
    setNote(null);
  };

  const save = () =>
    start(async () => {
      const cast = rows.map(toMember).filter((m) => m.name);
      const ok = await saveShowCast(id, cast);
      setNote(ok ? { ok: true, text: "Saved. New episodes are read with this cast." } : { ok: false, text: "Could not save the cast." });
      if (ok) {
        setDirty(false);
        setSaved(true);
      }
    });

  const redraft = () =>
    start(async () => {
      const ok = await redraftShowCast(id);
      setNote(ok ? { ok: true, text: "A new draft will be made on the next refresh." } : { ok: false, text: "Could not ask for a new draft." });
    });

  const status = data.redraft ? (
    <Pill tone="accent">Drafting</Pill>
  ) : data.status === "confirmed" ? (
    <Pill tone="up">Checked</Pill>
  ) : data.status === "draft" ? (
    <Pill tone="warn">Draft, check the spellings</Pill>
  ) : (
    <Pill>Not drafted yet</Pill>
  );

  return (
    <section className="panel settle mb-4 overflow-hidden">
      <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
        <h2 className="text-[12.5px] font-medium">Cast</h2>
        {status}
        <span className="label ml-auto hidden truncate sm:block">Who is on the show, spelled as the show spells them</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-3.5 py-3 text-[12.5px] text-muted">
          {data.status === null && !data.redraft ? "The cast is drafted from the show's episodes on the next refresh." : "No one listed. Speakers are named from each episode's title and description."}
        </p>
      ) : (
        <ul>
          {rows.map((r) => {
            // Where the draft found a name helps while checking it; once checked it is noise.
            const evidence = data.status === "draft" && !saved ? data.evidence[r.name] : undefined;
            return (
              <li key={r.key} className="border-b border-line px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input value={r.name} onChange={(e) => change(r.key, { name: e.target.value })} aria-label="Name" placeholder="Name" maxLength={60} className={`${field} w-[170px] font-medium`} />
                  <Segmented size="sm" options={ROLES} value={r.role} onChange={(role) => change(r.key, { role })} />
                  <input value={r.handle} onChange={(e) => change(r.key, { handle: e.target.value })} aria-label="X handle" placeholder="@handle" maxLength={16} spellCheck={false} autoCapitalize="none" className={`${field} w-[130px]`} />
                  <input
                    value={r.aliases}
                    onChange={(e) => change(r.key, { aliases: e.target.value })}
                    aria-label="Other spellings"
                    placeholder="Other spellings, like Kicks"
                    className={`${field} min-w-[160px] flex-1`}
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${r.name || "this person"}`}
                    onClick={() => {
                      setRows((all) => all.filter((x) => x.key !== r.key));
                      setDirty(true);
                    }}
                    className="tap text-[11.5px] text-faint hover:text-down"
                  >
                    Remove
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-faint">
                  {ROLE_HINT[r.role]}
                  {evidence ? ` · ${evidence}` : ""}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => {
            setRows((all) => [...all, { key: next++, name: "", role: all.length === 0 ? "show" : "host", aliases: "", handle: "" }]);
            setDirty(true);
          }}
          className="tap h-8 rounded-lg border border-line px-3 text-[12.5px] text-muted hover:text-fg"
        >
          Add person
        </button>
        <button type="button" disabled={busy} onClick={redraft} className="tap h-8 rounded-lg px-3 text-[12.5px] text-muted hover:text-fg disabled:opacity-50">
          Draft again
        </button>
        {note ? (
          <p role="status" className={`text-[12px] ${note.ok ? "text-up" : "text-down"}`}>
            {note.text}
          </p>
        ) : null}
        <button
          type="button"
          disabled={busy || !(dirty || (data.status === "draft" && !saved))}
          onClick={save}
          className="tap ml-auto h-8 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-bg hover:opacity-90 disabled:opacity-40"
        >
          {busy ? "Saving" : data.status === "draft" && !dirty && !saved ? "Looks right" : "Save cast"}
        </button>
      </div>
    </section>
  );
}
