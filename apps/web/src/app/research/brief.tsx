import Link from "next/link";
import { Markdown } from "@/components/markdown";
import { AssetIcon, Avatar, Empty, Pill, SinceCallChart } from "@/components/ui";
import { compactUsd, pct, tone } from "@/lib/format";
import { feedItems } from "@/lib/modules";
import { latestBriefs, type BriefData } from "@/lib/queries";
import type { FeedItem } from "@/lib/types";

const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

function Split({ left, right, leftLabel, rightLabel }: { left: number; right: number; leftLabel: string; rightLabel: string }) {
  return (
    <div>
      <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-raised">
        {left > 0 ? <span className="bg-up" style={{ flexGrow: left }} /> : null}
        {right > 0 ? <span className="bg-down" style={{ flexGrow: right }} /> : null}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px]">
        <span className="num text-up">{leftLabel}</span>
        <span className="num text-down">{rightLabel}</span>
      </div>
    </div>
  );
}

function Tile({ label, value, children }: { label: string; value: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-bg/40 px-3.5 py-3">
      <p className="label">{label}</p>
      <p className="num mt-1 text-[22px] leading-none">{value}</p>
      {children ? <div className="mt-2.5">{children}</div> : null}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2.5 mt-7 text-[13px] font-medium text-muted">{children}</h3>;
}

/** A small reference to someone in the feed: opens their call on the home screen. */
function Chip({ item }: { item: FeedItem }) {
  return (
    <Link href={`/?open=${item.id}`} className="tap inline-flex h-6 items-center gap-1.5 rounded-full border border-line pl-0.5 pr-2 text-[11.5px] hover:border-line-strong">
      <Avatar src={item.avatar} name={item.who} size={18} />
      <span className="max-w-[120px] truncate">{item.who}</span>
      {item.sourceKind === "trader" && item.sizeUsd ? <span className="num text-faint">{compactUsd(item.sizeUsd)}</span> : null}
    </Link>
  );
}

/** One call the brief singled out, with its live numbers. */
function CallCard({ item, why, index }: { item: FeedItem; why: string; index: number }) {
  const scored = item.kind !== "take" && item.entry !== null && (item.direction === "long" || item.direction === "short");
  const figure = scored ? item.returnPct : item.movePct;
  return (
    <Link href={`/?open=${item.id}`} className="row stagger flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0" style={{ "--i": index } as React.CSSProperties}>
      <span className="num w-4 shrink-0 text-[11px] text-faint">{index + 1}</span>
      <Avatar src={item.avatar} name={item.who} size={30} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {item.symbol ? (
            <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold">
              <AssetIcon src={item.assetImage} symbol={item.symbol} size={15} />
              {item.symbol}
            </span>
          ) : null}
          {item.direction === "long" ? <Pill tone="up">Long</Pill> : item.direction === "short" ? <Pill tone="down">Short</Pill> : null}
          <span className="truncate text-[12px] text-muted">{item.who}</span>
        </div>
        <p className="mt-1 text-[13px] leading-[1.5] text-fg/85">{why}</p>
      </div>
      {item.track.length > 1 && item.entry !== null ? (
        <span className="hidden shrink-0 sm:block">
          <SinceCallChart data={item.track} entry={item.entry} direction={scored ? (item.direction as "long" | "short") : "neutral"} width={84} height={30} />
        </span>
      ) : null}
      {figure !== null ? (
        <span className="w-[56px] shrink-0 text-right">
          <span className={`num block text-[13.5px] font-medium ${tone(figure)}`}>{pct(figure)}</span>
          <span className="block text-[10px] text-faint">{scored ? "since call" : "since"}</span>
        </span>
      ) : null}
    </Link>
  );
}

async function Report({ data, date }: { data: BriefData; date: string }) {
  const ids = [...data.calls.map((c) => c.id), ...data.disagreements.flatMap((d) => [...d.long_ids, ...d.short_ids]), ...data.positioning.ids, ...data.themes.flatMap((t) => t.ids)];
  const items = new Map((await feedItems("all", 80, { ids: [...new Set(ids)] })).map((i) => [i.id, i]));
  const pick = (list: string[]) => list.map((id) => items.get(id)).filter((i): i is FeedItem => i !== undefined);
  const s = data.stats;
  const lean = s.longs + s.shorts > 0 ? Math.round((s.longs / (s.longs + s.shorts)) * 100) : null;
  const maxAsset = Math.max(1, ...s.assets.map((a) => Math.max(a.longs, a.shorts)));
  const calls = data.calls.map((c) => ({ ...c, item: items.get(c.id) })).filter((c): c is { id: string; why: string; item: FeedItem } => c.item !== undefined);

  return (
    <article className="rise px-5 pb-8 pt-5 md:px-7">
      <p className="label">{dayLabel(date)}</p>
      <h1 className="mt-2 max-w-[30ch] text-[24px] font-semibold leading-[1.2] tracking-[-0.02em] md:text-[28px]">{data.headline}</h1>
      <p className="mt-3 max-w-[68ch] text-[14.5px] leading-[1.6] text-fg/85">{data.summary}</p>

      <div className="mt-5 grid grid-cols-2 gap-2.5 xl:grid-cols-4">
        <Tile label="New calls" value={s.calls}>
          <p className="text-[11px] text-muted">
            <span className="num">{s.takes}</span> takes · <span className="num">{s.sources}</span> sources
          </p>
        </Tile>
        <Tile label="Calls lean" value={lean === null ? "–" : <span className={lean >= 50 ? "text-up" : "text-down"}>{lean >= 50 ? lean : 100 - lean}% {lean >= 50 ? "long" : "short"}</span>}>
          <Split left={s.longs} right={s.shorts} leftLabel={`${s.longs} long`} rightLabel={`${s.shorts} short`} />
        </Tile>
        <Tile label="Tracked money" value={<span className={s.traderLongUsd >= s.traderShortUsd ? "text-up" : "text-down"}>{s.traderLongUsd >= s.traderShortUsd ? "Net long" : "Net short"}</span>}>
          <Split left={s.traderLongUsd} right={s.traderShortUsd} leftLabel={compactUsd(s.traderLongUsd)} rightLabel={compactUsd(s.traderShortUsd)} />
        </Tile>
        <Tile label="Resolved" value={s.resolved === 0 ? "–" : `${s.hits}/${s.resolved}`}>
          <p className="text-[11px] text-muted">{s.resolved === 0 ? "none in the period" : <>hits · avg <span className={`num ${tone(s.avgReturn)}`}>{pct(s.avgReturn)}</span></>}</p>
        </Tile>
      </div>

      {calls.length > 0 ? (
        <>
          <SectionTitle>Calls worth knowing</SectionTitle>
          <div className="overflow-hidden rounded-xl border border-line bg-bg/40">
            {calls.map((c, i) => (
              <CallCard key={c.id} item={c.item} why={c.why} index={i} />
            ))}
          </div>
        </>
      ) : null}

      {data.disagreements.length > 0 ? (
        <>
          <SectionTitle>Where they disagree</SectionTitle>
          <div className="grid gap-2.5 md:grid-cols-2">
            {data.disagreements.map((d) => {
              const longs = pick(d.long_ids);
              const shorts = pick(d.short_ids);
              return (
                <div key={d.asset} className="rounded-xl border border-line bg-bg/40 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-semibold">{d.asset}</span>
                    <span className="num text-[11px]">
                      <span className="text-up">{longs.length}</span>
                      <span className="text-faint"> vs </span>
                      <span className="text-down">{shorts.length}</span>
                    </span>
                  </div>
                  <div className="mt-2 flex h-1 gap-px overflow-hidden rounded-full">
                    <span className="bg-up" style={{ flexGrow: longs.length || 0.001 }} />
                    <span className="bg-down" style={{ flexGrow: shorts.length || 0.001 }} />
                  </div>
                  {/* Each side on its own line, so names never collide in a narrow card. */}
                  {longs.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <span className="w-9 text-[10.5px] font-medium text-up">Long</span>
                      {longs.map((i) => <Chip key={i.id} item={i} />)}
                    </div>
                  ) : null}
                  {shorts.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span className="w-9 text-[10.5px] font-medium text-down">Short</span>
                      {shorts.map((i) => <Chip key={i.id} item={i} />)}
                    </div>
                  ) : null}
                  <p className="mt-2.5 text-[12.5px] leading-[1.5] text-muted">{d.note}</p>
                </div>
              );
            })}
          </div>
        </>
      ) : null}

      <div className="grid gap-x-7 lg:grid-cols-2">
        <div>
          <SectionTitle>Where traders are positioned</SectionTitle>
          <p className="max-w-[60ch] text-[13.5px] leading-[1.55] text-fg/85">{data.positioning.note}</p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">{pick(data.positioning.ids).map((i) => <Chip key={i.id} item={i} />)}</div>
        </div>
        {s.assets.length > 0 ? (
          <div>
            <SectionTitle>Most active</SectionTitle>
            <ul className="flex flex-col gap-1.5">
              {s.assets.slice(0, 6).map((a) => (
                <li key={a.symbol} className="flex h-5 items-center gap-2">
                  <span className="flex flex-1 items-center justify-end gap-1.5">
                    <span className="num text-[10.5px] text-up">{a.longs || ""}</span>
                    <span className="h-1.5 rounded-l-full bg-up" style={{ width: `${(a.longs / maxAsset) * 100}%` }} />
                  </span>
                  <span className="w-[58px] shrink-0 truncate text-center text-[12px] font-medium">{a.symbol}</span>
                  <span className="flex flex-1 items-center gap-1.5">
                    <span className="h-1.5 rounded-r-full bg-down" style={{ width: `${(a.shorts / maxAsset) * 100}%` }} />
                    <span className="num text-[10.5px] text-down">{a.shorts || ""}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {data.themes.length > 0 ? (
        <>
          <SectionTitle>Themes</SectionTitle>
          <div className="grid gap-2.5 md:grid-cols-2">
            {data.themes.map((t) => (
              <div key={t.title} className="rounded-xl border border-line bg-bg/40 p-3.5">
                <p className="text-[13.5px] font-medium">{t.title}</p>
                <p className="mt-1.5 text-[12.5px] leading-[1.55] text-muted">{t.text}</p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">{pick(t.ids).map((i) => <Chip key={i.id} item={i} />)}</div>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {data.scorecard ? (
        <>
          <SectionTitle>Scorecard</SectionTitle>
          <p className="max-w-[68ch] text-[13.5px] leading-[1.55] text-fg/85">{data.scorecard}</p>
        </>
      ) : null}

      {data.watch.length > 0 ? (
        <>
          <SectionTitle>Watch</SectionTitle>
          <ul className="flex flex-wrap gap-1.5">
            {data.watch.map((w) => (
              <li key={w} className="rounded-full border border-line px-2.5 py-1 text-[12px] text-fg/85">{w}</li>
            ))}
          </ul>
        </>
      ) : null}

      <p className="mt-8 border-t border-line pt-3 text-[11px] leading-relaxed text-faint">Written by an AI model from what your sources said and did; the numbers are computed from your feed and prices are live. Not financial advice.</p>
    </article>
  );
}

/** Today's brief as a report, with earlier ones underneath to open in place. */
export async function Briefs() {
  const briefs = await latestBriefs(14);
  if (briefs.length === 0) {
    return (
      <section className="panel h-full">
        <Empty title="No brief yet">The worker writes one each day from the last 24 hours of your feed.</Empty>
      </section>
    );
  }
  const [today, ...earlier] = briefs;
  return (
    <section className="panel scroll-thin h-full">
      {today!.data ? (
        <Report data={today!.data} date={today!.brief_date} />
      ) : (
        <article className="rise max-w-[70ch] px-5 py-5">
          <p className="label mb-3">{dayLabel(today!.brief_date)}</p>
          <Markdown text={today!.content} />
        </article>
      )}
      {earlier.map((b) => (
        <details key={b.brief_date} className="group border-t border-line">
          <summary className="tap flex h-10 cursor-pointer list-none items-center justify-between px-5 text-[12.5px] text-muted hover:bg-hover/60 group-open:text-fg">
            <span>{dayLabel(b.brief_date)}</span>
            <span className="max-w-[60%] truncate text-faint">{b.data?.headline ?? ""}</span>
          </summary>
          <div className="max-w-[70ch] px-5 pb-5">
            <Markdown text={b.content} />
          </div>
        </details>
      ))}
    </section>
  );
}
