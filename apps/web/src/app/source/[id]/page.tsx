import { notFound } from "next/navigation";
import { isAdmin, viewer } from "@/lib/viewer";
import { Suspense } from "react";
import { FeedList } from "@/components/feed-list";
import { Avatar, Pill, Skeleton, Stat, StatStrip } from "@/components/ui";
import { ago } from "@/lib/format";
import { feedItems } from "@/lib/modules";
import { sourceProfile } from "@/lib/sources";
import { KIND } from "../../sources/kinds";
import { MuteSwitch } from "../../sources/controls";
import { Track } from "./track";

export const metadata = { title: "Source" };

async function SourceView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const source = await sourceProfile(id);
  if (!source) notFound();
  // Hyperliquid positions are calls and come back in both lists; keep one of each.
  const fetched = (await Promise.all((["calls", "trades", "takes"] as const).map((filter) => feedItems(filter, 60, { source: id })))).flat();
  const items = [...new Map(fetched.map((i) => [i.id, i])).values()].sort((a, b) => b.calledAt.localeCompare(a.calledAt));
  const now = Date.now();
  // X accounts are never scored: activity only.
  const scored = source.kind !== "x_account";
  return (
    <div className="settle mx-auto max-w-[1100px]">
      <header className="mb-4 flex items-center gap-3">
        <Avatar src={source.avatar} name={source.name} size={48} />
        <div className="min-w-0 flex-1 leading-tight">
          <h1 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em]">
            <span className="truncate">{source.name}</span>
            <Pill>{KIND[source.kind] ?? source.kind}</Pill>
            {source.muted ? <Pill tone="warn">Muted</Pill> : null}
          </h1>
          {source.handle ? (
            <a href={`https://x.com/${source.handle}`} target="_blank" rel="noreferrer" className="tap text-[12px] text-muted hover:text-fg">
              @{source.handle}
            </a>
          ) : null}
        </div>
        {isAdmin(await viewer()) ? <MuteSwitch id={source.id} name={source.name} muted={source.muted} /> : null}
      </header>
      {scored ? (
        <Track source={source} />
      ) : (
        <StatStrip>
          <Stat label="Calls" value={source.calls} />
          <Stat label="Takes" value={source.signals - source.calls} />
          <Stat label="Open" value={source.open} />
          <Stat label="Last active" value={source.lastAt ? ago(source.lastAt, now) : "–"} />
        </StatStrip>
      )}
      <FeedList items={items} title="Calls" />
    </div>
  );
}

export default function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton rows={3} height={120} />}>
      <SourceView params={params} />
    </Suspense>
  );
}
