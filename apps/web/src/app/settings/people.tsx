"use client";

import { useOptimistic, useTransition } from "react";
import { Avatar } from "@/components/account/avatar";
import { Empty, Pill } from "@/components/ui";
import type { Member } from "@/lib/account";
import { setMemberAccess } from "./actions";

/** Everyone with an account. The admin lets people in from the waitlist, or sends them back. */
export function People({ rows }: { rows: Member[] }) {
  const [list, apply] = useOptimistic(rows, (cur, change: { id: string; access: Member["access"] }) => cur.map((m) => (m.user_id === change.id ? { ...m, access: change.access } : m)));
  const [, start] = useTransition();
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
              await setMemberAccess(m.user_id, access);
            });
          return (
            <li key={m.user_id} className="stagger row flex min-h-[52px] items-center gap-3 border-b border-line px-3.5 py-2 last:border-b-0" style={{ "--i": i } as React.CSSProperties}>
              <Avatar seed={m.user_id} name={m.display_name} size={28} />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-medium">{m.display_name ?? "Unnamed"}</span>
                  {m.role === "admin" ? <Pill tone="accent">Admin</Pill> : null}
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-muted">{[m.handle ? `@${m.handle}` : null, m.email].filter(Boolean).join(" · ") || "Wallet"}</span>
              </span>
              {m.role === "admin" ? null : m.access === "waitlist" ? (
                <button onClick={() => toggle("active")} className="tap h-7 rounded-lg bg-fg px-3 text-[12px] font-medium text-bg hover:opacity-90">
                  Let in
                </button>
              ) : (
                <button onClick={() => toggle("waitlist")} className="tap h-7 rounded-lg px-3 text-[12px] text-muted hover:bg-raised hover:text-fg">
                  Move to waitlist
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
