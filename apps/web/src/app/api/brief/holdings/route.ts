import Anthropic from "@anthropic-ai/sdk";
import { holdingsBrief, latestHoldingsBrief } from "@/lib/brief-holdings";
import { memberAiOpen } from "@/lib/ai-limits";
import { canSave, ownerOf, viewer, writer } from "@/lib/viewer";
import { publicMessage } from "@/lib/errors";
import { accountKey, tooManyFor } from "@/lib/rate";

/** Today's holdings brief for the viewer, as last written. Guests have none. */
export async function GET() {
  const v = await viewer();
  if (!canSave(v)) return Response.json({ brief: null });
  const latest = await latestHoldingsBrief(ownerOf(v));
  return Response.json({ brief: latest?.brief ?? null });
}

/**
 * Today's holdings brief with the wallet as it is now. The notes are written once a day, the first
 * time this is called that day (paid, budget-guarded); later calls only re-read the wallets, which
 * is why one account can only ask so often.
 */
export async function POST() {
  const { v, deny } = await writer("Sign in to see your holdings in the brief.");
  if (deny) return deny;
  const slow = tooManyFor(accountKey(ownerOf(v)), "brief-holdings", 10);
  if (slow) return slow;
  try {
    // Members together keep to a share of the day's Claude budget; past it, no new notes are written.
    const result = await holdingsBrief(ownerOf(v), { write: await memberAiOpen(v) });
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Anthropic.AuthenticationError ? "Claude rejected the API key, so your holdings could not be written." : publicMessage(err, "Could not write the holdings brief.");
    return Response.json({ error: message }, { status: 502 });
  }
}
