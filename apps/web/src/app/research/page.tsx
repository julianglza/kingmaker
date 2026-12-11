import { Suspense } from "react";
import { heldCoins, latestHoldingsBrief } from "@/lib/brief-holdings";
import { query } from "@/lib/db";
import { latestBriefs } from "@/lib/queries";
import { suggestionsFrom } from "@/lib/research";
import { questionAllowance } from "@/lib/ai-limits";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { Briefs } from "./brief";
import { ResearchShell } from "./shell";

export const metadata = { title: "Research" };

/**
 * The brief and the agent together: read what happened, then ask about it. On large screens the
 * brief is the main column and the chat a resizable panel beside it; on phones they are two tabs.
 */
export default function ResearchPage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  // Everything here is per request (who is looking, today's brief), so it streams in behind a
  // skeleton of the same layout instead of blocking the page.
  return (
    <Suspense fallback={<FrontSkeleton />}>
      <Research searchParams={searchParams} />
    </Suspense>
  );
}

async function Research({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const [{ day }, v, briefs] = await Promise.all([searchParams, viewer(), latestBriefs(14)]);
  const saver = canSave(v);
  const owner = ownerOf(v);
  const [wallets, holdings, allowance, held] = saver
    ? await Promise.all([
        query<{ n: number }>(`select count(*)::int as n from wallets where user_id is not distinct from $1 and network in ('solana', 'ethereum')`, [owner]),
        latestHoldingsBrief(owner),
        questionAllowance(v),
        heldCoins(owner),
      ])
    : [[{ n: 0 }], null, null, [] as string[]];
  const hasWallet = (wallets[0]?.n ?? 0) > 0;
  const today = briefs[0]?.data ?? null;
  return (
    <ResearchShell
      canAsk={saver}
      allowance={allowance && allowance.limit !== null ? { left: allowance.left ?? 0, limit: allowance.limit } : null}
      suggestions={suggestionsFrom(today, hasWallet)}
      brief={<Briefs briefs={briefs} day={day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null} holdings={{ initial: holdings?.brief ?? null, hasWallet, canSave: saver }} held={hasWallet ? held : []} />}
    />
  );
}

/**
 * What shows while the brief loads: the same shapes as the front page (header, headline, points,
 * the pulse beside them, a row of story cards) so the content settles into place instead of jumping.
 */
function FrontSkeleton() {
  const bar = (w: string, h = "h-3") => <span className={`skeleton block rounded-md ${h}`} style={{ width: w }} />;
  return (
    <div className="flex flex-col gap-2.5 lg:h-[calc(100vh-28px)] lg:flex-row lg:gap-0">
      <section className="panel min-w-0 overflow-hidden @container lg:flex-1">
        <div className="flex h-11 items-center justify-between border-b border-line px-5 @[640px]:px-7">
          {bar("120px")}
          {bar("88px")}
        </div>
        <div className="px-5 pt-6 @[640px]:px-7">
          <div className="grid gap-x-10 gap-y-6 @[940px]:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex flex-col gap-3">
              {bar("78%", "h-8")}
              {bar("56%", "h-8")}
              <div className="mt-4 flex flex-col gap-3">
                {bar("88%", "h-4")}
                {bar("80%", "h-4")}
                {bar("84%", "h-4")}
              </div>
              <span className="skeleton mt-4 block h-16 rounded-xl" />
            </div>
            <span className="skeleton block h-64 rounded-2xl" />
          </div>
          <div className="mt-10 grid gap-3 @[640px]:grid-cols-2">
            <span className="skeleton block h-56 rounded-2xl" />
            <span className="skeleton block h-56 rounded-2xl" />
          </div>
        </div>
      </section>
      <span className="hidden w-2.5 lg:block" />
      <section className="panel hidden w-[440px] shrink-0 lg:block" />
    </div>
  );
}
