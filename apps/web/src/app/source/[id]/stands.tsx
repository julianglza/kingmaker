"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { Faces } from "@/components/home/confluence";
import { rowFigure } from "@/components/home/feed-row";
import { AssetIcon } from "@/components/ui";
import { ago, pct } from "@/lib/format";
import type { ConfluencePerson, FeedItem } from "@/lib/types";
import { useNow } from "../../markets/views/kit";

export interface Stand {
  item: FeedItem;
  /** Others on the same side of the asset this week, latest first, and how many they are in all. */
  with: ConfluencePerson[];
  withCount: number;
  /** People on the other side. */
  against: number;
}

/**
 * Where this source stands now: one card per asset, from their open calls and the views they gave
 * this week, with who else is on that side. A card opens the asset.
 */
export function Stands({ stands }: { stands: Stand[] }) {
  const now = useNow();
  if (stands.length === 0) return null;
  return (
    <section className="mb-4">
      <h2 className="label mb-2 px-0.5">Where they stand now</h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {stands.map(({ item, with: others, withCount, against }, i) => {
          const long = item.direction === "long";
          const figure = rowFigure(item);
          const word = item.kind === "take" ? (long ? "Bullish" : "Bearish") : `${long ? "Long" : "Short"}${item.leverage && item.leverage > 1 ? ` ${item.leverage}x` : ""}`;
          return (
            <li key={item.id} className="stagger" style={{ "--i": i } as CSSProperties}>
              <Link href={`/asset/${item.assetId}`} className="tap panel flex h-full flex-col gap-3 p-3.5 hover:border-line-strong" style={{ "--face-wait": `${160 + i * 40}ms` } as CSSProperties}>
                <span className="flex items-center gap-2">
                  <AssetIcon src={item.assetImage} symbol={item.symbol ?? "?"} size={20} />
                  <span className="truncate text-[14px] font-semibold" title={item.symbol ?? undefined}>
                    {item.symbol}
                  </span>
                  <span className={`shrink-0 rounded-md px-1.5 py-px text-[11.5px] font-medium ${long ? "bg-up-soft text-up" : "bg-down-soft text-down"}`}>{word}</span>
                  <span className={`num ml-auto shrink-0 text-[14px] font-medium ${figure === null || Math.abs(figure) < 0.05 ? "text-muted" : figure > 0 ? "text-up" : "text-down"}`}>{figure === null ? "" : pct(figure)}</span>
                </span>
                <span className="flex min-h-5 items-center gap-2 text-[12px] text-muted">
                  {withCount > 0 ? (
                    <>
                      <Faces people={others} max={4} size={18} enter />
                      <span className="truncate">
                        <span className="num text-fg/85">{withCount}</span> with
                        {against > 0 ? (
                          <>
                            {" "}
                            · <span className="num text-fg/85">{against}</span> against
                          </>
                        ) : null}
                      </span>
                    </>
                  ) : (
                    <span className="truncate">{against > 0 ? `Alone · ${against} against` : "Alone"}</span>
                  )}
                  <span className="num ml-auto shrink-0 text-[11.5px] text-faint">{now ? ago(item.calledAt, now) : ""}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
