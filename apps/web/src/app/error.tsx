"use client"; // Error boundaries must be Client Components

import Link from "next/link";
import { useEffect } from "react";

/**
 * Shown in place of a page that failed to load: what happened in plain words, a way to try again,
 * and a way out. The reference is the server's own id for the failure, for matching it in the logs.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <div className="rise grid min-h-[60vh] place-items-center px-6 text-center">
      <div className="max-w-sm">
        <p className="label">Something went wrong</p>
        <h1 className="mt-2 text-[22px] font-semibold tracking-[-0.02em]">This page couldn&apos;t load</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">It&apos;s on our side, not yours. Trying again usually works.</p>
        <div className="mt-5 flex items-center justify-center gap-2">
          <button type="button" onClick={() => retry()} className="tap h-9 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90">
            Try again
          </button>
          <Link href="/" className="tap flex h-9 items-center rounded-lg border border-line px-4 text-[13px] text-muted hover:text-fg">
            Go home
          </Link>
        </div>
        {digest ? <p className="num mt-5 text-[11px] text-faint">Reference {digest}</p> : null}
      </div>
    </div>
  );
}
