import { getDb } from "@/lib/db";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { isSolanaAddress, readWallet } from "@/lib/wallet";

/** Read-only: a Solana wallet's holdings matched against the feed. Remembered for whoever may save. */
export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!isSolanaAddress(address)) return Response.json({ error: "That does not look like a Solana address." }, { status: 400 });
  try {
    const result = await readWallet(address);
    const v = await viewer();
    if (canSave(v)) {
      await (await getDb()).query(
        `insert into wallets (user_id, network, address, is_primary)
         values ($1, 'solana', $2, not exists (select 1 from wallets where user_id is not distinct from $1 and is_primary))
         on conflict do nothing`,
        [ownerOf(v), address],
      );
    }
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Could not read that wallet." }, { status: 502 });
  }
}
