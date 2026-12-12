"use client";

import { pct, tone } from "@/lib/format";
import type { SourceRow } from "@/lib/sources";
import { HitRing, Run } from "../../sources/board";
import { useGrown } from "../../sources/controls";

function Cell({ label, value, color }: { label: string; value: React.ReactNode; color?: string }) {
  return (
    <div className="min-w-0 bg-surface px-3.5 py-2.5">
      <p className="label truncate">{label}</p>
      <p className={`num mt-0.5 truncate text-[14px] ${color ?? ""}`}>{value}</p>
    </div>
  );
}

/** A scored source's record: hit rate, the run of resolved calls, and the figures behind them. */
export function Track({ source }: { source: SourceRow }) {
  const on = useGrown();
  const resolved = source.resolved ?? 0;
  // Nothing settled yet: there is no record to draw, so say what there is and when a record starts,
  // instead of a ring at 0% over a row of dashes.
  if (resolved === 0) {
    const takes = source.signals - source.calls;
    return (
      <section className="panel mb-4 overflow-hidden">
        <div className="grid grid-cols-3 gap-px bg-line">
          <Cell label="Calls" value={source.calls} />
          <Cell label="Takes" value={takes} />
          <Cell label="Open" value={source.open} />
        </div>
        <p className="border-t border-line px-3.5 py-2.5 text-[12.5px] text-muted">
          {source.calls > 0 ? "No call has settled yet." : "No calls yet, only views."}
        </p>
      </section>
    );
  }
  return (
    <section className="panel mb-4 overflow-hidden @container">
      <div className="flex flex-col @[640px]:flex-row">
        <div className="flex min-w-0 flex-1 items-center gap-5 px-4 py-4">
          <HitRing hits={source.hits ?? 0} resolved={resolved} size={84} on={on} />
          <div className="min-w-0">
            <p className="label mb-2">
              Last <span className="num">{Math.min(24, source.record.length)}</span> resolved
            </p>
            {source.record.length > 0 ? <Run marks={source.record} slots={Math.max(10, source.record.length)} on={on} large /> : <p className="text-[12px] text-faint">None yet</p>}
          </div>
        </div>
        <div className="grid shrink-0 grid-cols-3 gap-px border-t border-line bg-line @[640px]:w-[46%] @[640px]:border-l @[640px]:border-t-0">
          <Cell label="Resolved" value={resolved} />
          <Cell label="Hits" value={source.hits ?? 0} />
          <Cell label="Open" value={source.open} />
          <Cell label="Avg return" value={pct(source.avgReturn)} color={tone(source.avgReturn)} />
          <Cell label="Best" value={pct(source.best)} color={tone(source.best)} />
          <Cell label="Worst" value={pct(source.worst)} color={tone(source.worst)} />
        </div>
      </div>
    </section>
  );
}
