import { turnAway, userMayEnter } from "@/lib/door";
import { tooMany } from "@/lib/rate";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Asked by the sign-in sheet right after a wallet signs in: a wallet cannot be checked before it
 * signs. Someone who may not come in yet is signed out again, and the account the sign-in made is
 * removed.
 */
export async function POST(request: Request) {
  const slow = tooMany(request, "door-after", 20, 10 * 60_000);
  if (slow) return slow;
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub || claims.role !== "authenticated") return Response.json({ allowed: false });
  const email = typeof claims.email === "string" && claims.email ? claims.email : null;
  if (await userMayEnter(claims.sub, email)) return Response.json({ allowed: true });
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  await turnAway(claims.sub, email);
  return Response.json({ allowed: false });
}
