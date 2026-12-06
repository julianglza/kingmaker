import Anthropic from "@anthropic-ai/sdk";
import { holdingsBrief, latestHoldingsBrief } from "@/lib/brief-holdings";
import { canSave, ownerOf, viewer, writer } from "@/lib/viewer";

/** Today's holdings brief for the viewer, as last written. Guests have none. */
export async function GET() {
  const v = await viewer();
  if (!canSave(v)) return Response.json({ brief: null });
  const latest = await latestHoldingsBrief(ownerOf(v));
  return Response.json({ brief: latest?.brief ?? null });
}

/**
 * Bring today's holdings brief up to date: reads the viewer's wallets and reuses today's brief when
 * the holdings are the same, otherwise writes a new one (paid, budget-guarded, a few a day at most).
 */
export async function POST() {
  const { v, deny } = await writer("Sign in to see your holdings in the brief.");
  if (deny) return deny;
  try {
    const result = await holdingsBrief(ownerOf(v));
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Anthropic.AuthenticationError ? "Claude rejected the API key, so your holdings could not be written." : err instanceof Error ? err.message : "Could not write the holdings brief.";
    return Response.json({ error: message }, { status: 502 });
  }
}
