import Link from "next/link";
import { Empty, Pill } from "@/components/ui";
import { ago } from "@/lib/format";
import { alertEvents, alerts, sourceStats, trackedAssets } from "@/lib/queries";
import { ownerOf, viewer } from "@/lib/viewer";
import { AlertForm, AlertRow } from "./alert-form";

const KIND: Record<string, string> = {
  price_cross: "Price crosses",
  pct_move: "Price moves",
  new_call: "New call",
  source_post: "Source posts",
  call_resolved: "Call resolves",
};

function describe(a: { kind: string; rule: Record<string, unknown>; symbol: string | null; source_name: string | null }): string {
  if (a.kind === "price_cross") return `${a.symbol} ${a.rule.direction === "below" ? "falls below" : "rises above"} $${Number(a.rule.price).toLocaleString("en-US")}`;
  if (a.kind === "pct_move") return `${a.symbol} moves ${a.rule.percent}%`;
  if (a.kind === "new_call") return `New call${a.symbol ? ` on ${a.symbol}` : ""}${a.source_name ? ` by ${a.source_name}` : a.symbol ? "" : " from anyone"}`;
  if (a.kind === "source_post") return `${a.source_name} posts`;
  return `A call${a.symbol ? ` on ${a.symbol}` : ""}${a.source_name ? ` by ${a.source_name}` : ""} resolves`;
}

export async function Rules() {
  const owner = ownerOf(await viewer());
  const [rows, assets, sources] = await Promise.all([alerts(owner), trackedAssets(365, 100), sourceStats()]);
  return (
    <section className="panel settle overflow-hidden">
      <AlertForm assets={assets.map((a) => ({ id: a.id, symbol: a.symbol }))} sources={sources.map((s) => ({ id: s.id, name: s.name }))} />
      {rows.length === 0 ? (
        <Empty title="No alerts" />
      ) : (
        <ul>
          {rows.map((a, i) => (
            <AlertRow key={a.id} id={a.id} text={describe(a)} enabled={a.enabled} index={i} />
          ))}
        </ul>
      )}
    </section>
  );
}

export async function Events() {
  const events = await alertEvents(ownerOf(await viewer()), 12);
  const now = Date.now();
  return (
    <section className="panel settle overflow-hidden">
      <div className="flex h-10 items-center border-b border-line px-3.5">
        <h3 className="text-[12.5px] font-medium">Fired</h3>
        <span className="num ml-auto text-[11px] text-faint">{events.length}</span>
      </div>
      {events.length === 0 ? (
        <Empty title="Nothing yet" />
      ) : (
        <ul className="scroll-thin max-h-[360px]">
          {events.map((e, i) => {
            const body = (
              <div className="stagger row border-b border-line px-3.5 py-2.5" style={{ "--i": i } as React.CSSProperties}>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <Pill tone="accent">{KIND[e.kind] ?? e.kind}</Pill>
                  <span className="num text-[11px] text-faint">{ago(e.triggered_at, now)}</span>
                </div>
                <p className="text-[12.5px] font-medium">{e.payload.title}</p>
                {e.payload.detail ? <p className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted">{e.payload.detail}</p> : null}
              </div>
            );
            return <li key={e.id}>{e.payload.signalId ? <Link href={`/?open=${e.payload.signalId}`}>{body}</Link> : body}</li>;
          })}
        </ul>
      )}
    </section>
  );
}
