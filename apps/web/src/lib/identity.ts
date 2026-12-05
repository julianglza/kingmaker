/** Names, handles and avatars: rules shared by the browser and the server. */

export const HANDLE = /^[a-z0-9_]{3,20}$/;

const RESERVED = new Set([
  "admin", "administrator", "api", "app", "asset", "auth", "coin", "help", "kingmaker", "markets",
  "me", "mod", "moderator", "official", "privacy", "profile", "research", "root", "settings",
  "signin", "source", "sources", "support", "system", "team", "terms",
]);

/** Why a handle cannot be used, or null when it can (availability is checked by the server). */
export function handleProblem(handle: string): string | null {
  if (handle.length < 3) return "At least 3 characters";
  if (handle.length > 20) return "At most 20 characters";
  if (!HANDLE.test(handle)) return "Letters, numbers and underscores only";
  if (RESERVED.has(handle)) return "That handle is reserved";
  return null;
}

/** A first suggestion for a handle, from a name, an email or an address. */
export function suggestHandle(seed: string): string {
  const base = seed
    .split("@")[0]!
    .normalize("NFKD")
    .replace(/[^\w]/g, "")
    .toLowerCase()
    .slice(0, 16);
  return base.length >= 3 ? base : `trader_${base}`.slice(0, 16);
}

export const isEvmAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value);

/** 7xKX…aB3d */
export const shortAddress = (address: string) => (address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address);

/** A stable pair of colours for an avatar with no photo, picked from any id or address. */
export function avatarGradient(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const a = Math.abs(h) % 360;
  const b = (a + 40 + (Math.abs(h >> 9) % 80)) % 360;
  return `linear-gradient(140deg, oklch(0.78 0.13 ${a}) 0%, oklch(0.52 0.17 ${b}) 100%)`;
}

export type Chain = "solana" | "ethereum";
export const CHAIN_LABEL: Record<Chain, string> = { solana: "Solana", ethereum: "EVM" };
