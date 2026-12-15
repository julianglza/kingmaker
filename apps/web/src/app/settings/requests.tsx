"use client";

import { useOptimistic, useTransition } from "react";
import { Pill } from "@/components/ui";
import type { FeedbackRow } from "@/lib/feedback";
import { KIND_LABEL, SOURCE_LABEL } from "@/lib/feedback-kinds";
import { markFeedback } from "./actions";

const TONE = { source: "accent", feedback: "neutral", feature: "up", bug: "down" } as const;

const when = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** A handle or address as sent; a web address becomes a link. */
function Target({ value }: { value: string }) {
  const url = /^https?:\/\//i.test(value) ? value : null;
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className="truncate text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg">
      {value}
    </a>
  ) : (
    <span className="truncate text-fg">{value}</span>
  );
}

/** Source requests and feedback people sent from the app. The admin marks each one done. */
export function Requests({ rows }: { rows: FeedbackRow[] }) {
  const [list, apply] = useOptimistic(rows, (cur, change: { id: string; done: boolean }) =>
    cur.map((r) => (r.id === change.id ? { ...r, done_at: change.done ? new Date().toISOString() : null } : r)),
  );
  const [, start] = useTransition();
  const open = list.filter((r) => !r.done_at).length;

  return (
    <section className="panel settle overflow-hidden">
      <div className="flex h-10 items-center gap-2 border-b border-line px-3.5">
        <h3 className="text-[12.5px] font-medium">Requests and feedback</h3>
        <span className="num text-[11px] text-faint">{list.length}</span>
        {open > 0 ? <span className="ml-auto text-[11.5px] text-muted">{open} open</span> : null}
      </div>
      {list.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted">Nothing yet. Source requests from Sources and feedback from Profile land here.</p>
      ) : (
        <ul className="scroll-thin max-h-[520px]">
          {list.map((r) => {
            const who = [r.display_name, r.handle ? `@${r.handle}` : null, r.email].filter(Boolean).join(" · ") || "Visitor";
            const toggle = () =>
              start(async () => {
                apply({ id: r.id, done: !r.done_at });
                await markFeedback(r.id, !r.done_at);
              });
            return (
              <li key={r.id} className={`row flex items-start gap-3 border-b border-line px-3.5 py-3 last:border-b-0 transition-opacity duration-300 ${r.done_at ? "opacity-50" : ""}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2 text-[13px]">
                    <Pill tone={TONE[r.kind]}>{KIND_LABEL[r.kind]}</Pill>
                    {r.kind === "source" && r.target ? (
                      <>
                        <span className="shrink-0 text-muted">{r.source_type ? SOURCE_LABEL[r.source_type] : null}</span>
                        <Target value={r.target} />
                      </>
                    ) : null}
                  </span>
                  {r.body ? <span className="mt-1.5 block whitespace-pre-line break-words text-[13px] leading-[1.5]">{r.body}</span> : null}
                  <span className="mt-1.5 block truncate text-[11.5px] text-faint">
                    {who} · {when(r.created_at)}
                    {r.done_at ? ` · done ${when(r.done_at)}` : ""}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={toggle}
                  className={`tap h-7 shrink-0 rounded-lg px-3 text-[12px] ${r.done_at ? "text-muted hover:bg-raised hover:text-fg" : "border border-line text-fg hover:border-line-strong"}`}
                >
                  {r.done_at ? "Reopen" : "Done"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
