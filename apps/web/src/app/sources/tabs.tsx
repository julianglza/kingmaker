"use client";

import { useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Tabs } from "@/components/segmented";

type Tab = "mine" | "manage";

/**
 * The Sources page: each person's sources, and for the admin a Manage view beside them. Both are
 * rendered on the server and switched here without a round trip; Manage is kept in the address
 * (?tab=manage) so a link or a reload lands on it. Someone who is not the admin sees no tabs.
 */
export function SourceTabs({ mine, manage }: { mine: ReactNode; manage: ReactNode | null }) {
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get("tab") === "manage" && manage ? "manage" : "mine");
  if (!manage) return <>{mine}</>;
  const options: { value: Tab; label: string }[] = [
    { value: "mine", label: "Sources" },
    { value: "manage", label: "Manage" },
  ];
  function choose(next: Tab) {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "mine") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url);
  }
  return (
    <>
      <div className="mb-4 border-b border-line">
        <Tabs options={options} value={tab} onChange={choose} />
      </div>
      {/* Kept mounted, so switching back keeps a search, a filter or an open list as it was. */}
      <div hidden={tab !== "mine"}>{mine}</div>
      <div hidden={tab !== "manage"}>{manage}</div>
    </>
  );
}
