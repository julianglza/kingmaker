/** Shapes shared between the module API and the client modules. No server code here. */

export interface FeedItem {
  id: string;
  /** The post, episode or article this came from. Several signals from one post share it. */
  itemId: string;
  /** A call commits to a side and is scored; a take is a view that is not. A Hyperliquid position is a call (sourceKind "trader"). */
  kind: "call" | "take";
  direction: "long" | "short" | "neutral" | null;
  thesis: string;
  /** One-line version for the collapsed row. Null on older rows and wallet trades. */
  headline: string | null;
  leverage: number | null;
  calledAt: string;
  /** The time was placed from a recap of the live it was said in, not read from the live itself. */
  timeEstimated: boolean;
  entry: number | null;
  wants: number | null;
  now: number | null;
  /** Return in the call's direction; for a leveraged call, on margin (price move times leverage). */
  returnPct: number | null;
  /** The same return on price alone, without leverage. Equal to returnPct when there is none. */
  priceReturnPct?: number | null;
  sizeUsd: number | null;
  outcome: "unscored" | "waiting" | "open" | "hit" | "miss";
  horizonSeconds: number | null;
  symbol: string | null;
  /** The ticker as the source wrote it, which can differ from the priced asset's symbol (MSTR, priced as MSTRX). */
  ticker: string | null;
  /** Ticker of the other leg when the author framed this call as one side of a pair trade. */
  pairWith: string | null;
  /** Set on a leaderboard entry that stands for a whole pair: the short leg it is measured against. */
  against?: { symbol: string; image: string | null };
  assetId: string | null;
  assetImage: string | null;
  /** Who the call is scored to: the account, trader or newsletter, or on a show the person who said it when known. */
  who: string;
  whoId: string;
  avatar: string | null;
  /** The byline in bold, with its picture. On a show it is always the show. */
  from: { id: string; name: string; avatar: string | null };
  /**
   * Beside the byline: the handle, "Hyperliquid", "Newsletter". On a show, who said it: a host by
   * name, a guest as "Kyle Soska, guest", and "Hosts" (or "Host" on a one-person show) when nobody
   * can tell which voice it was.
   */
  context: string;
  /** On a show, the person who said it, when known: their page holds their record. */
  speaker: { id: string; name: string; avatar: string | null } | null;
  sourceKind: "x_account" | "publication" | "show" | "trader" | "person";
  /** Where the item was published: "x", "youtube", "hyperliquid", "rss"… */
  platform?: string;
  /** Price from the moment of the call to now, oldest first. */
  track: number[];
  /** Raw price change of the asset since the call or take, in percent. */
  movePct: number | null;
  /** "market" when the take names no coin and is followed against total crypto market cap; `track` is then market cap. */
  benchmark?: "market" | null;
  /** The X post itself, for showing it whole; null for anything not from X. */
  post?: XPostShape | null;
  /** Our read of an X post: what a reader cannot see from the post alone. */
  read?: string | null;
  /** For a take: when its 7-day window ends; its figure stops moving after that. */
  windowEndsAt?: string | null;
  importance: number | null;
  conviction: number | null;
  /** Verbatim excerpt from a show or newsletter. Never set for X posts, which are only shown whole. */
  quote: string | null;
  sourceUrl: string | null;
  assetName: string | null;
  timeframe: string | null;
}

export interface WatchRow {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  price: number | null;
  change24h: number | null;
  change7d: number | null;
  spark: number[];
  longs: number;
  shorts: number;
  signals: number;
}

export interface Position {
  id: string;
  sourceId: string;
  trader: string;
  avatar: string | null;
  market: string;
  direction: "long" | "short";
  leverage: number | null;
  sizeUsd: number | null;
  entry: number | null;
  returnPct: number | null;
}

export interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HomeState {
  layout: LayoutItem[];
  config: Record<string, Record<string, string>>;
}

/** Someone on one side of an asset. */
export interface ConfluencePerson {
  /** Their page: the person who said it, or the account, trader or show. */
  id: string;
  /** The person, for a face in a stack: the speaker on a show, otherwise the account or trader. */
  who: string;
  whoAvatar: string | null;
  /** The byline as the feed shows it: on a show, the show; with its picture. */
  name: string;
  avatar: string | null;
  /** Beside the byline, as in the feed: a handle, "Hyperliquid", or on a show who spoke. */
  context: string;
  side: "long" | "short";
  kind: "call" | "take";
  /** A Hyperliquid position rather than something said. */
  trade: boolean;
  leverage: number | null;
  calledAt: string;
  /** The call, take or position that puts them on this side, and how it reads and has done. */
  signalId: string;
  headline: string | null;
  returnPct: number | null;
  outcome: string;
}

/** Who else is on a call's side: the people around one call in the feed. */
export interface Confluence {
  people: ConfluencePerson[];
  /** Everyone who matched, when more than the list holds. */
  total: number;
  /** How far either side of the call counts as the same period. */
  days: number;
}

/**
 * Where people stand on one asset over a window: each person counted once, on the side of their
 * latest call or take in the window, or of a wallet position still open. The same numbers
 * everywhere confluence is shown.
 */
export interface AssetConfluence {
  assetId: string;
  symbol: string;
  name: string;
  image: string | null;
  /** CoinGecko id, when the asset has one. */
  coin: string | null;
  /** People on each side. */
  longs: number;
  shorts: number;
  /** Of those, how many took that side in the last 24 hours and were not on it before in the window. */
  joined: { long: number; short: number };
  /** Someone took a side in the last hour. */
  fresh: boolean;
  lastAt: string;
  /** Talk: people who said it, tracked wallets left out. */
  said: { long: number; short: number };
  /** Money: dollars in tracked wallets' open positions, and how many wallets hold them. */
  money: { long: number; short: number; wallets: number };
  /** The latest few on each side, for a stack of faces. */
  faces: { long: ConfluencePerson[]; short: ConfluencePerson[] };
}

/** Confluence across every asset, for the Markets front page. */
export interface ConfluenceOverview {
  hours: number;
  /** Sides taken: one per person per asset. `people` is how many different people took any. */
  totals: { longs: number; shorts: number; people: number; assets: number };
  /** The assets with the most people on one side. */
  strongest: AssetConfluence[];
  /** Assets both talked about and held by tracked wallets: where the two disagree first. */
  money: AssetConfluence[];
}

/** Everyone on each side of one asset, latest first. */
export interface AssetSides {
  long: ConfluencePerson[];
  short: ConfluencePerson[];
  hours: number;
}

export interface SignalDetail {
  id: string;
  /** Others long (or short) the same asset within a week of this call. Null when it has no asset or side. */
  confluence: Confluence | null;
  checkpoints: { horizon: string; price: number; returnPct: number }[];
  target: number | null;
  stop: number | null;
  statedEntry: number | null;
  entryType: "market" | "conditional";
  entryGranularity: string | null;
  conviction: number | null;
  resolvedAt: string | null;
  decidedBy: string | null;
  unscoredReason: string | null;
  preexisting: boolean;
  exit: number | null;
  realizedPnl: number | null;
  title: string | null;
  post: XPostShape | null;
  /** Our read of an X post: what a reader cannot see from the post alone. */
  read: string | null;
}

/** The parts of an X post's text that link somewhere, as X returns them. Offsets are in characters. */
export interface XEntities {
  urls?: { start: number; end: number; url: string; display_url?: string; expanded_url?: string }[];
  mentions?: { start: number; end: number; username: string }[];
  hashtags?: { start: number; end: number; tag: string }[];
  cashtags?: { start: number; end: number; tag: string }[];
}

/** An X post as the app shows it, following X's display requirements. */
export interface XPostShape {
  text: string;
  entities: XEntities | null;
  name: string;
  handle: string | null;
  url: string | null;
  at: string;
  avatar: string | null;
  media: { type: string; url: string; alt: string | null }[];
  quoted: { text: string; entities: XEntities | null; url: string } | null;
}
