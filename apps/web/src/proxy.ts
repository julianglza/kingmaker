import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isPrivate, OPEN_PATHS, pathIn, WAITING_PATHS } from "@/lib/access";
import { getDb } from "@/lib/db";
import { holdsInvite, INVITE_COOKIE } from "@/lib/invite";
import { authEnabled, SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/config";

/** Whether a signed-in person may use the app, kept briefly so each page does not ask the database again. */
const LET_IN_MS = 30_000;
const letInCache = new Map<string, { ok: boolean; until: number }>();

async function letIn(userId: string): Promise<boolean> {
  const now = Date.now();
  const known = letInCache.get(userId);
  if (known && known.until > now) return known.ok;
  const { rows } = await (await getDb()).query<{ ok: boolean }>(
    `select (role = 'admin' or access = 'active') as ok from profiles where user_id = $1`,
    [userId],
  );
  // No profile yet: someone signing in for the first time, whose profile the waitlist page creates.
  const ok = rows[0]?.ok === true;
  letInCache.set(userId, { ok, until: now + LET_IN_MS });
  if (letInCache.size > 5_000) for (const [k, v] of letInCache) if (v.until < now) letInCache.delete(k);
  return ok;
}

/**
 * Keeps the sign-in session fresh: an expired access token is renewed here, before the page reads
 * it, and the new cookies go out with the response. Does nothing when sign-in is not set up.
 *
 * Before launch (see isPrivate), it is also the gate: anyone who is not the admin, let in or
 * holding the invite link is sent to the waitlist page, and the data endpoints answer them with a refusal.
 */
export async function proxy(request: NextRequest) {
  if (!authEnabled) {
    // Without sign-in the one person running the app owns everything. That is right on their own
    // machine and wrong on a public address, where a missing setting would hand every visitor the
    // admin's controls: there the app refuses to serve until sign-in is set up or this is allowed.
    if (process.env.VERCEL === "1" && process.env.ALLOW_NO_SIGN_IN !== "1") {
      return new NextResponse("Sign-in is not configured for this deployment.", { status: 503 });
    }
    return NextResponse.next();
  }
  let response = NextResponse.next({ request });
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list) {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });
  const { data } = await supabase.auth.getClaims();
  if (!isPrivate()) return response;

  const path = request.nextUrl.pathname;
  if (pathIn(path, OPEN_PATHS)) return response;
  // Opened the invite link: in as a visitor, and an account made from this browser is let in (see ensureProfile).
  if (holdsInvite(request.cookies.get(INVITE_COOKIE)?.value)) return response;
  const claims = data?.claims;
  const userId = claims?.sub && claims.role === "authenticated" ? claims.sub : null;
  if (userId && pathIn(path, WAITING_PATHS)) return response;
  if (userId && (await letIn(userId).catch(() => false))) return response;

  if (path.startsWith("/api/")) {
    return NextResponse.json({ error: "Kingmaker isn't open yet." }, { status: 401 });
  }
  const to = request.nextUrl.clone();
  to.pathname = "/waitlist";
  // Only the sign-in notes travel along: one did not finish, or a wallet app opened the page to sign in.
  const note = request.nextUrl.searchParams.get("signin");
  to.search = note === "failed" || note === "wallet" || note === "waitlist" ? `?signin=${note}` : "";
  const redirect = NextResponse.redirect(to);
  // A renewed session still has to reach the browser.
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  return redirect;
}

export const config = {
  // Pages and API routes; not static files, images or the icons.
  matcher: ["/((?!_next/static|_next/image|brand/|preview/|icon.svg|apple-icon.png|favicon.ico).*)"],
};
