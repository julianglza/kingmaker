import { searchCoins } from "@/lib/cg";
import { ensureAsset } from "@/lib/modules";
import { tooMany } from "@/lib/rate";

/** Add a coin to the app's assets so it can be pinned to the watchlist. Returns its asset id. */
export async function POST(request: Request) {
  const slow = tooMany(request, "watchlist-add", 20);
  if (slow) return slow;
  const body = (await request.json().catch(() => null)) as { coin?: string; q?: string } | null;
  const coinId = typeof body?.coin === "string" ? body.coin.slice(0, 80) : "";
  const term = typeof body?.q === "string" ? body.q.slice(0, 40) : "";
  if (!coinId || term.length < 2) return Response.json({ error: "Missing coin" }, { status: 400 });
  // Only a coin CoinGecko actually returned for this search can be added.
  const hit = (await searchCoins(term)).find((c) => c.id === coinId);
  if (!hit) return Response.json({ error: "Unknown coin" }, { status: 404 });
  return Response.json({ id: await ensureAsset(hit), symbol: hit.symbol });
}
