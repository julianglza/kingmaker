/** Shapes the Markets screener sends to the page. No server code here. */

export interface CoinRow {
  /** Our asset id, when the coin has one; otherwise it is opened through its CoinGecko id. */
  assetId: string | null;
  cgId: string | null;
  symbol: string;
  name: string;
  image: string | null;
  rank: number | null;
  price: number | null;
  change1h: number | null;
  change24h: number | null;
  change7d: number | null;
  change30d: number | null;
  change1y: number | null;
  marketCap: number | null;
  fdv: number | null;
  volume: number | null;
  /** Circulating supply as a share of max (or total) supply, in percent. */
  circulatingShare: number | null;
  athChange: number | null;
  spark: number[];
  mentions7d: number;
  mentions30d: number;
  mentions90d: number;
  /** Long and short signals over 30 days. */
  longs: number;
  shorts: number;
  /** Confluence: people standing long and short over 7 days, each counted once. */
  peopleLong: number;
  peopleShort: number;
  openCalls: number;
  /** Average direction-adjusted return of the open calls, at the live price. */
  openReturn: number | null;
  hitRate: number | null;
  resolved: number;
  topCaller: { id: string; name: string; avatar: string | null; count: number } | null;
  lastAt: string | null;
}

export interface ChangeRow {
  assetId: string;
  symbol: string;
  image: string | null;
  count: number;
  longs: number;
  shorts: number;
  sources: number;
  headline: string | null;
  who: string;
  avatar: string | null;
  lastAt: string;
}

export interface SourcesRead {
  longs: number;
  shorts: number;
  calls: number;
  sources: number;
  coins: number;
  changes: ChangeRow[];
}

/** Where a coin's row links: its page when it has an asset, otherwise a route that makes one. */
export const coinHref = (c: { assetId: string | null; cgId: string | null }) => (c.assetId ? `/asset/${c.assetId}` : c.cgId ? `/coin/${c.cgId}` : "#");
