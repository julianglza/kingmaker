"use client";

import { useMemo, useState } from "react";
import { FeedRow } from "@/components/home/feed-row";
import { Tabs } from "@/components/segmented";
import { Empty } from "@/components/ui";
import type { FeedItem } from "@/lib/types";

type Filter = "all" | "calls" | "takes" | "open";

/**
 * Everything one source has said, filterable: all of it, the calls (a side on one asset, scored),
 * the takes (views, not scored), or the calls still running. The page is about this source, so the
 * rows leave their picture and name out and say only where each was said, or on a show, who spoke.
 */
export function SourceFeed({ items, subject }: { items: FeedItem[]; subject: { id: string; kind: string } }) {
  const [now] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>("all");
  const open = (i: FeedItem) => i.kind === "call" && (i.outcome === "open" || i.outcome === "waiting");
  const counts = useMemo(
    () => ({ all: items.length, calls: items.filter((i) => i.kind === "call").length, takes: items.filter((i) => i.kind === "take").length, open: items.filter(open).length }),
    [items],
  );
  const shown = useMemo(() => items.filter((i) => (filter === "calls" ? i.kind === "call" : filter === "takes" ? i.kind === "take" : filter === "open" ? open(i) : true)), [items, filter]);
  const tabs = (
    [
      ["all", "All"],
      ["calls", "Calls"],
      ["takes", "Takes"],
      ["open", "Open"],
    ] as const
  )
    .filter(([value]) => value === "all" || counts[value] > 0)
    .map(([value, label]) => ({ value, label, count: counts[value] }));
  const label = (i: FeedItem) => (subject.kind === "show" ? i.context : i.speaker ? `On ${i.from.name}` : null);
  return (
    <section className="panel @container overflow-hidden">
      <div className="flex items-center border-b border-line pl-4 pr-2.5">
        <Tabs options={tabs} value={filter} onChange={setFilter} />
      </div>
      {shown.length === 0 ? (
        <Empty title={items.length === 0 ? "Nothing yet" : "Nothing here"}>{items.length === 0 ? "Calls and takes appear here as they are read." : undefined}</Empty>
      ) : (
        <div key={filter} className="settle">
          {shown.map((item, i) => (
            <FeedRow key={item.id} item={item} now={now} index={i} own={{ label: label(item) }} />
          ))}
        </div>
      )}
    </section>
  );
}
