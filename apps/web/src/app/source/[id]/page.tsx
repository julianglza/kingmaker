import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isAdmin, viewer } from "@/lib/viewer";
import { Suspense } from "react";
import { XLogo } from "@/components/platform";
import { Avatar, PageSkeleton, Pill, Stat, StatStrip } from "@/components/ui";
import { ago } from "@/lib/format";
import { feedItems } from "@/lib/modules";
import { confluenceBoard } from "@/lib/confluence";
import { heardOn, showCast, sourceAbout, sourceProfile } from "@/lib/sources";
import type { FeedItem } from "@/lib/types";
import { hiddenSources } from "@/lib/visibility";
import { kindLabel } from "../../sources/kinds";
import { MuteSwitch } from "../../sources/controls";
import { CastEditor } from "./cast";
import { SourceLine } from "@/components/attribution";
import { SourceFeed } from "./feed";
import { Stands, type Stand } from "./stands";
import { Track } from "./track";

/** The tab is named after the person, show or trader. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const source = await sourceProfile((await params).id);
  return { title: source?.name ?? "Not found" };
}

const WEEK = 7 * 86_400_000;

/**
 * Where a source stands now, asset by asset: their latest side on each asset, kept when it is a
 * call still open or a view given this week, with who else is on that side.
 */
async function standsOf(sourceId: string, items: FeedItem[], now: number): Promise<Stand[]> {
  const latest = new Map<string, FeedItem>();
  for (const i of items) {
    if (!i.assetId || (i.direction !== "long" && i.direction !== "short")) continue;
    if (!latest.has(i.assetId)) latest.set(i.assetId, i);
  }
  const recent = (i: FeedItem) => now - new Date(i.calledAt).getTime() < WEEK;
  // A call still running is a stand however old it is; a call that has settled or closed is not
  // one any more. A view, or a call that could not be priced, counts for the week after it.
  const settled = (i: FeedItem) => i.outcome === "hit" || i.outcome === "miss";
  const running = (i: FeedItem) => i.kind === "call" && (i.outcome === "open" || i.outcome === "waiting");
  const current = [...latest.values()].filter((i) => running(i) || (!settled(i) && recent(i))).slice(0, 8);
  if (current.length === 0) return [];
  const board = await confluenceBoard(await hiddenSources(), { hours: 168, limit: current.length, faces: 6, assetIds: current.map((i) => i.assetId!) }).catch(() => []);
  const byAsset = new Map(board.map((a) => [a.assetId, a]));
  return current.map((item) => {
    const a = byAsset.get(item.assetId!);
    const long = item.direction === "long";
    const same = a ? (long ? a.faces.long : a.faces.short).filter((p) => p.id !== sourceId) : [];
    // They are one of the people counted on their side when their own view is from this week.
    const side = a ? (long ? a.longs : a.shorts) : 0;
    return { item, with: same, withCount: Math.max(same.length, side - (recent(item) ? 1 : 0)), against: a ? (long ? a.shorts : a.longs) : 0 };
  });
}

async function SourceView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const source = await sourceProfile(id);
  if (!source) notFound();
  // Hyperliquid positions are calls and come back in both lists; keep one of each.
  const fetched = (await Promise.all((["calls", "trades", "takes"] as const).map((filter) => feedItems(filter, 60, { source: id })))).flat();
  const items = [...new Map(fetched.map((i) => [i.id, i])).values()].sort((a, b) => b.calledAt.localeCompare(a.calledAt));
  const now = Date.now();
  const admin = isAdmin(await viewer());
  // Who is on a show, so its speakers are named right: the admin checks the drafted cast here.
  const cast = admin && source.kind === "show" ? await showCast(source.id) : null;
  const [about, shows, stands] = await Promise.all([
    sourceAbout(source.id),
    // Someone heard on shows: which ones, so "Host" or "Guest" says where.
    source.kind === "person" ? heardOn(source.id) : Promise.resolve([]),
    // A show is many voices, so it has no single stand; everyone else does.
    source.kind === "show" ? Promise.resolve([]) : standsOf(source.id, items, now),
  ]);
  // X accounts are never scored: activity only.
  const scored = source.kind !== "x_account";
  const profile = source.kind === "x_account" && about?.handle ? `https://x.com/${about.handle}` : null;
  const outLink = "tap inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-fg";
  // The switch that mutes a source. On a phone it sits beside the way back, so the name keeps its line.
  const mute = (where: string) =>
    admin ? (
      <label className={`shrink-0 items-center gap-2 text-[12px] text-muted ${where}`} title="Off mutes this source everywhere and stops reading it">
        {source.muted ? "Muted" : "In the feed"}
        <MuteSwitch id={source.id} name={source.name} muted={source.muted} />
      </label>
    ) : null;
  return (
    <div className="settle mx-auto max-w-[1100px]">
      <div className="mb-3 flex h-7 items-center justify-between">
        <Link href="/sources" className="tap -ml-1 inline-flex h-7 items-center gap-1 rounded-md px-1 text-[12.5px] text-muted hover:text-fg">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Sources
        </Link>
        {mute("flex sm:hidden")}
      </div>
      <header className="mb-4 flex items-start gap-3.5">
        {/* An X account's picture and name open its profile on X, as X asks wherever they are shown. */}
        {profile ? (
          <a href={profile} target="_blank" rel="noreferrer" className="tap shrink-0 rounded-full" aria-label={`${source.name} on X`}>
            <Avatar src={source.avatar} name={source.name} size={56} />
          </a>
        ) : (
          <Avatar src={source.avatar} name={source.name} size={56} />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-[22px] font-semibold leading-7 tracking-[-0.02em]">
            {profile ? (
              <a href={profile} target="_blank" rel="noreferrer" className="truncate hover:underline">
                {source.name}
              </a>
            ) : (
              <span className="truncate">{source.name}</span>
            )}
            <Pill>{kindLabel(source)}</Pill>
            {source.muted ? <Pill tone="warn">Muted</Pill> : null}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1">
            {shows.length > 0 ? (
              <span className="text-[12.5px] text-muted">
                On{" "}
                {shows.map((s, i) => (
                  <span key={s.id}>
                    {i > 0 ? ", " : null}
                    <Link href={`/source/${s.id}`} className="tap text-fg/85 hover:text-fg">
                      {s.name}
                    </Link>
                  </span>
                ))}
              </span>
            ) : null}
            {about?.handle ? (
              <a href={`https://x.com/${about.handle}`} target="_blank" rel="noreferrer" className={outLink}>
                <XLogo size={11} />@{about.handle}
              </a>
            ) : null}
            {about?.link ? (
              <a href={about.link.href} target="_blank" rel="noreferrer" className={outLink}>
                {about.link.label} ↗
              </a>
            ) : null}
            {source.lastAt ? <span className="num text-[12.5px] text-faint">Last active {ago(source.lastAt, now)}</span> : null}
          </p>
          {about?.bio ? <p className="mt-2 line-clamp-2 max-w-[640px] text-[13.5px] leading-[1.55] text-fg/80">{about.bio}</p> : null}
        </div>
        {mute("hidden pt-1 sm:flex")}
      </header>
      {scored ? (
        <Track source={source} />
      ) : (
        <StatStrip>
          <Stat label="Calls" value={source.calls} />
          <Stat label="Takes" value={source.signals - source.calls} />
          <Stat label="Open" value={source.open} />
        </StatStrip>
      )}
      <Stands stands={stands} />
      {cast ? <CastEditor id={source.id} data={cast} /> : null}
      <SourceFeed items={items} subject={{ id: source.id, kind: source.kind }} />
      <SourceLine className="mt-3" />
    </div>
  );
}

export default function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<div className="mx-auto max-w-[1100px]"><PageSkeleton header chart={0} rows={6} list="people" /></div>}>
      <SourceView params={params} />
    </Suspense>
  );
}
