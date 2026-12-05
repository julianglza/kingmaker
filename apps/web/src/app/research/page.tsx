import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { Briefs } from "./brief";
import { Chat } from "./chat";

export const metadata = { title: "Research" };

/** The brief and the agent side by side: read what happened, then ask about it. */
export default function ResearchPage() {
  return (
    <div className="grid gap-2.5 lg:h-[calc(100vh-28px)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-h-0 max-lg:max-h-[70vh]">
        <Suspense fallback={<section className="panel h-full"><Skeleton rows={6} height={40} /></section>}>
          <Briefs />
        </Suspense>
      </div>
      <div className="min-h-0 max-lg:h-[80vh]">
        <Chat />
      </div>
    </div>
  );
}
