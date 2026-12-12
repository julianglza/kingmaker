/** Shapes the Sectors and Capital views receive. No server code here. */

export interface SectorCoinRow {
  assetId: string | null;
  cgId: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  marketCap: number | null;
  change24h: number | null;
  change7d: number | null;
  change30d: number | null;
  /** Confluence: people standing long and short on it over 7 days, each counted once. */
  longs: number;
  shorts: number;
}

export interface SectorRow {
  id: string;
  name: string;
  /** Colour slot for the chart (0-7), or null for sectors shown only in the table. */
  slot: number | null;
  marketCap: number | null;
  volume: number | null;
  /** Market-cap-weighted returns of the sector's 25 largest coins, in percent. */
  change24h: number | null;
  change7d: number | null;
  change30d: number | null;
  /** The last seven days as a weighted index, in percent from the start. */
  week: number[];
  icons: string[];
  /** Confluence rolled up: the different people standing long, and short, on any of its coins over 7 days. */
  longs: number;
  shorts: number;
  /** The coins of the sector with the most people on them, for showing what drives its lean. */
  leaders: { symbol: string; image: string | null; longs: number; shorts: number }[];
  coins: SectorCoinRow[];
}

export interface SectorBoard {
  times: number[];
  sectors: SectorRow[];
}

export interface HistorySeries {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  values: number[];
  latest: number | null;
  /** Change in the value over the last 30 days, in percent. */
  change30d: number | null;
  /** Change in price (or peg) over 24 hours, where that means something. */
  change24h?: number | null;
  href?: string;
}

export interface History {
  times: number[];
  series: HistorySeries[];
  /** Everything outside the plotted series, now. */
  other: number;
  total: number;
  /** Change in the total over 30 days, in percent. */
  totalChange30d: number | null;
}

export interface PegRow {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  pegBps: number | null;
  marketCap: number | null;
  volume: number | null;
  spark: number[];
}

export interface TreasuryView {
  coin: string;
  totalHoldings: number | null;
  totalValue: number | null;
  supplyShare: number | null;
  companies: { name: string; symbol: string; country: string | null; holdings: number; value: number | null; entry: number | null; supplyShare: number | null }[];
  history: History;
}
