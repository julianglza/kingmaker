import { alertEvents, type FeedFilter } from "@/lib/queries";
import { holdingsBoard } from "@/lib/holdings-board";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { coinCard, derivatives, rwa, screener, sectorCoins, stablecoins, treasuries } from "@/lib/market";
import { searchCoins } from "@/lib/cg";
import { coinScreener, sourcesRead } from "@/lib/screener";
import { sectorBoard } from "@/lib/sectors";
import { stablecoinCapital, tokenizedCapital, treasuryCapital } from "@/lib/capital";
import { liquidations, signalDetail, assetChart, etfFlows, fearGreedIndex, feedItems, funding, leaderboard, globalMarket, insights, movers, news, positions, scorecard, sectors, solanaTrendingPools, trendingCoins, watchlist } from "@/lib/modules";
import { publicMessage } from "@/lib/errors";
import { briefGist } from "@/lib/brief-gist";
import { assetSides, confluenceBoard, confluenceOverview, type ConfluenceRank } from "@/lib/confluence";
import { isUuid } from "@/lib/sources";
import { hiddenSources } from "@/lib/visibility";
import { accountKey, tooMany, tooManyFor } from "@/lib/rate";
import { shared } from "@/lib/shared";

const CONFLUENCE_HOURS = [24, 168];
const CHART_DAYS = [1, 7, 14, 30, 90, 180, 365];
const CONFLUENCE_RANKS: ConfluenceRank[] = ["strongest", "forming", "split"];

/**
 * Modules that every open page asks for again every few seconds, and whose answer is the same for
 * everyone who has hidden the same sources. They are read once and that answer is handed to all who
 * ask in the next few seconds, so the database's work does not grow with the number of people watching.
 */
const SHARED = new Set(["feed", "positions", "leaders", "confluence", "confluence-overview", "confluence-asset", "coins", "sectors-board"]);
const SHARE_MS = 15_000;

/** Data for one home module. Each module fetches its own, so the page never waits on the slowest. */
export async function GET(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  // Each new search term or chart is a paid lookup: one caller cannot run through the day's budget.
  const slow = key === "search" ? tooMany(request, "search", 60) : key === "chart" || key === "coin" ? tooMany(request, "chart", 180) : null;
  if (slow) return slow;
  if (key === "holdings") {
    // The board reads every wallet an account has saved, so each account can only ask so often.
    // A guest has no wallets to read and is not counted.
    const v = await viewer();
    const often = v.kind === "guest" ? null : tooManyFor(accountKey(ownerOf(v)), "holdings", 30);
    if (often) return often;
  }
  const q = new URL(request.url).searchParams;
  try {
    const read = async () => {
      switch (key) {
        case "feed": {
          // An id that is not one matches nothing, rather than failing in the database.
          const asset = q.get("asset");
          const source = q.get("source");
          if ((asset && !isUuid(asset)) || (source && !isUuid(source))) return [];
          return feedItems((q.get("filter") as FeedFilter) ?? "all", 160, { asset: asset ?? undefined, source: source ?? undefined });
        }
        case "watchlist":
          return watchlist(q.get("ids")?.split(",").filter(Boolean));
        case "signal":
          return signalDetail(q.get("id") ?? "");
        case "confluence": {
          // Where people stand, asset by asset: the last day or the last week.
          const hours = CONFLUENCE_HOURS.includes(Number(q.get("hours"))) ? Number(q.get("hours")) : 168;
          const rank = CONFLUENCE_RANKS.includes(q.get("rank") as ConfluenceRank) ? (q.get("rank") as ConfluenceRank) : "strongest";
          const assets = (q.get("assets") ?? "").split(",").filter(isUuid).slice(0, 20);
          return confluenceBoard(await hiddenSources(), { hours, rank, limit: Math.min(20, Math.max(1, Number(q.get("limit")) || 8)), faces: 5, assetIds: assets.length > 0 ? assets : undefined });
        }
        case "confluence-overview":
          return confluenceOverview(await hiddenSources(), CONFLUENCE_HOURS.includes(Number(q.get("hours"))) ? Number(q.get("hours")) : 168);
        case "confluence-asset": {
          const asset = q.get("asset") ?? "";
          if (!isUuid(asset)) return null;
          return assetSides(await hiddenSources(), asset, CONFLUENCE_HOURS.includes(Number(q.get("hours"))) ? Number(q.get("hours")) : 168);
        }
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
        case "brief":
          return briefGist(await viewer());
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
          return assetChart(q.get("asset") ?? "BTC", CHART_DAYS.includes(Number(q.get("days"))) ? Number(q.get("days")) : 30);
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
          return coinScreener(q.get("universe") === "top" ? "top" : "sources", await hiddenSources());
        case "sectors-board":
          return sectorBoard(await hiddenSources());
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
    };
    const asked = [...q.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
    const data =
      SHARED.has(key) && asked.length <= 300
        ? await shared(`${key}?${asked}|${[...(await hiddenSources())].sort().join(",")}`, SHARE_MS, read)
        : await read();
    if (data === undefined) return Response.json({ error: "Unknown module" }, { status: 404 });
    return Response.json(data);
  } catch (err) {
    return Response.json({ error: publicMessage(err, "Couldn't load this right now.") }, { status: 500 });
  }
}
