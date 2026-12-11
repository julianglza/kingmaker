"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Segmented } from "@/components/segmented";
import { viewAsMember } from "../view-actions";

type View = "admin" | "member";
const VIEWS: { value: View; label: string }[] = [
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
];

/**
 * The admin's switch between their own view and a member's, here as well as in the account menu,
 * because on a phone the sidebar that holds the menu is not shown.
 */
export function ViewSwitch({ previewing }: { previewing: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<View>(previewing ? "member" : "admin");
  const [busy, start] = useTransition();
  return (
    <section className="panel flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 leading-tight">
        <h2 className="text-[13px] font-medium">See the app as</h2>
        <p className="mt-0.5 text-[12px] text-faint">Member shows exactly what someone who signs up gets: no Manage tab, no limits or people in Settings, the daily question cap.</p>
      </div>
      <div aria-busy={busy || undefined} className={busy ? "opacity-60" : ""}>
        <Segmented
          size="sm"
          options={VIEWS}
          value={view}
          onChange={(next) => {
            setView(next);
            start(async () => {
              await viewAsMember(next === "member");
              router.refresh();
            });
          }}
        />
      </div>
    </section>
  );
}
