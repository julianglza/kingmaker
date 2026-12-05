import { getDb } from "@/lib/db";
import { isSolanaAddress, readWallet } from "@/lib/wallet";

/** Read-only: a Solana wallet's holdings matched against the feed. The address is remembered. */
export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!isSolanaAddress(address)) return Response.json({ error: "That does not look like a Solana address." }, { status: 400 });
  try {
    const result = await readWallet(address);
    await (await getDb()).query(
      `insert into wallets (network, address) values ('solana', $1) on conflict (network, address) where user_id is null do nothing`,
      [address],
    );
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Could not read that wallet." }, { status: 502 });
  }
}
