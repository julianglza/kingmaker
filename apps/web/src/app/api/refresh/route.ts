import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db";
import { admin, isAdmin, viewer } from "@/lib/viewer";

/** A run that has not reported for this long is taken to have died. Mirrors the worker's own rule. */
const STALE_MS = 6 * 60_000;

interface State {
  status: "running" | "done" | "failed";
  updatedAt: string;
  [key: string]: unknown;
}

async function read(): Promise<State | null> {
  const { rows } = await (await getDb()).query<{ value: State }>("select value from app_settings where key = 'refresh'");
  return rows[0]?.value ?? null;
}

/** Whether the app refreshes by itself while it is open. On unless the owner turned it off. */
async function readAuto(): Promise<boolean> {
  const { rows } = await (await getDb()).query<{ value: { on?: boolean } }>("select value from app_settings where key = 'refresh_auto'");
  return rows[0]?.value?.on !== false;
}

/** The soonest a feed is next due, so the app can say when the next automatic fetch will be. */
async function nextDue(): Promise<string | null> {
  const { rows } = await (await getDb()).query<{ next: Date | null }>("select min(next_poll_at) as next from feeds where enabled");
  return rows[0]?.next ? new Date(rows[0].next).toISOString() : null;
}

/** When a refresh was asked of the worker and not yet taken, if one was. */
async function requested(): Promise<string | null> {
  const { rows } = await (await getDb()).query<{ value: { at?: string } }>("select value from app_settings where key = 'refresh_request'");
  return rows[0] ? (rows[0].value?.at ?? new Date().toISOString()) : null;
}

/** What the button shows while a run is starting. */
const startingState = (at: string): State => ({ status: "running", step: "sources", startedAt: at, updatedAt: new Date().toISOString(), totals: { posts: 0, episodes: 0, trades: 0, read: 0, signals: 0, calls: 0, priced: 0, xCost: 0, claudeCost: 0 }, notes: [], starting: true });

const running = (state: State | null) => state?.status === "running" && Date.now() - new Date(state.updatedAt).getTime() < STALE_MS;

/**
 * Hosted, the app cannot start the worker itself: an always-on worker (`npm run worker`) runs
 * beside it, and the app only leaves it a request. Set REFRESH_RUNNER=worker there.
 */
const viaWorker = () => process.env.REFRESH_RUNNER === "worker";

/** The repository root: where the worker's command line lives. Only looked for when running locally. */
function root(): string | null {
  const cwd = /* turbopackIgnore: true */ process.cwd();
  for (const dir of [cwd, path.resolve(/* turbopackIgnore: true */ cwd, ".."), path.resolve(/* turbopackIgnore: true */ cwd, "../..")]) {
    if (existsSync(path.join(/* turbopackIgnore: true */ dir, "apps/worker/src/cli.ts"))) return dir;
  }
  return null;
}

/** Where the last refresh stands, whether automatic refresh is on, and when a feed is next due. */
export async function GET() {
  const [stored, auto, next, v, asked] = await Promise.all([read(), readAuto(), nextDue(), viewer(), viaWorker() ? requested() : Promise.resolve(null)]);
  // A refresh asked for but not yet picked up by the worker already counts as running.
  const full = asked && !running(stored) ? startingState(asked) : stored;
  // What the run cost and what went wrong in it are the admin's to see; everyone else gets progress.
  const totals = full?.totals as Record<string, number> | undefined;
  const state = full && !isAdmin(v) ? { ...full, notes: [], totals: totals ? { ...totals, xCost: 0, claudeCost: 0 } : totals } : full;
  // Fetching spends on paid APIs, so only the admin's app starts it; everyone sees the result.
  return Response.json({ state, running: running(state), auto, nextDue: next, canRefresh: isAdmin(v) });
}

/**
 * Start one refresh. By hand (no body) it fetches every source now. With `{ due: true }`, sent by
 * the app's automatic schedule, it fetches only feeds whose own interval has passed, and starts
 * nothing at all when none has: the per-feed interval, not the app, decides how often a paid
 * source is read. `{ auto: boolean }` turns the automatic schedule on or off.
 *
 * The work is done by the worker's own `refresh` command in a separate process, so it obeys the
 * same spend limits and survives this request ending. Only one runs at a time.
 */
export async function POST(request: Request) {
  const { deny } = await admin();
  if (deny) return deny;
  const body = (await request.json().catch(() => ({}))) as { due?: boolean; auto?: boolean };
  if (typeof body.auto === "boolean") {
    await (await getDb()).query(
      `insert into app_settings (key, value, updated_at) values ('refresh_auto', $1::jsonb, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify({ on: body.auto })],
    );
    return Response.json({ auto: body.auto });
  }
  const state = await read();
  if (running(state)) return Response.json({ state, running: true });
  const due = body.due === true;
  if (viaWorker()) {
    // The worker keeps to each source's schedule on its own; the app only passes on a request by hand.
    if (due) return Response.json({ state, running: false, skipped: "worker", nextDue: await nextDue() });
    await (await getDb()).query(
      `insert into app_settings (key, value, updated_at) values ('refresh_request', $1::jsonb, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify({ at: new Date().toISOString() })],
    );
    return Response.json({ state: startingState(new Date().toISOString()), running: true });
  }
  if (due) {
    if (!(await readAuto())) return Response.json({ state, running: false, skipped: "off" });
    const next = await nextDue();
    if (!next || new Date(next).getTime() > Date.now()) return Response.json({ state, running: false, skipped: "nothing due", nextDue: next });
  }
  const dir = root();
  if (!dir) return Response.json({ error: "Refresh needs the worker, which is not available on this deployment." }, { status: 501 });
  const now = new Date().toISOString();
  // Written here as well, so the button shows progress before the worker has started up.
  const starting = { status: "running", step: "sources", startedAt: now, updatedAt: now, totals: { posts: 0, episodes: 0, trades: 0, read: 0, signals: 0, calls: 0, priced: 0, xCost: 0, claudeCost: 0 }, notes: [], starting: true, ...(due ? { auto: true } : {}) };
  const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "-s", "cli", "--", "refresh", ...(due ? ["--due"] : [])], { cwd: dir, detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return Response.json({ state: starting, running: true });
}
