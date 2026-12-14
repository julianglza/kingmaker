/**
 * The dashboard preview on the waitlist page: the app's own Home, drawn from a fixed snapshot of
 * real data (snapshot.json), framed like a screen, cut short and fading out where the page ends.
 *
 * The snapshot is a capture of the module data on one day, cut down to a few shows and tracked
 * wallets and to calls that are in profit: an example of the screen, not a live view. It holds no
 * posts from X, and its pictures are copies kept with the app (public/preview), so it does not
 * change when a source does.
 */
import { RealDashboard, type Snapshot } from "./real";
import snapshot from "./snapshot.json";

export function DashboardFrame() {
  return (
    <div className="relative">
      <div className="relative overflow-hidden rounded-[16px] border border-line-strong bg-bg shadow-[0_-20px_80px_-20px_rgba(124,106,236,0.35),0_50px_140px_-40px_rgba(0,0,0,0.95)] md:rounded-[22px]">
        <RealDashboard snapshot={snapshot as Snapshot} />
      </div>
      {/* The fade is solid: it darkens the preview, border included, into the page instead of letting
          the market behind it show through. */}
      <div aria-hidden className="pointer-events-none absolute -inset-px" style={{ background: "linear-gradient(to bottom, transparent 62%, var(--color-bg) 100%)" }} />
    </div>
  );
}
