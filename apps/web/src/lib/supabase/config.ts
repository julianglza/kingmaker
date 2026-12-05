/**
 * Supabase Auth is optional. With both values set, people sign in and each has their own home,
 * watchlist, wallet and alerts. Without them the app runs for one person with no sign-in, on any
 * Postgres or the embedded one, as before.
 */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
export const authEnabled = SUPABASE_URL !== "" && SUPABASE_KEY !== "";
