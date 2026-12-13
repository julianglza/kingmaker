import { NextResponse } from "next/server";
import { INVITE_COOKIE, INVITE_DAYS, inviteToken } from "@/lib/invite";

/**
 * The invite link. The right code leaves a cookie that lets this browser past the waitlist and
 * sends it to the app; anything else lands on the waitlist like any other visitor. The code is not
 * kept in the address or passed on to other sites.
 */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const token = inviteToken(code);
  const to = new URL(token ? "/" : "/waitlist", request.url);
  const response = NextResponse.redirect(to);
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  if (token) {
    response.cookies.set(INVITE_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: to.protocol === "https:",
      path: "/",
      maxAge: INVITE_DAYS * 24 * 60 * 60,
    });
  }
  return response;
}
