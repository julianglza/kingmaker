"use client";

import { useState } from "react";
import type { FeedItem } from "@/lib/types";
import { FeedRow } from "./home/feed-row";
import { Empty } from "./ui";

/** A panel of feed rows for pages that already have their items. `bare` gives just the rows, for a panel of the page's own. */
export function FeedList({ items, title = "", bare = false }: { items: FeedItem[]; title?: string; bare?: boolean }) {
  const [now] = useState(() => Date.now());
  if (bare) return <div className="@container">{items.length === 0 ? <Empty title="Nothing yet" /> : items.map((item, i) => <FeedRow key={item.id} item={item} now={now} index={i} />)}</div>;
  return (
    <section className="panel @container overflow-hidden">
      <div className="flex h-10 items-center border-b border-line px-3.5">
        <h2 className="text-[12.5px] font-medium">{title}</h2>
        <span className="num ml-auto text-[11px] text-faint">{items.length}</span>
      </div>
      {items.length === 0 ? <Empty title="Nothing yet" /> : items.map((item, i) => <FeedRow key={item.id} item={item} now={now} index={i} />)}
    </section>
  );
}
