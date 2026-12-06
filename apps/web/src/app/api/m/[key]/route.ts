import { alertEvents, latestBriefs, type FeedFilter } from "@/lib/queries";
import { holdingsBoard } from "@/lib/holdings-board";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { latestHoldingsBrief } from "@/lib/brief-holdings";
import { storiesOf } from "@/lib/brief-shape";
import { coinCard, derivatives, rwa, screener, sectorCoins, stablecoins, treasuries } from "@/lib/market";
import { searchCoins } from "@/lib/cg";
import { coinScreener, sourcesRead } from "@/lib/screener";
import { sectorBoard } from "@/lib/sectors";
import { stablecoinCapital, tokenizedCapital, treasuryCapital } from "@/lib/capital";
import { liquidations, signalDetail, assetChart, etfFlows, fearGreedIndex, feedItems, funding, leaderboard, globalMarket, insights, movers, news, positions, scorecard, sectors, solanaTrendingPools, trendingCoins, watchlist } from "@/lib/modules";

/** Data for one home module. Each module fetches its own, so the page never waits on the slowest. */
export async function GET(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const q = new URL(request.url).searchParams;
  try {
    const data = await (async () => {
      switch (key) {
        case "feed":
          return feedItems((q.get("filter") as FeedFilter) ?? "all", 160, { asset: q.get("asset") ?? undefined, source: q.get("source") ?? undefined });
        case "watchlist":
          return watchlist(q.get("ids")?.split(",").filter(Boolean));
        case "signal":
          return signalDetail(q.get("id") ?? "");
        case "alerts":
          return alertEvents(ownerOf(await viewer()), 20);
        case "holdings": {
          const v = await viewer();
          return holdingsBoard(ownerOf(v), canSave(v));
        }
        case "liquidations":
          return liquidations();
        case "search": {
          const term = (q.get("q") ?? "").trim().slice(0, 40);
          return term.length < 2 ? [] : searchCoins(term);
        }
        case "brief": {
          // The home module needs only the gist: headline, three lines, the day's numbers, and the
          // viewer's own holdings line when they have one.
          const v = await viewer();
          const [latest, mine] = await Promise.all([latestBriefs(1).then((b) => b[0]), canSave(v) ? latestHoldingsBrief(ownerOf(v)) : null]);
          if (!latest) return null;
          const d = latest.data;
          const holdings = mine?.brief
            ? {
                line: mine.brief.line,
                tokens: [...mine.brief.covered, ...mine.brief.uncovered]
                  .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
                  .slice(0, 4)
                  .map((t) => ({ symbol: t.symbol, change24h: t.change24h, longs: t.longs, shorts: t.shorts })),
              }
            : null;
          const stats = d?.stats;
          return {
            date: latest.brief_date,
            headline: d?.headline ?? latest.title,
            bullets: d?.bullets ?? [],
            // Briefs before v3 have only a paragraph.
            summary: d?.bullets?.length ? "" : (d?.summary ?? latest.content.slice(0, 400)),
            pulse: stats ? { longs: stats.longs, shorts: stats.shorts, moneyLong: stats.traderLongUsd, moneyShort: stats.traderShortUsd } : null,
            stories: d
              ? storiesOf(d).map((x) => ({ title: x.title, kind: x.kind, asset: x.asset, card: x.card ?? x.note, longs: x.long_ids.length, shorts: x.short_ids.length }))
              : [],
            holdings,
          };
        }
        case "trending":
          return trendingCoins();
        case "movers":
          return movers();
        case "global":
          return globalMarket();
        case "feargreed":
          return fearGreedIndex();
        case "etf":
          return etfFlows((q.get("asset") ?? "BTC").toUpperCase());
        case "leaders":
          return leaderboard(q.get("side") ?? "best", Number(q.get("n")) || 3, Number(q.get("days")) || 7, q.get("leverage") !== "off");
        case "positions":
          return positions();
        case "scorecard":
          return scorecard();
        case "pools":
          return solanaTrendingPools();
        case "sectors":
          return sectors();
        case "funding":
          return funding();
        case "news":
          return news();
        case "insights":
          return insights();
        case "chart":
          return assetChart(q.get("asset") ?? "BTC", Math.min(365, Math.max(1, Number(q.get("days")) || 30)));
        case "coin":
          return coinCard(q.get("asset") ?? "BTC");
        case "screener":
          return screener(q.get("network") ?? "solana", q.get("sort") ?? "h6_trending", Number(q.get("liquidity")) || 100_000, Number(q.get("page")) || 1);
        case "treasuries":
          return treasuries((q.get("coin") ?? "BTC").toUpperCase());
        case "derivatives":
          return derivatives();
        case "sector":
          return sectorCoins(q.get("id") ?? "");
        case "stables":
          return stablecoins();
        case "coins":
          return coinScreener(q.get("universe") === "top" ? "top" : "sources");
        case "sectors-board":
          return sectorBoard();
        case "stable-capital":
          return stablecoinCapital();
        case "tokenized":
          return tokenizedCapital(q.get("type") === "commodity" ? "commodity" : "stock");
        case "treasury-capital":
          return treasuryCapital((q.get("coin") ?? "BTC").toUpperCase());
        case "read":
          return sourcesRead();
        case "rwa":
          return rwa(q.get("type") ?? "stock");
        default:
          return undefined;
      }
    })();
    if (data === undefined) return Response.json({ error: "Unknown module" }, { status: 404 });
    return Response.json(data);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 500 });
  }
}
