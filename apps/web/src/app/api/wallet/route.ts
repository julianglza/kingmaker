import { query } from "@/lib/db";
import { ownerOf, writer } from "@/lib/viewer";
import { hiddenSources } from "@/lib/visibility";
import { BadAddress, isWalletName, MAX_WALLETS, networkOf, readWallet, resolveWalletName, saveWallet } from "@/lib/wallet";
import { publicMessage } from "@/lib/errors";
import { accountKey, tooMany, tooManyFor } from "@/lib/rate";

const full = () => Response.json({ error: `You can keep up to ${MAX_WALLETS} wallets. Remove one to add another.` }, { status: 409 });

/**
 * Read-only: a Solana or EVM wallet's holdings matched against the feed, given its address or its
 * ENS (.eth) or Solana (.sol) name. The wallet is remembered and becomes the primary one: the one the
 * profile shows. All of a person's saved wallets, merged, feed the Holdings module, the brief and the
 * research agent. Each read costs paid lookups, so it takes an account, and each account and each
 * caller can only ask so often.
 */
export async function POST(request: Request) {
  const { v, deny } = await writer("Sign in to look at a wallet.");
  if (deny) return deny;
  const owner = ownerOf(v);
  const slow = tooMany(request, "wallet", 30) ?? tooManyFor(accountKey(owner), "wallet-account", 20);
  if (slow) return slow;

  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  const typed = typeof body?.address === "string" ? body.address.trim().slice(0, 100) : "";
  const raw = isWalletName(typed) ? await resolveWalletName(typed) : typed;
  if (raw === null) return Response.json({ error: "Couldn't find a wallet for that name." }, { status: 400 });
  const network = networkOf(raw);
  if (!network) return Response.json({ error: "That does not look like a Solana or EVM address." }, { status: 400 });
  // EVM addresses are case-insensitive; one spelling keeps a wallet from being saved twice.
  const address = network === "ethereum" ? raw.toLowerCase() : raw;
  try {
    // Asked before the wallet is read, so an add that cannot be kept does not cost a read. The save
    // below checks again, in the statement that adds the row.
    const saved = await query<{ address: string }>(`select address from wallets where user_id is not distinct from $1`, [owner]);
    if (saved.length >= MAX_WALLETS && !saved.some((w) => w.address.toLowerCase() === address.toLowerCase())) return full();
    const result = await readWallet(address, await hiddenSources());
    // Holdings are read from this many wallets and no more, so a wallet saved past it would never show.
    if (!(await saveWallet(owner, network, address))) return full();
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: publicMessage(err, "Could not read that wallet. Try again in a moment.") }, { status: err instanceof BadAddress ? 400 : 502 });
  }
}
