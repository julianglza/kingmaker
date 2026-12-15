import "server-only";
import { authEnabled } from "./supabase/config";

/**
 * Before launch: while SIGNUP_MODE is not "open", the app is shown only to the admin and to people
 * who have been let in. Everyone else gets the waitlist page, and the data endpoints refuse them.
 * Without sign-in set up (one person running the app), there is nothing to close.
 */
export const isPrivate = (): boolean => authEnabled && (process.env.SIGNUP_MODE ?? "waitlist").toLowerCase() !== "open";

/**
 * Paths anyone may open before launch: the waitlist itself, sign-in and its front-door check, the
 * invite link, the legal pages, and the picture a shared link shows.
 */
export const OPEN_PATHS = ["/waitlist", "/auth", "/join", "/privacy", "/terms", "/api/waitlist", "/api/door", "/opengraph-image.png"];

/** Paths a signed-in person still waiting may use: setting their own name on the waitlist page. */
export const WAITING_PATHS = ["/api/account"];

export const pathIn = (path: string, list: string[]) => list.some((p) => path === p || path.startsWith(`${p}/`));
