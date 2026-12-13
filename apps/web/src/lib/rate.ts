import "server-only";

/**
 * A small brake on endpoints that anyone can call and that cost something each time: a paid
 * lookup, a row written. It counts per address in this server's memory, so it slows one caller
 * hammering an endpoint; it is not a firewall, and several servers each keep their own count.
 */
const seen = new Map<string, { n: number; until: number }>();

/** Who is calling, as the platform reports it. */
export function callerOf(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/** The refusal to send when `key` has been counted more than `max` times in the window, else null. */
function limit(key: string, max: number, windowMs: number): Response | null {
  const now = Date.now();
  const known = seen.get(key);
  if (known && known.until > now) {
    known.n += 1;
    if (known.n > max) {
      return Response.json({ error: "Too many requests. Wait a moment and try again." }, { status: 429, headers: { "retry-after": String(Math.ceil((known.until - now) / 1000)) } });
    }
  } else {
    seen.set(key, { n: 1, until: now + windowMs });
  }
  if (seen.size > 20_000) for (const [k, v] of seen) if (v.until < now) seen.delete(k);
  return null;
}

/** The refusal to send when `bucket` has been called more than `max` times in the window, else null. */
export function tooMany(request: Request, bucket: string, max: number, windowMs = 60_000): Response | null {
  return limit(`${bucket}:${callerOf(request)}`, max, windowMs);
}

/**
 * The same brake counted against any key instead of the caller's address. Used per account for
 * things only an account can do: one person stays within the limit from any number of addresses.
 */
export function tooManyFor(key: string, bucket: string, max: number, windowMs = 60_000): Response | null {
  return limit(`${bucket}:${key}`, max, windowMs);
}

/** The key an account is counted under. The local install has one owner and no account id. */
export const accountKey = (owner: string | null) => owner ?? "local";

/** Only web addresses are ever handed to a link or opened: anything else (javascript:, data:) is dropped. */
export function webUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
