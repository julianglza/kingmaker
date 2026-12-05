import { Suspense } from "react";
import { PageHeader, Pill, Skeleton, Stat, StatStrip } from "@/components/ui";
import { ago } from "@/lib/format";
import { feedList, sourceBoard } from "@/lib/sources";
import { isAdmin, viewer } from "@/lib/viewer";
import { ActivityList, Leaderboard } from "./board";
import { AddFeed, FeedSwitch, RemoveFeed } from "./controls";

export const metadata = { title: "Sources" };

const FEED_KIND: Record<string, string> = { youtube: "Show", rss: "Newsletter", x_list: "X list", hyperdash: "Traders" };

async function Board() {
  const [all, v] = await Promise.all([sourceBoard(), viewer()]);
  // Muting changes the feed for everyone, so only the admin sees the switches.
  const canMute = isAdmin(v);
  const now = Date.now();
  // X accounts are never scored: they are listed by activity only and never ranked.
  const scoredKinds = all.filter((s) => s.kind !== "x_account");
  const ranked = scoredKinds.filter((s) => (s.resolved ?? 0) > 0);
  const waiting = scoredKinds.filter((s) => (s.resolved ?? 0) === 0).sort((a, b) => b.calls - a.calls || b.signals - a.signals);
  const x = all.filter((s) => s.kind === "x_account").sort((a, b) => b.signals - a.signals);
  const resolved = ranked.reduce((n, s) => n + (s.resolved ?? 0), 0);
  const hits = ranked.reduce((n, s) => n + (s.hits ?? 0), 0);
  return (
    <div className="settle">
      <StatStrip>
        <Stat label="Hit rate" value={resolved ? `${Math.round((hits / resolved) * 100)}%` : "–"} />
        <Stat label="Resolved" value={resolved} />
        <Stat label="Open" value={scoredKinds.reduce((n, s) => n + s.open, 0)} />
        <Stat label="Sources" value={all.length} />
      </StatStrip>
      <Leaderboard rows={ranked} canMute={canMute} />
      <ActivityList title="Unresolved" rows={waiting} now={now} canMute={canMute} />
      <ActivityList title="X accounts" note="Not scored" rows={x} now={now} canMute={canMute} />
    </div>
  );
}

async function Feeds() {
  // Which feeds are read, and what they cost, is the admin's to manage.
  if (!isAdmin(await viewer())) return null;
  const feeds = await feedList();
  const now = Date.now();
  return (
    <section className="panel settle overflow-hidden">
      <div className="flex h-11 items-center gap-2.5 border-b border-line px-3.5">
        <h2 className="text-[12.5px] font-medium">Feeds</h2>
        <span className="num text-[11px] text-faint">{feeds.length}</span>
      </div>
      <ul>
        {feeds.map((f, i) => (
          <li key={f.id} className="stagger row flex min-h-[48px] items-center gap-3 border-b border-line px-3.5 py-1.5" style={{ "--i": i } as React.CSSProperties}>
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${!f.enabled ? "bg-faint" : f.lastError ? "bg-down" : f.lastSuccessAt ? "bg-up" : "bg-faint"}`} />
            <span className={`min-w-0 flex-1 leading-tight transition-opacity duration-300 ${f.enabled ? "" : "opacity-45"}`}>
              <span className="flex items-center gap-2">
                <span className="truncate text-[12.5px] font-medium">{f.name}</span>
                <Pill>{FEED_KIND[f.kind] ?? f.kind}</Pill>
              </span>
              {f.lastError && f.enabled ? (
                <span className="mt-0.5 block truncate text-[11px] text-down" title={f.lastError}>
                  {f.lastError}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-right leading-tight">
              <span className="num block text-[11.5px] text-muted">
                {f.items.toLocaleString("en-US")} <span className="font-sans text-faint">items</span>
              </span>
              <span className="num mt-0.5 block text-[10.5px] text-faint">{f.lastSuccessAt ? ago(f.lastSuccessAt, now) : "Not read yet"}</span>
            </span>
            {f.removable ? <RemoveFeed id={f.id} name={f.name} /> : null}
            <FeedSwitch id={f.id} name={f.name} enabled={f.enabled} />
          </li>
        ))}
      </ul>
      <AddFeed />
    </section>
  );
}

export default function SourcesPage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Sources" />
      <Suspense fallback={<Skeleton rows={3} height={140} />}>
        <Board />
      </Suspense>
      <Suspense fallback={<Skeleton rows={1} height={200} />}>
        <Feeds />
      </Suspense>
    </div>
  );
}
