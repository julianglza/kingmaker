import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { cache } from "react";
import { isPrivate } from "./access";
import { ensureProfile, type Profile } from "./account";
import { shortAddress } from "./identity";
import { holdsInvite, INVITE_COOKIE } from "./invite";
import { authEnabled } from "./supabase/config";
import { supabaseServer } from "./supabase/server";

/**
 * Who is looking at the page.
 * - local: sign-in is not set up; one person runs the app and owns everything (rows with no user).
 * - guest: sign-in is set up and nobody is signed in. They can look around; nothing is saved.
 * - user: signed in. `active` is false while they wait on the waitlist.
 *
 * `previewing`: the admin has chosen to see the app as a member does. Everything then treats them
 * as a member (pages, actions, limits), so what they see is what a member gets; only the switch
 * back checks who they really are (see canPreview).
 */
export type Viewer =
  | { kind: "local"; previewing: boolean }
  | { kind: "guest" }
  | { kind: "user"; id: string; email: string | null; profile: Profile; admin: boolean; active: boolean; previewing: boolean };

const GUEST: Viewer = { kind: "guest" };

/** The cookie that holds the admin's "view as a member" choice. */
export const VIEW_COOKIE = "km-view";

async function previewingMember(): Promise<boolean> {
  return (await cookies()).get(VIEW_COOKIE)?.value === "member";
}

/** Matches no row: a guest reads defaults, never someone's data. */
const NOBODY = "00000000-0000-0000-0000-000000000000";

export const viewer = cache(async (): Promise<Viewer> => {
  if (!authEnabled) return { kind: "local", previewing: await previewingMember() };
  // Who is signed in is known only per request. Said up front, so the token check (which reads the
  // clock) is never attempted while a page is being prerendered.
  await connection();
  const supabase = await supabaseServer();
  // The token is verified, not just decoded: by signature where the project signs with its own
  // keys, otherwise by asking Supabase.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub || claims.role !== "authenticated") return GUEST;
  // A session can outlive its account for a while: deleted on one device, still signed in on
  // another. There is no user left to make a profile for, so that visitor is a guest.
  // Signing in from a browser that opened the invite link lets the account in while the app is invite-only.
  const viaLink = isPrivate() && holdsInvite((await cookies()).get(INVITE_COOKIE)?.value);
  const profile = await ensureProfile(claims, viaLink).catch((err: unknown) => {
    if ((err as { code?: string } | null)?.code === "23503") return null;
    throw err;
  });
  if (!profile) return GUEST;
  const previewing = profile.role === "admin" && (await previewingMember());
  return {
    kind: "user",
    id: claims.sub,
    email: typeof claims.email === "string" && claims.email ? claims.email : null,
    profile,
    admin: profile.role === "admin" && !previewing,
    active: profile.access === "active",
    previewing,
  };
});

/** The user_id a query should match: null for the local owner, nobody for a guest. */
export function ownerOf(v: Viewer): string | null {
  return v.kind === "user" ? v.id : v.kind === "local" ? null : NOBODY;
}

/** May save their own things: the local owner, or a signed-in person who has been let in. */
export const canSave = (v: Viewer) => v.kind === "local" || (v.kind === "user" && v.active);

/** Runs the install: sources, spend limits, fetching. False while the admin is viewing as a member. */
export const isAdmin = (v: Viewer) => (v.kind === "local" && !v.previewing) || (v.kind === "user" && v.admin);

/** Really the admin, whatever they are viewing as: may switch between the admin's and a member's view. */
export const canPreview = (v: Viewer) => v.kind === "local" || (v.kind === "user" && v.profile.role === "admin");

/** For API routes: the viewer when they may save, otherwise the response to send instead. */
export async function writer(guestMessage = "Sign in to save this."): Promise<{ v: Viewer; deny?: undefined } | { v?: undefined; deny: Response }> {
  const v = await viewer();
  if (canSave(v)) return { v };
  const message = v.kind === "guest" ? guestMessage : "Your account is not active yet.";
  return { deny: Response.json({ error: message }, { status: v.kind === "guest" ? 401 : 403 }) };
}

/** For API routes and actions that change the install. */
export async function admin(): Promise<{ v: Viewer; deny?: undefined } | { v?: undefined; deny: Response }> {
  const v = await viewer();
  return isAdmin(v) ? { v } : { deny: Response.json({ error: "Only the admin can change this." }, { status: 403 }) };
}

/** What the browser is told about the viewer. */
export interface ViewerSummary {
  kind: Viewer["kind"];
  admin: boolean;
  canSave: boolean;
  name: string | null;
  handle: string | null;
  /** How they signed in, shown under the name: an email, or a shortened wallet address. */
  identity: string | null;
  avatarUrl: string | null;
  seed: string;
  onboarded: boolean;
  waitlisted: boolean;
  /** Viewing the app as a member does, though really the admin. */
  previewing: boolean;
  /** Really the admin: may switch between the two views. */
  canPreview: boolean;
}

export function summarize(v: Viewer): ViewerSummary {
  if (v.kind !== "user") {
    const previewing = v.kind === "local" && v.previewing;
    return { kind: v.kind, admin: isAdmin(v), canSave: v.kind === "local", name: null, handle: null, identity: null, avatarUrl: null, seed: v.kind, onboarded: true, waitlisted: false, previewing, canPreview: canPreview(v) };
  }
  return {
    kind: "user",
    admin: v.admin,
    previewing: v.previewing,
    canPreview: canPreview(v),
    canSave: v.active,
    name: v.profile.displayName,
    handle: v.profile.handle,
    identity: v.email ?? (v.profile.seed !== v.id ? shortAddress(v.profile.seed) : null),
    avatarUrl: v.profile.avatarUrl,
    seed: v.profile.seed,
    onboarded: v.profile.onboardedAt !== null,
    waitlisted: !v.active,
  };
}
