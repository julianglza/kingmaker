import type { AssetConfluence } from "./types";

/**
 * Talk and money pull opposite ways when most people who spoke lean one way and most tracked
 * dollars sit the other. Null when either is missing.
 */
export function disagrees(a: Pick<AssetConfluence, "said" | "money">): boolean | null {
  const talk = a.said.long + a.said.short;
  const money = a.money.long + a.money.short;
  // One or two voices are not a crowd to disagree with.
  if (talk < 3 || money === 0) return null;
  const t = a.said.long / talk;
  const m = a.money.long / money;
  return (t >= 0.6 && m <= 0.4) || (t <= 0.4 && m >= 0.6);
}
