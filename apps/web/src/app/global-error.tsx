"use client"; // Error boundaries must be Client Components

/**
 * Replaces the whole document when the root layout itself fails, so it carries its own page and
 * styles: nothing from the app's stylesheet reaches it.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", background: "#000", color: "#f4f4f5", fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif" }}>
        <title>Kingmaker</title>
        <div style={{ maxWidth: 360, padding: 24, textAlign: "center" }}>
          <p style={{ margin: 0, fontSize: 11, color: "#6b6b76" }}>Something went wrong</p>
          <h1 style={{ margin: "8px 0 0", fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>Kingmaker couldn&apos;t load</h1>
          <p style={{ margin: "8px 0 0", fontSize: 14, lineHeight: 1.6, color: "#a0a0ab" }}>It&apos;s on our side, not yours. Trying again usually works.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ marginTop: 20, height: 36, padding: "0 16px", border: 0, borderRadius: 8, background: "#f4f4f5", color: "#000", fontSize: 13, fontWeight: 500, cursor: "pointer" }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
