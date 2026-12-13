import "server-only";
import { latestHoldingsBrief } from "./brief-holdings";
import { query } from "./db";
import { hiddenSourcesFor, shown } from "./visibility";
import { readPortfolio, type Token } from "./wallet";

/** One coin the person holds, across every wallet, with what the feed and tracked money say on it. */
export interface HoldingLine {
  key: string;
  symbol: string;
  name: string | null;
  image: string | null;
  coin: string | null;
  chains: string[];
  valueUsd: number;
  /** Share of the whole portfolio, 0 to 1. */
  share: number;
  change24h: number | null;
  /** Calls in the last 14 days, by side, and takes. */
  longs: number;
  shorts: number;
  takes: number;
  /** Tracked wallets' open positions on it, in dollars. */
  moneyLong: number;
  moneyShort: number;
  /** Today's holdings brief note on it, and the calls behind the note. */
  note: string | null;
  ids: string[];
}

export interface HoldingsBoard {
  /** False for a guest, who cannot save a wallet. */
  canSave: boolean;
  wallets: number;
  failed: number;
  /** Networks that could not be read in a wallet that was otherwise read; their tokens are missing from the total. */
  failedNetworks: string[];
  totalUsd: number;
  /** How much the portfolio moved in 24 hours, in dollars, from each holding's own change. */
  change24hUsd: number | null;
  stablesUsd: number;
  tokens: HoldingLine[];
  /** Holdings too small to list. */
  small: { count: number; usd: number };
  /** Today's one line on the holdings, when the brief has written one. */
  line: string | null;
}

const keyOf = (t: Token) => t.coingeckoId ?? `${t.chain}:${t.symbol}`;
/** Holdings under this share of the portfolio (or a dollar) are folded into one "small" line. */
const MIN_SHARE = 0.002;

/** Everything the Holdings module shows: the person's wallets merged by coin, set against the feed. */
export async function holdingsBoard(owner: string | null, canSave: boolean): Promise<HoldingsBoard> {
  const [portfolio, brief] = await Promise.all([readPortfolio(owner), latestHoldingsBrief(owner).catch(() => null)]);
  const total = portfolio.totalUsd;
  const priced = portfolio.tokens.filter((t) => !t.stable && t.valueUsd !== null && t.valueUsd > 0);
  const listed = priced.filter((t) => t.valueUsd! >= Math.max(1, total * MIN_SHARE)).slice(0, 25);
  const small = priced.filter((t) => !listed.includes(t));

  const ids = [...new Set(listed.map((t) => t.coingeckoId).filter((id): id is string => !!id))];
  const tickers = [...new Set(listed.filter((t) => !t.coingeckoId).map((t) => t.symbol.toUpperCase()))];
  const signals =
    ids.length + tickers.length > 0
      ? await query<{ coin: string | null; symbol: string; type: string; direction: string | null; trade: boolean; size_usd: number | null }>(
          `select a.coingecko_id as coin, upper(a.symbol) as symbol, s.type, s.direction, s.origin = 'trade' as trade, s.size_usd::float8 as size_usd
             from signals s join assets a on a.id = s.asset_id join sources src on src.id = s.source_id
             left join sources p on p.id = s.speaker_source_id
            where s.status = 'active' and ${shown(3)}
              and (s.origin = 'trade' and s.outcome = 'open' or s.origin <> 'trade' and s.called_at > now() - interval '14 days')
              and (a.coingecko_id = any($1::text[]) or (a.coingecko_id is null and upper(a.symbol) = any($2::text[])))`,
          [ids, tickers, await hiddenSourcesFor(owner)],
        )
      : [];
  const notes = new Map((brief?.brief.covered ?? []).map((c) => [c.key, c]));

  let moved = 0;
  let known = false;
  for (const t of portfolio.tokens) {
    if (t.valueUsd === null || t.change24h === null) continue;
    known = true;
    moved += t.valueUsd - t.valueUsd / (1 + t.change24h / 100);
  }

  return {
    canSave,
    wallets: portfolio.wallets.length,
    failed: portfolio.failed.length,
    failedNetworks: portfolio.failedNetworks ?? [],
    totalUsd: total,
    change24hUsd: known ? moved : null,
    stablesUsd: portfolio.tokens.filter((t) => t.stable).reduce((n, t) => n + (t.valueUsd ?? 0), 0),
    tokens: listed.map((t) => {
      const mine = signals.filter((s) => (t.coingeckoId ? s.coin === t.coingeckoId : !s.coin && s.symbol === t.symbol.toUpperCase()));
      const calls = mine.filter((s) => !s.trade && s.type === "call");
      const money = mine.filter((s) => s.trade);
      const note = notes.get(keyOf(t));
      return {
        key: keyOf(t),
        symbol: t.symbol,
        name: t.name,
        image: t.image,
        coin: t.coingeckoId,
        chains: t.chain.split(","),
        valueUsd: t.valueUsd!,
        share: total > 0 ? t.valueUsd! / total : 0,
        change24h: t.change24h,
        longs: calls.filter((s) => s.direction === "long").length,
        shorts: calls.filter((s) => s.direction === "short").length,
        takes: mine.filter((s) => !s.trade && s.type === "take").length,
        moneyLong: Math.round(money.filter((s) => s.direction === "long").reduce((n, s) => n + (s.size_usd ?? 0), 0)),
        moneyShort: Math.round(money.filter((s) => s.direction === "short").reduce((n, s) => n + (s.size_usd ?? 0), 0)),
        note: note?.note ?? null,
        ids: note?.ids ?? [],
      };
    }),
    small: { count: small.length, usd: small.reduce((n, t) => n + (t.valueUsd ?? 0), 0) },
    line: brief?.brief.line ?? null,
  };
}
