import { NextResponse } from "next/server";
import { turnAway, userMayEnter } from "@/lib/door";
import { authEnabled } from "@/lib/supabase/config";
import { safeNext } from "@/lib/redirects";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Where Google (and an email's sign-in link) send people back. The one-time code in the address is
 * swapped for a session, set as cookies, and they land on the page they started from. While the app
 * is invite-only, someone who may not come in yet is signed out, put on the waitlist and shown so.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const next = safeNext(url.searchParams.get("next"), url.origin);
  const code = url.searchParams.get("code");
  if (authEnabled && code) {
    const supabase = await supabaseServer();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      if (await userMayEnter(data.user.id, data.user.email ?? null)) return NextResponse.redirect(new URL(next, url.origin));
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      await turnAway(data.user.id, data.user.email ?? null);
      return NextResponse.redirect(new URL("/waitlist?signin=waitlist", url.origin));
    }
  }
  const failed = new URL(next, url.origin);
  failed.searchParams.set("signin", "failed");
  return NextResponse.redirect(failed);
}
