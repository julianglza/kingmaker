"use client";

import { useEffect, useState } from "react";
import { Tabs } from "@/components/segmented";
import { CapitalView } from "./views/capital";
import { CoinsView } from "./views/coins";
import { DerivativesView } from "./views/derivatives";
import { OverviewView } from "./views/overview";
import { SectorsView } from "./views/sectors";

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "coins", label: "Coins" },
  { value: "sectors", label: "Sectors" },
  { value: "derivatives", label: "Derivatives" },
  { value: "capital", label: "Capital" },
] as const;

type Tab = (typeof TABS)[number]["value"];

/** Links written for earlier layouts of this page still land in the right place. */
const OLD_TABS: Record<string, Tab> = {
  market: "overview",
  positioning: "derivatives",
  stablecoins: "capital",
  treasuries: "capital",
  rwa: "capital",
  onchain: "coins",
};

/**
 * Markets: an Overview to read first, a Coins screener, Sectors, Derivatives, and Capital (stablecoins,
 * tokenized assets and corporate treasuries). The tab is kept in the address.
 */
export function Markets() {
  const [tab, setTab] = useState<Tab>("overview");
  const [universe, setUniverse] = useState<string | undefined>(undefined);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("tab") ?? "";
    const view = params.get("view");
    const next = (fromUrl === "positioning" && view === "derivatives" ? "derivatives" : OLD_TABS[fromUrl]) ?? (TABS.some((t) => t.value === fromUrl) ? (fromUrl as Tab) : null);
    if (!next) return;
    if (fromUrl === "onchain") setUniverse(view === "tokenized" ? undefined : "pools");
    setTab(fromUrl === "onchain" && view === "tokenized" ? "capital" : next);
  }, []);

  function choose(next: Tab) {
    setTab(next);
    window.history.replaceState(null, "", next === "overview" ? "/markets" : `/markets?tab=${next}`);
    window.scrollTo({ top: 0 });
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line">
        <h1 className="pb-1 text-[20px] font-semibold tracking-[-0.02em]">Markets</h1>
        <Tabs options={[...TABS]} value={tab} onChange={choose} />
      </div>
      <div key={tab} className="settle">
        {tab === "overview" ? (
          <OverviewView onOpen={choose} />
        ) : tab === "coins" ? (
          <CoinsView initial={universe} />
        ) : tab === "sectors" ? (
          <SectorsView />
        ) : tab === "derivatives" ? (
          <DerivativesView />
        ) : (
          <CapitalView />
        )}
      </div>
    </>
  );
}
