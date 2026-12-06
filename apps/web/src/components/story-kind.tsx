/** The mark for a brief story: a fork for a split, an arrow for a consensus, a burst for a theme. */
export function StoryKindIcon({ kind, lean, size = 14 }: { kind: "split" | "consensus" | "theme"; lean: "long" | "short" | null; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      {kind === "split" ? (
        <>
          <path d="M3 8h3l4-4.5h3M11 3.5h2v2" stroke="var(--up)" />
          <path d="M6 8l4 4.5h3M11 12.5h2v-2" stroke="var(--down)" />
        </>
      ) : kind === "consensus" ? (
        <path d={lean === "short" ? "M3 4l10 8M13 8.5V12H9.5" : "M3 12l10-8M9.5 4H13v3.5"} stroke={lean === "short" ? "var(--down)" : "var(--up)"} />
      ) : (
        <path d="M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3M4.2 4.2l1.6 1.6M10.2 10.2l1.6 1.6M11.8 4.2l-1.6 1.6M5.8 10.2l-1.6 1.6" stroke="var(--accent)" />
      )}
    </svg>
  );
}
