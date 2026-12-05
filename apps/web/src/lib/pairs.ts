import type { FeedItem } from "./types";

export interface Pair {
  long: FeedItem;
  short: FeedItem;
  /** Return of the long leg measured against the short leg, in percent: the result of the pair as one trade. */
  returnPct: number | null;
  /** The long leg's price relative to the short leg's since the call, starting at 1. */
  track: number[];
}

const same = (a: string | null, b: string | null) => !!a && !!b && a.replace(/^\$/, "").toUpperCase() === b.replace(/^\$/, "").toUpperCase();

/**
 * The two legs of an explicit pair trade among signals from one post, if there is one: a long and
 * a short that each name the other. Two calls that merely share a post are not a pair.
 */
export function findPair(items: FeedItem[]): Pair | null {
  for (const long of items) {
    if (long.kind !== "call" || long.direction !== "long" || !long.pairWith) continue;
    const short = items.find((s) => s.id !== long.id && s.kind === "call" && s.direction === "short" && same(long.pairWith, s.ticker) && same(s.pairWith, long.ticker));
    if (!short) continue;
    // Each leg's return is in its own direction, so the short leg's price move is the negative of its return.
    const returnPct = long.returnPct !== null && short.returnPct !== null && short.returnPct < 100 ? ((1 + long.returnPct / 100) / (1 - short.returnPct / 100) - 1) * 100 : null;
    const n = Math.min(long.track.length, short.track.length);
    const at = (track: number[], i: number) => track[Math.round((i * (track.length - 1)) / Math.max(1, n - 1))]!;
    const track = n > 1 && long.entry && short.entry ? Array.from({ length: n }, (_, i) => at(long.track, i) / long.entry! / (at(short.track, i) / short.entry!)) : [];
    return { long, short, returnPct, track };
  }
  return null;
}
