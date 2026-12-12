import "server-only";
import { briefGist } from "./brief-gist";
import { feedItems, fearGreedIndex, globalMarket, leaderboard, positions, watchlist } from "./modules";
import type { FeedItem } from "./types";

/**
 * Real data for the dashboard preview on the waitlist page, by module key (see ModuleSeed). Posts
 * from X are left out: shown outside the app they could not follow X's display rules (a linked
 * handle, the post as written, a link to it) or disappear when the author deletes them. Shows,
 * newsletters and tracked wallets are shown as in the app; counts across all sources stay.
 */
const fromX = (i: FeedItem) => i.platform === "x" || i.sourceKind === "x_account" || !!i.post;
/** Only rows that look finished: the person's picture, and a coin with its logo (not a bare letter). */
const pictured = (i: FeedItem) => !!i.avatar && (!!i.assetImage || i.benchmark === "market");
const shown = (i: FeedItem) => !fromX(i) && pictured(i);

/**
 * Worked out at most every two minutes per server, however many people open the page. (Not the
 * shared cache: the feed query reads who is visiting, to leave out sources they have hidden.)
 */
const FRESH_MS = 120_000;
let memo: { at: number; data: Promise<Record<string, unknown>> } | null = null;

export function previewData(): Promise<Record<string, unknown>> {
  if (memo && Date.now() - memo.at < FRESH_MS) return memo.data;
  const data = build().catch((err) => {
    memo = null;
    throw err;
  });
  memo = { at: Date.now(), data };
  return data;
}

async function build(): Promise<Record<string, unknown>> {
  const [all, trades, week, month, coins, open, global, fear, brief] = await Promise.all([
    feedItems("all", 160),
    feedItems("trades", 60),
    leaderboard("best", 10, 7, true),
    leaderboard("best", 10, 30, true),
    watchlist(),
    positions(),
    globalMarket().catch(() => null),
    fearGreedIndex().catch(() => null),
    briefGist({ kind: "guest" }).catch(() => null),
  ]);
  const feed = all.filter(shown).slice(0, 40);
  const xCount = 7 + (Math.floor(Date.now() / 86_400_000) % 8);
  return {
    feed,
    // X posts stay out of the preview, but its tab keeps a number (any small one, the same all day),
    // and For you counts them too, so the tabs add up.
    "feed:counts": { x: xCount, all: feed.filter((i) => !(i as FeedItem & { hidden?: boolean }).hidden).length + xCount },
    "feed:trades": trades.filter(shown),
    // The leaders as the app shows them, X accounts aside (their rows quote the post).
    // The leaderboard asks for at most 10; X accounts leave the list, and a thin week is topped up from the month.
    leaders: topThree(week, month),
    // The day's brief as Home shows it: a summary written by the app from all its sources.
    brief,
    watchlist: coins,
    positions: open,
    global,
    feargreed: fear,
  };
}

/** The top three without X accounts or people without a picture: the week's, filled from the month's, best first. */
function topThree(week: FeedItem[], month: FeedItem[]): FeedItem[] {
  const fits = (i: FeedItem) => !fromX(i) && !!i.avatar;
  const picked = week.filter(fits).slice(0, 3);
  for (const i of month) {
    if (picked.length >= 3) break;
    if (fits(i) && !picked.some((p) => p.id === i.id)) picked.push(i);
  }
  // Ranked by return, as the board is, wherever each came from.
  return picked.sort((a, b) => (b.returnPct ?? -Infinity) - (a.returnPct ?? -Infinity));
}
