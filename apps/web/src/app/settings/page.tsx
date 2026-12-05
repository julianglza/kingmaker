import { Suspense } from "react";
import { SignInCard, WaitlistCard } from "@/components/account/gate";
import { PageHeader, Skeleton } from "@/components/ui";
import { members } from "@/lib/account";
import { canSave, isAdmin, viewer } from "@/lib/viewer";
import { Events, Rules } from "./alerts";
import { People } from "./people";
import { Spend } from "./spend";

export const metadata = { title: "Settings" };

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="mb-7">
      <h2 className="mb-2.5 flex items-baseline gap-2 text-[12.5px] font-medium text-muted">
        {title}
        {note ? <span className="text-[11px] font-normal text-faint">{note}</span> : null}
      </h2>
      {children}
    </section>
  );
}

async function PeopleList() {
  return <People rows={await members()} />;
}

async function Body() {
  const v = await viewer();
  if (v.kind === "guest") return <SignInCard title="Your alerts live here" body="Sign in to get told when a source makes a call, a price crosses a level, or a call resolves." />;
  if (!canSave(v)) return <WaitlistCard />;
  return (
    <>
      <Section title="Alerts">
        <div className="grid items-start gap-2.5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Suspense fallback={<Skeleton rows={1} height={200} />}>
            <Rules />
          </Suspense>
          <Suspense fallback={<Skeleton rows={1} height={200} />}>
            <Events />
          </Suspense>
        </div>
      </Section>
      {isAdmin(v) ? (
        <Section title="Limits" note="Admin">
          <Suspense fallback={<Skeleton rows={1} height={130} />}>
            <Spend />
          </Suspense>
        </Section>
      ) : null}
      {v.kind === "user" && v.admin ? (
        <Section title="People" note="Admin">
          <Suspense fallback={<Skeleton rows={1} height={130} />}>
            <PeopleList />
          </Suspense>
        </Section>
      ) : null}
    </>
  );
}

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Settings" />
      <Suspense fallback={<Skeleton rows={1} height={240} />}>
        <Body />
      </Suspense>
    </div>
  );
}
