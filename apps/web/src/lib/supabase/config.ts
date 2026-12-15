/**
 * Supabase Auth is optional. With both values set, people sign in and each has their own home,
 * watchlist, wallet and alerts. Without them the app runs for one person with no sign-in, on any
 * Postgres or the embedded one, as before.
 */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
export const authEnabled = SUPABASE_URL !== "" && SUPABASE_KEY !== "";

/**
 * How many digits the sign-in code emailed by Supabase has. It must match the project's "Email OTP
 * Length" (Authentication, Sign In / Providers, Email), which can be 6 to 10; this project sends 8.
 */
export const EMAIL_CODE_LENGTH = (() => {
  const n = Number(process.env.NEXT_PUBLIC_EMAIL_CODE_LENGTH ?? 8);
  return Number.isInteger(n) && n >= 6 && n <= 10 ? n : 8;
})();
