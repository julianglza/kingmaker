import { SourceLine } from "@/components/attribution";
import { Suspense } from "react";
import { PageHeader, PageSkeleton } from "@/components/ui";
import { myCatalog, sourceManager } from "@/lib/sources";
import { canSave, isAdmin, ownerOf, viewer } from "@/lib/viewer";
import { AddFeed } from "./controls";
import { Manager } from "./manage";
import { MySources } from "./mine";
import { SourceTabs } from "./tabs";

export const metadata = { title: "Sources" };

/** What this person's feed is built from, and their switches for it. */
async function Mine() {
  const v = await viewer();
  return <MySources data={await myCatalog(ownerOf(v))} canSave={canSave(v)} now={Date.now()} />;
}

/** Which feeds are read and which sources are muted for everyone: the admin's, since it decides the feed and the spend. */
async function Manage() {
  return <Manager data={await sourceManager()} now={Date.now()} addForm={<AddFeed />} />;
}

async function Views() {
  const admin = isAdmin(await viewer());
  return (
    <SourceTabs
      mine={
        <Suspense fallback={<PageSkeleton chart={0} rows={8} />}>
          <Mine />
        </Suspense>
      }
      manage={
        admin ? (
          <Suspense fallback={<PageSkeleton chart={0} rows={8} />}>
            <Manage />
          </Suspense>
        ) : null
      }
    />
  );
}

export default function SourcesPage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Sources" />
      <Suspense fallback={<PageSkeleton chart={0} rows={8} />}>
        <Views />
      </Suspense>
      {/* The returns on the board are worked out from CoinGecko prices. */}
      <SourceLine className="mt-3" />
    </div>
  );
}
