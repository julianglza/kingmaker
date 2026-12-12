import { getDb } from "@/lib/db";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** At most this many tries per address per window, so the form cannot be used to flood the list. */
const TRIES = 6;
const WINDOW_MS = 10 * 60_000;
/** The list stops growing past this, whatever happens. */
const MAX_ROWS = 50_000;
const tries = new Map<string, { n: number; until: number }>();

/**
 * Leave an email on the waitlist. Always answers the same way, so the form never says whether an
 * address was already there. A hidden field that people never see catches simple bots.
 */
export async function POST(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const seen = tries.get(ip);
  if (seen && seen.until > now && seen.n >= TRIES) return Response.json({ error: "Too many tries. Wait a few minutes." }, { status: 429 });
  tries.set(ip, seen && seen.until > now ? { n: seen.n + 1, until: seen.until } : { n: 1, until: now + WINDOW_MS });
  if (tries.size > 10_000) for (const [k, v] of tries) if (v.until < now) tries.delete(k);

  const body = (await request.json().catch(() => null)) as { email?: unknown; website?: unknown } | null;
  if (body && typeof body.website === "string" && body.website.trim() !== "") return Response.json({ ok: true });
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });

  try {
    await (await getDb()).query(
      `insert into waitlist (email) select $1 where (select count(*) from waitlist) < $2 on conflict do nothing`,
      [email, MAX_ROWS],
    );
  } catch {
    return Response.json({ error: "Couldn't save that right now. Try again in a minute." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
