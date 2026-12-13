import { getDb, query } from "@/lib/db";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { hiddenSources } from "@/lib/visibility";
import { MAX_WALLETS, networkOf, readWallet } from "@/lib/wallet";
import { publicMessage } from "@/lib/errors";
import { tooMany } from "@/lib/rate";

/**
 * Read-only: a Solana or EVM wallet's holdings matched against the feed. For whoever may save, the
 * address is remembered and becomes the primary wallet: the one the profile shows. All of a person's
 * saved wallets, merged, feed the Holdings module, the brief and the research agent.
 */
async function read(request: Request, raw: string, save: boolean) {
  const slow = tooMany(request, "wallet", 30);
  if (slow) return slow;
  const network = networkOf(raw);
  if (!network) return Response.json({ error: "That does not look like a Solana or EVM address." }, { status: 400 });
  // EVM addresses are case-insensitive; one spelling keeps a wallet from being saved twice.
  const address = network === "ethereum" ? raw.toLowerCase() : raw;
  try {
    const v = await viewer();
    const keep = save && canSave(v);
    if (keep) {
      // Holdings are read from this many wallets and no more, so a wallet saved past it would never show.
      const saved = await query<{ address: string }>(`select address from wallets where user_id is not distinct from $1`, [ownerOf(v)]);
      if (saved.length >= MAX_WALLETS && !saved.some((w) => w.address.toLowerCase() === address.toLowerCase())) {
        return Response.json({ error: `You can keep up to ${MAX_WALLETS} wallets. Remove one to add another.` }, { status: 409 });
      }
    }
    const result = await readWallet(address, await hiddenSources());
    if (keep) {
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

/** Look at a wallet. Nothing is saved: a link someone is sent can do no more than show it. */
export async function GET(request: Request) {
  return read(request, new URL(request.url).searchParams.get("address")?.trim() ?? "", false);
}

/** Look at a wallet and, for whoever may save, remember it as their primary one. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  return read(request, typeof body?.address === "string" ? body.address.trim().slice(0, 100) : "", true);
}
