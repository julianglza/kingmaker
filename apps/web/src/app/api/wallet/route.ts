import { getDb } from "@/lib/db";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { isSolanaAddress, readWallet } from "@/lib/wallet";

/**
 * Read-only: a Solana wallet's holdings matched against the feed. For whoever may save, the address
 * is remembered and becomes the primary wallet: the one the profile and the Holdings module show.
 */
export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!isSolanaAddress(address)) return Response.json({ error: "That does not look like a Solana address." }, { status: 400 });
  try {
    const result = await readWallet(address);
    const v = await viewer();
    if (canSave(v)) {
      await (await getDb()).tx(async (q) => {
        await q.query(`insert into wallets (user_id, network, address) values ($1, 'solana', $2) on conflict do nothing`, [ownerOf(v), address]);
        await q.query(`update wallets set is_primary = (network = 'solana' and address = $2) where user_id is not distinct from $1`, [ownerOf(v), address]);
      });
    }
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Could not read that wallet." }, { status: 502 });
  }
}
