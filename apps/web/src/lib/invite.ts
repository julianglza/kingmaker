import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * An invite link for while the app is invite-only (see isPrivate): /join/<INVITE_CODE> lets that
 * browser past the waitlist, to look around without an account, and an account made from it is let
 * in at once, up to INVITE_MAX_ACCOUNTS. Changing or removing the code ends the link: browsers that
 * used it go back to the waitlist, accounts already made stay. With no code set there is no link.
 */

/** Holds proof that the browser opened the link: a digest of the code, never the code itself. */
export const INVITE_COOKIE = "km-invite";
export const INVITE_DAYS = 30;

/**
 * A code that is too easy to guess is treated as not set: the link has no limit on attempts, so it
 * needs at least 8 characters, and not digits alone (eight digits can be tried one by one).
 */
const MIN_LENGTH = 8;

function code(): string | null {
  const c = (process.env.INVITE_CODE ?? "").trim();
  return c.length >= MIN_LENGTH && !/^\d+$/.test(c) ? c : null;
}

const digest = (s: string) => createHash("sha256").update(`kingmaker.invite:${s}`).digest();

/** The cookie value for someone who opened the link with the right code; null for a wrong one. */
export function inviteToken(candidate: string): string | null {
  const c = code();
  if (!c) return null;
  const right = digest(c);
  return timingSafeEqual(digest(candidate), right) ? right.toString("hex") : null;
}

/** Whether the browser's cookie is proof of the current code. */
export function holdsInvite(cookie: string | undefined): boolean {
  const c = code();
  if (!c || !cookie || !/^[0-9a-f]{64}$/.test(cookie)) return false;
  return timingSafeEqual(Buffer.from(cookie, "hex"), digest(c));
}

/** How many accounts the link may let in, in all. */
export function inviteCap(): number {
  const n = Number(process.env.INVITE_MAX_ACCOUNTS ?? 50);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 50;
}
