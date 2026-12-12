"use client";

import Link from "next/link";
import { useState, type CSSProperties } from "react";
import { Chevron, Faces, SidesList } from "@/components/home/confluence";
import { AssetIcon } from "@/components/ui";
import type { AssetConfluence } from "@/lib/types";
import { useNow } from "../markets/views/kit";

export interface Discussed {
  id: string;
  coin: string | null;
  symbol: string;
  image: string | null;
  mentions: number;
  people: number;
  longs: number;
  shorts: number;
  held?: boolean;
  /** Who stood where on it that day: people, each once. */
  confluence?: AssetConfluence;
}

function Row({ c, rank, max, i }: { c: Discussed; rank: number; max: number; i: number }) {
  const [open, setOpen] = useState(false);
  // The people are drawn the first time the row opens, so times read from the reader's clock.
  const [built, setBuilt] = useState(false);
  const now = useNow();
  const neutral = Math.max(0, c.mentions - c.longs - c.shorts);
  const conf = c.confluence;
  const people = conf ? conf.longs + conf.shorts : 0;
  // Longs first, then shorts: the stack shows the split as well as the faces.
  const faces = conf ? [...conf.faces.long.slice(0, conf.longs >= conf.shorts ? 3 : 1), ...conf.faces.short].slice(0, 4) : [];
  return (
    <li className="stagger" style={{ "--i": i } as CSSProperties}>
      <div className="-mx-2 flex items-center">
        <Link
          href={`/asset/${c.id}`}
          title={`${c.mentions} mention${c.mentions === 1 ? "" : "s"} by ${c.people} ${c.people === 1 ? "person" : "people"}: ${c.longs} long, ${c.shorts} short`}
          className="row grid min-w-0 flex-1 grid-cols-[14px_20px_52px_minmax(0,1fr)_24px] items-center gap-2.5 rounded-lg px-2 py-[7px]"
        >
          <span className="num text-[11px] text-faint">{rank}</span>
          <AssetIcon src={c.image} symbol={c.symbol} size={18} />
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[12.5px] font-medium">{c.symbol}</span>
            {c.held ? <span title="You hold this in a saved wallet" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" /> : null}
          </span>
          <span className="flex h-1.5 min-w-0 items-center">
            <span className="grow-x flex h-full origin-left gap-px overflow-hidden rounded-full" style={{ width: `${Math.max(6, (c.mentions / max) * 100)}%` }}>
              {c.longs > 0 ? <span className="bg-up" style={{ flexGrow: c.longs }} /> : null}
              {c.shorts > 0 ? <span className="bg-down" style={{ flexGrow: c.shorts }} /> : null}
              {neutral > 0 ? <span className="bg-faint/50" style={{ flexGrow: neutral }} /> : null}
            </span>
          </span>
          <span className="num text-right text-[12px] text-fg/85">{c.mentions}</span>
        </Link>
        {/* Confluence: the people behind the bar. The faces arrive once the bar has grown. */}
        {conf && people > 0 ? (
          <button
            type="button"
            onClick={() => {
              setBuilt(true);
              setOpen((o) => !o);
            }}
            aria-expanded={open}
            aria-controls={`discussed-${c.id}`}
            title={`${people} ${people === 1 ? "person" : "people"} took a side: ${conf.longs} long, ${conf.shorts} short`}
            className={`tap ml-1 flex h-7 w-[104px] shrink-0 items-center justify-end gap-1.5 rounded-full pl-2 pr-2 hover:bg-raised ${open ? "bg-raised" : ""}`}
            style={{ "--face-wait": `${560 + i * 26}ms` } as CSSProperties}
          >
            <Faces people={faces} max={4} size={18} sides enter spread={open} />
            <span className="num w-4 text-right text-[12px] text-fg/85">{people}</span>
            <Chevron open={open} />
          </button>
        ) : (
          <span className="ml-1 w-[104px] shrink-0" />
        )}
      </div>
      {conf && people > 0 ? (
        <div id={`discussed-${c.id}`} className="expand" data-open={open} aria-hidden={!open}>
          <div>
            {/* Its own container, so the two sides sit side by side only when this box has the room. */}
            <div className="@container mb-2 ml-[26px] mt-1 rounded-xl border border-line bg-surface/60 p-1.5">
              {built ? (
                <SidesList
                  sides={conf.faces}
                  now={now}
                  open={open}
                  more={{ long: conf.longs - conf.faces.long.length, short: conf.shorts - conf.faces.short.length }}
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The coins sources talked about most that day, as a ranked list: one bar per coin whose length is
 * how often it came up, split by which way people leaned (long, short, no side). Beside each bar,
 * its confluence: the faces of the people who took a side, how many they are, and on opening it,
 * who is long and who is short. Two columns read top to bottom when there is room; each column is
 * its own list, so opening a row moves only the rows under it.
 */
export function DiscussedStrip({ coins }: { coins: Discussed[] }) {
  const max = Math.max(1, ...coins.map((c) => c.mentions));
  const half = Math.ceil(coins.length / 2);
  const columns = [coins.slice(0, half), coins.slice(half)].filter((col) => col.length > 0);
  return (
    <section className="mt-9" style={{ "--section": 2 } as CSSProperties}>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-[13px] font-medium text-muted">Most discussed</h2>
        <p className="label">mentions · people who took a side</p>
      </div>
      <div className="grid gap-x-10 @[760px]:grid-cols-2">
        {columns.map((col, k) => (
          <ol key={k}>
            {col.map((c, i) => (
              <Row key={c.id} c={c} rank={k * half + i + 1} max={max} i={k * half + i} />
            ))}
          </ol>
        ))}
      </div>
    </section>
  );
}
