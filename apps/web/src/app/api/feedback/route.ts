import { readFeedback, saveFeedback } from "@/lib/feedback";
import { tooMany } from "@/lib/rate";
import { viewer } from "@/lib/viewer";

/**
 * Send a source request or feedback. Anyone who can use the app may send one, with or without an
 * account; the gate in front (proxy.ts) already turns away everyone else. A hidden field that people
 * never see catches simple bots, and each address may send only a few in a while.
 */
export async function POST(request: Request) {
  const slow = tooMany(request, "feedback", 6, 10 * 60_000);
  if (slow) return slow;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (body && typeof body.website === "string" && body.website.trim() !== "") return Response.json({ ok: true });
  const read = readFeedback(body);
  if (!read.ok) return Response.json({ error: read.error }, { status: 400 });

  const v = await viewer();
  try {
    await saveFeedback(read.value, v.kind === "user" ? v.id : null);
  } catch {
    return Response.json({ error: "Couldn't send that right now. Try again in a minute." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
