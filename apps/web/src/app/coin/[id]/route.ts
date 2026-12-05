import { redirect } from "next/navigation";
import { ensureAsset } from "@/lib/modules";
import { cgCoin } from "@/lib/screener";

/** Open any CoinGecko coin: give it an asset the first time, then show its page. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return Response.json({ error: "Unknown coin" }, { status: 404 });
  const coin = await cgCoin(id);
  if (!coin) return Response.json({ error: "Unknown coin" }, { status: 404 });
  redirect(`/asset/${await ensureAsset(coin)}`);
}
