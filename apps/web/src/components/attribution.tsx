/**
 * Credit for the data on screen, following CoinGecko's attribution guide
 * (brand.coingecko.com/resources/attribution-guide): an approved lead-in, the official logo,
 * unmodified, linked to the source, placed next to the data it covers. Beside a logo the guide's
 * lead-ins are "Data powered by" and "On-chain data provided by". Market and price data is
 * CoinGecko's; on-chain pool data is GeckoTerminal's and is credited to it separately.
 * The logos are the brand kit's own files: the white wordmark on dark, the dark one on light.
 */
const SOURCES = {
  coingecko: {
    lead: "Data powered by",
    name: "CoinGecko",
    href: "https://www.coingecko.com?utm_source=kingmaker&utm_medium=referral",
    dark: "/brand/coingecko-on-dark.svg",
    light: "/brand/coingecko-on-light.svg",
    ratio: 1000 / 219,
  },
  geckoterminal: {
    lead: "On-chain data provided by",
    name: "GeckoTerminal",
    href: "https://www.geckoterminal.com?utm_source=kingmaker&utm_medium=referral",
    dark: "/brand/geckoterminal-on-dark.svg",
    light: "/brand/geckoterminal-on-light.svg",
    ratio: 1002 / 191,
  },
} as const;

export function Attribution({ source = "coingecko", height = 16, className = "" }: { source?: keyof typeof SOURCES; height?: number; className?: string }) {
  const s = SOURCES[source];
  return (
    <a href={s.href} target="_blank" rel="noreferrer" className={`tap inline-flex items-center gap-2 text-[12.5px] text-muted hover:text-fg ${className}`}>
      <span>{s.lead}</span>
      {/* The logo keeps its clear space: nothing sits closer than the gap, and it is never recoloured or stretched. */}
      <picture className="shrink-0">
        <source srcSet={s.light} media="(prefers-color-scheme: light)" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={s.dark} alt={s.name} width={Math.round(height * s.ratio)} height={height} className="block" />
      </picture>
    </a>
  );
}

/**
 * The guide's text credit for anything read through the API, market or on-chain: for places where
 * one answer may draw on both, so a single line covers them.
 */
export function ApiCredit({ className = "" }: { className?: string }) {
  return (
    <span className={`text-[12.5px] text-muted ${className}`}>
      Powered by{" "}
      <a href="https://www.coingecko.com/en/api/?utm_source=kingmaker&utm_medium=referral" target="_blank" rel="noreferrer" className="tap text-fg/80 underline decoration-line underline-offset-2 hover:text-fg">
        CoinGecko API
      </a>
    </span>
  );
}

/** A credit line under a page or panel: the credit on the left, anything else (a method note) after it. */
export function SourceLine({ source = "coingecko", note, className = "" }: { source?: keyof typeof SOURCES; note?: string; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-0.5 ${className}`}>
      <Attribution source={source} />
      {note ? <p className="text-[12.5px] text-faint">{note}</p> : null}
    </div>
  );
}
