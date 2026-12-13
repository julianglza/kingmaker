import { redirect } from "next/navigation";
import { ensureAsset } from "@/lib/modules";
import { cgCoin } from "@/lib/screener";
import { tooMany } from "@/lib/rate";

/** Open any CoinGecko coin: give it an asset the first time, then show its page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const slow = tooMany(request, "coin-open", 40);
  if (slow) return slow;
  const { id } = await params;
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return Response.json({ error: "Unknown coin" }, { status: 404 });
  const coin = await cgCoin(id);
  if (!coin) return Response.json({ error: "Unknown coin" }, { status: 404 });
  redirect(`/asset/${await ensureAsset(coin)}`);
}
