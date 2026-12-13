import "server-only";
import { authEnabled, SUPABASE_KEY, SUPABASE_URL } from "./config";

/** The optional ways to sign in that the Supabase project has switched on. */
export interface SignInOptions {
  google: boolean;
}

const KEEP_MS = 5 * 60_000;
const RETRY_MS = 30_000;
let known: { value: SignInOptions; until: number } | undefined;

/**
 * Asks Supabase which sign-in providers are on, so the app only offers the ones that work: a
 * provider that is off answers with a bare error page, which is a dead end for the person who
 * pressed the button. The answer is kept for a few minutes. When it cannot be read, the last one
 * stands, and with none the provider is left out.
 */
export async function signInOptions(): Promise<SignInOptions> {
  if (!authEnabled) return { google: false };
  const now = Date.now();
  if (known && known.until > now) return known.value;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_KEY }, cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error(`settings ${res.status}`);
    const body = (await res.json()) as { external?: Record<string, unknown> };
    known = { value: { google: body.external?.google === true }, until: now + KEEP_MS };
  } catch {
    known = { value: known?.value ?? { google: false }, until: now + RETRY_MS };
  }
  return known.value;
}
