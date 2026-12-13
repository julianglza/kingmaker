import { Suspense } from "react";
import { SourceLine } from "@/components/attribution";
import { Dashboard } from "@/components/home/dashboard";
import { readHome } from "@/lib/account";
import { ownerOf, viewer } from "@/lib/viewer";

async function Home() {
  const v = await viewer();
  const initial = await readHome(ownerOf(v), v.kind === "guest");
  const account = v.kind === "user" ? (v.active ? v.id : "waitlist") : v.kind;
  // Keyed by account: signing in or out starts the grid fresh from that person's saved layout.
  return (
    <>
      <Dashboard key={account} initial={initial} account={account} />
      {/* The sidebar's credit is hidden on phones and when collapsed; this one is always under the prices. */}
      <SourceLine className="mt-3" />
    </>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="skeleton h-[78vh] w-full" />}>
      <Home />
    </Suspense>
  );
}
