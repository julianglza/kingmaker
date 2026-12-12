import { getDb } from "@/lib/db";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { hiddenSources } from "@/lib/visibility";
import { networkOf, readWallet } from "@/lib/wallet";
import { publicMessage } from "@/lib/errors";

/**
 * Read-only: a Solana or EVM wallet's holdings matched against the feed. For whoever may save, the
 * address is remembered and becomes the primary wallet: the one the profile shows. All of a person's
 * saved wallets, merged, feed the Holdings module, the brief and the research agent.
 */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  const network = networkOf(raw);
  if (!network) return Response.json({ error: "That does not look like a Solana or EVM address." }, { status: 400 });
  // EVM addresses are case-insensitive; one spelling keeps a wallet from being saved twice.
  const address = network === "ethereum" ? raw.toLowerCase() : raw;
  try {
    const result = await readWallet(address, await hiddenSources());
    const v = await viewer();
    if (canSave(v)) {
      await (await getDb()).tx(async (q) => {
        // A wallet used to sign in may be saved in checksum case: match it either way.
        await q.query(
          `insert into wallets (user_id, network, address)
           select $1, $2, $3 where not exists (select 1 from wallets where user_id is not distinct from $1 and network = $2 and lower(address) = lower($3))
           on conflict do nothing`,
          [ownerOf(v), network, address],
        );
        await q.query(`update wallets set is_primary = (network = $2 and lower(address) = lower($3)) where user_id is not distinct from $1`, [ownerOf(v), network, address]);
      });
    }
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: publicMessage(err, "Could not read that wallet. Try again in a moment.") }, { status: 502 });
  }
}
