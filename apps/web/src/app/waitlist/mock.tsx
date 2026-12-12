/**
 * The dashboard preview on the waitlist page: the app's own Home, with real data (see previewData),
 * framed like a screen, cut short and fading out where the page ends.
 */
import { PreviewSpace, RealDashboard } from "./real";

export function DashboardFrame({ data }: { data: Record<string, unknown> | null }) {
  return (
    <div className="relative">
      <div className="relative overflow-hidden rounded-[16px] border border-line-strong bg-bg shadow-[0_-20px_80px_-20px_rgba(124,106,236,0.35),0_50px_140px_-40px_rgba(0,0,0,0.95)] md:rounded-[22px]">
        {data ? <RealDashboard data={data} /> : <PreviewSpace />}
      </div>
      {/* The fade is solid: it darkens the preview, border included, into the page instead of letting
          the market behind it show through. */}
      <div aria-hidden className="pointer-events-none absolute -inset-px" style={{ background: "linear-gradient(to bottom, transparent 62%, var(--color-bg) 100%)" }} />
    </div>
  );
}
