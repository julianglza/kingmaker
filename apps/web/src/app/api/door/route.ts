import { EMAIL, emailMayEnter, joinWaitlist } from "@/lib/door";
import { tooMany } from "@/lib/rate";

/**
 * The waitlist page's email box, and the sign-in sheet before it sends a code. An address that may
 * come in is told so and gets its code from the sheet; any other is put on the waitlist, with no
 * code and no account. Either way the answer says nothing about anyone else.
 */
export async function POST(request: Request) {
  // Enough for people sharing one connection (an office, an event); too few to test addresses in bulk.
  const slow = tooMany(request, "door", 30, 10 * 60_000);
  if (slow) return slow;
  const body = (await request.json().catch(() => null)) as { email?: unknown; website?: unknown } | null;
  // A field people never see; simple bots fill it in and are quietly treated as waiting.
  if (body && typeof body.website === "string" && body.website.trim() !== "") return Response.json({ allowed: false });
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  try {
    if (await emailMayEnter(email)) return Response.json({ allowed: true });
    await joinWaitlist(email);
  } catch {
    return Response.json({ error: "Couldn't check that right now. Try again in a minute." }, { status: 500 });
  }
  return Response.json({ allowed: false });
}
