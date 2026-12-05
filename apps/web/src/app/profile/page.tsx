import Link from "next/link";
import { Suspense } from "react";
import { SignInCard } from "@/components/account/gate";
import { PageHeader, Skeleton } from "@/components/ui";
import { signInMethods, userWallets } from "@/lib/account";
import { savedWallet } from "@/lib/wallet";
import { canSave, ownerOf, viewer } from "@/lib/viewer";
import { AccountActions, Hero, Methods, Wallets } from "./parts";
import { Holdings } from "./holdings";

export const metadata = { title: "Profile" };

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

async function Body() {
  const v = await viewer();
  if (v.kind === "guest") return <SignInCard title="Your profile" body="Sign in with Google, an email code or a wallet. Your home, watchlist, wallet and alerts follow you to every device." />;

  const owner = ownerOf(v);
  const [wallets, saved, methods] = await Promise.all([userWallets(owner), savedWallet(owner), v.kind === "user" ? signInMethods(v.id) : Promise.resolve([])]);
  const editable = canSave(v);

  return (
    <>
      <Hero
        me={
          v.kind === "user"
            ? { local: false, name: v.profile.displayName, handle: v.profile.handle, avatarUrl: v.profile.avatarUrl, seed: v.profile.seed, joined: v.profile.createdAt, plan: v.profile.plan, admin: v.admin, waitlisted: !v.active }
            : { local: true, name: "This device", handle: null, avatarUrl: null, seed: "local", joined: null, plan: null, admin: true, waitlisted: false }
        }
      />
      <div className="mb-7 grid items-start gap-2.5 lg:grid-cols-2">
        {v.kind === "user" ? <Methods methods={methods} /> : null}
        <Wallets wallets={wallets} editable={editable} />
      </div>
      {editable ? (
        <Section title="Portfolio" note="Solana, read-only">
          <Holdings saved={saved} />
        </Section>
      ) : null}
      {v.kind === "user" ? (
        <Section title="Account">
          <AccountActions handle={v.profile.handle} />
        </Section>
      ) : null}
    </>
  );
}

export default function ProfilePage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Profile">
        <Link href="/settings" className="tap flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
          Settings
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 3.5L10.5 8 6 12.5" />
          </svg>
        </Link>
      </PageHeader>
      <Suspense
        fallback={
          <div className="flex flex-col gap-2.5">
            <Skeleton rows={1} height={112} />
            <Skeleton rows={1} height={180} />
          </div>
        }
      >
        <Body />
      </Suspense>
    </div>
  );
}
