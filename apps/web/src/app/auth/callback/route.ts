import { NextResponse } from "next/server";
import { authEnabled } from "@/lib/supabase/config";
import { supabaseServer } from "@/lib/supabase/server";

/** Only paths on this site, never another origin (`//evil.com` included). */
const safeNext = (next: string | null) => (next && next.startsWith("/") && !next.startsWith("//") ? next : "/");

/**
 * Where Google (and an email's sign-in link) send people back. The one-time code in the address is
 * swapped for a session, set as cookies, and they land on the page they started from.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const next = safeNext(url.searchParams.get("next"));
  const code = url.searchParams.get("code");
  if (authEnabled && code) {
    const supabase = await supabaseServer();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, url.origin));
  }
  const failed = new URL(next, url.origin);
  failed.searchParams.set("signin", "failed");
  return NextResponse.redirect(failed);
}
