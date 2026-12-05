import { Suspense } from "react";
import { Dashboard } from "@/components/home/dashboard";
import { query } from "@/lib/db";
import type { HomeState } from "@/lib/types";

async function Home() {
  const rows = await query<{ value: HomeState }>(`select value from app_settings where key = 'home2'`);
  return <Dashboard initial={rows[0]?.value ?? null} />;
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="skeleton h-[78vh] w-full" />}>
      <Home />
    </Suspense>
  );
}
