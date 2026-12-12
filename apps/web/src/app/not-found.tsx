import Link from "next/link";

export const metadata = { title: "Not found" };

/** A page, coin or person that does not exist (or no longer does). */
export default function NotFound() {
  return (
    <div className="rise grid min-h-[60vh] place-items-center px-6 text-center">
      <div className="max-w-sm">
        <p className="num text-[13px] text-faint">404</p>
        <h1 className="mt-2 text-[22px] font-semibold tracking-[-0.02em]">Nothing here</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">This page doesn&apos;t exist, or what it showed was removed.</p>
        <div className="mt-5 flex items-center justify-center gap-2">
          <Link href="/" className="tap flex h-9 items-center rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90">
            Go home
          </Link>
          <Link href="/markets" className="tap flex h-9 items-center rounded-lg border border-line px-4 text-[13px] text-muted hover:text-fg">
            Markets
          </Link>
        </div>
      </div>
    </div>
  );
}
