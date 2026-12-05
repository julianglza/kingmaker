import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { authEnabled, SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/config";

/**
 * Keeps the sign-in session fresh: an expired access token is renewed here, before the page reads
 * it, and the new cookies go out with the response. Does nothing when sign-in is not set up.
 */
export async function proxy(request: NextRequest) {
  if (!authEnabled) return NextResponse.next();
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
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  // Pages and API routes; not static files, images or the icons.
  matcher: ["/((?!_next/static|_next/image|brand/|icon.svg|apple-icon.png|favicon.ico).*)"],
};
