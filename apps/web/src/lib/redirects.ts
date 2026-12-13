/**
 * Only paths on this site, never another origin. The address is resolved the way a browser would
 * and must still be on this site afterwards: `//evil.com` and `/\evil.com` both read as a path and
 * both lead elsewhere.
 */
export function safeNext(next: string | null, origin: string): string {
  if (!next || !next.startsWith("/")) return "/";
  try {
    const to = new URL(next, origin);
    return to.origin === origin ? `${to.pathname}${to.search}${to.hash}` : "/";
  } catch {
    return "/";
  }
}
