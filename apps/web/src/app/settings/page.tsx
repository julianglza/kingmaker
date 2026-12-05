import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui";
import { query } from "@/lib/db";
import { Events, Rules } from "./alerts";
import { Spend } from "./spend";
import { Wallet } from "./wallet";

export const metadata = { title: "Settings" };

async function SavedWallet() {
  const rows = await query<{ address: string }>(`select address from wallets where user_id is null and network = 'solana' order by created_at desc limit 1`);
  return <Wallet saved={rows[0]?.address ?? null} />;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-7">
      <h2 className="mb-2.5 text-[12.5px] font-medium text-muted">{title}</h2>
      {children}
    </section>
  );
}

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Settings" />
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
      <Section title="Limits">
        <Suspense fallback={<Skeleton rows={1} height={130} />}>
          <Spend />
        </Suspense>
      </Section>
      <Section title="Wallet">
        <Suspense fallback={<Skeleton rows={1} height={64} />}>
          <SavedWallet />
        </Suspense>
      </Section>
    </div>
  );
}
