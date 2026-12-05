import type { Chain } from "@/lib/identity";

/** The Solana or Ethereum mark, small, for wallet rows and chips. */
export function ChainGlyph({ chain, size = 16 }: { chain: Chain; size?: number }) {
  if (chain === "ethereum") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted">
        <path d="M8 1.5L3.8 8.3 8 10.8l4.2-2.5L8 1.5z" fill="currentColor" opacity="0.9" />
        <path d="M8 11.7L3.8 9.2 8 14.5l4.2-5.3L8 11.7z" fill="currentColor" opacity="0.6" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <defs>
        <linearGradient id="sol-glyph" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#9945FF" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <path d="M4.2 10.6h9.3l-1.7 1.9H2.5zM4.2 3.5h9.3l-1.7 1.9H2.5zM11.8 7.05H2.5l1.7 1.9h9.3z" fill="url(#sol-glyph)" />
    </svg>
  );
}
