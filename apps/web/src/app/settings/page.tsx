import { Suspense } from "react";
import { redirect } from "next/navigation";
import { PageHeader, Skeleton } from "@/components/ui";
import { members, waitlistEntries } from "@/lib/account";
import { feedbackEntries } from "@/lib/feedback";
import { isAdmin, viewer } from "@/lib/viewer";
import { People, Waitlist } from "./people";
import { Requests } from "./requests";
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
  const [rows, waitlist] = await Promise.all([members(), waitlistEntries()]);
  return (
    <div className="flex flex-col gap-4">
      <People rows={rows} />
      <Waitlist rows={waitlist} />
    </div>
  );
}

async function RequestList() {
  return <Requests rows={await feedbackEntries()} />;
}

/**
 * The admin's settings: what people sent, spend limits and the people who signed up. Alerts are hidden for now: they
 * only show inside the app and are never sent, so they would look broken. Anyone else is sent to
 * their profile.
 */
async function Body() {
  const v = await viewer();
  if (!isAdmin(v)) redirect("/profile");
  return (
    <>
      <Section title="Requests">
        <Suspense fallback={<Skeleton rows={1} height={130} />}>
          <RequestList />
        </Suspense>
      </Section>
      <Section title="Limits">
        <Suspense fallback={<Skeleton rows={1} height={130} />}>
          <Spend />
        </Suspense>
      </Section>
      {v.kind === "user" ? (
        <Section title="People">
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
