import { alertEvents, latestBriefs, type FeedFilter } from "@/lib/queries";
import { readWallet, savedWallet } from "@/lib/wallet";
import { ownerOf, viewer } from "@/lib/viewer";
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
          const address = await savedWallet(ownerOf(await viewer()));
          return address ? readWallet(address) : { address: null, tokens: [], calls: [] };
        }
        case "liquidations":
          return liquidations();
        case "search": {
          const term = (q.get("q") ?? "").trim().slice(0, 40);
          return term.length < 2 ? [] : searchCoins(term);
        }
        case "brief":
          {
            // The home module needs only the gist: headline, summary and the day's numbers.
            const latest = (await latestBriefs(1))[0];
            if (!latest) return null;
            const d = latest.data;
            return {
              date: latest.brief_date,
              headline: d?.headline ?? latest.title,
              summary: d?.summary ?? latest.content.slice(0, 280),
              stats: d?.stats ?? null,
              watch: d?.watch ?? [],
              // The rest is shown only when the module has room for it.
              money: d?.positioning?.note ?? null,
              split: (d?.disagreements ?? []).map((x: { asset: string; note: string }) => ({ asset: x.asset, note: x.note })),
              themes: (d?.themes ?? []).map((t: { title: string }) => t.title),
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
