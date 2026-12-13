import "server-only";

const kept = new Map<string, { until: number; value: Promise<unknown> }>();
const MAX_KEPT = 500;

/**
 * One read shared by everyone who asks for the same thing within a few seconds. The pages refresh
 * their modules on a timer, so without this every open tab is its own stream of identical database
 * reads; with it, a hundred people watching cost what one does. `key` must name everything the
 * answer depends on (for a feed, that includes what the viewer has hidden). A read that fails is
 * not kept.
 */
export function shared<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = kept.get(key);
  if (hit && hit.until > now) return hit.value as Promise<T>;
  const value = read();
  kept.set(key, { until: now + ms, value });
  value.catch(() => {
    if (kept.get(key)?.value === value) kept.delete(key);
  });
  if (kept.size > MAX_KEPT) {
    for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
    // Still full of live entries: drop the oldest, which Map keeps first.
    for (const k of kept.keys()) {
      if (kept.size <= MAX_KEPT) break;
      kept.delete(k);
    }
  }
  return value;
}
