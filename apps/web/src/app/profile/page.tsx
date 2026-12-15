import Link from "next/link";
import { Suspense } from "react";
import { SignInCard } from "@/components/account/gate";
import { Skeleton } from "@/components/ui";
import { signInMethods, userWallets } from "@/lib/account";
import { signInOptions } from "@/lib/supabase/options";
import { canPreview, canSave, isAdmin, ownerOf, viewer } from "@/lib/viewer";
import { AccountActions, Hero, SignIn, type HeroData } from "./parts";
import { Attribution } from "@/components/attribution";
import { FeedbackPanel } from "@/components/feedback/forms";
import { Portfolio } from "./portfolio";
import { ViewSwitch } from "./view-switch";

export const metadata = { title: "Profile" };

async function Body() {
  const v = await viewer();
  const { google } = await signInOptions();
  if (v.kind === "guest") {
    return (
      <>
        <SignInCard title="Your profile" body={`Sign in with ${google ? "Google, an email code or a wallet" : "a wallet or an email code"}. Your home, watchlist, wallet and alerts follow you to every device.`} />
        <div className="mx-auto mt-3 max-w-[420px]">
          <FeedbackPanel signedIn={false} />
        </div>
      </>
    );
  }

  const [wallets, methods] = await Promise.all([userWallets(ownerOf(v)), v.kind === "user" ? signInMethods(v.id) : Promise.resolve([])]);
  const signedWith = wallets.find((w) => w.verified);
  const hero: HeroData =
    v.kind === "user"
      ? {
          local: false,
          name: v.profile.displayName,
          handle: v.profile.handle,
          avatarUrl: v.profile.avatarUrl,
          seed: v.profile.seed,
          joined: v.profile.createdAt,
          admin: v.admin,
          waitlisted: !v.active,
          wallet: signedWith ? { chain: signedWith.network, address: signedWith.address } : null,
          email: v.email,
        }
      : { local: true, name: "This device", handle: null, avatarUrl: null, seed: "local", joined: null, admin: true, waitlisted: false, wallet: null, email: null };

  return (
    <div className="flex flex-col gap-3">
      <Hero me={hero} />
      {canPreview(v) ? <ViewSwitch previewing={v.previewing} /> : null}
      {canSave(v) ? (
        <>
          <Portfolio wallets={wallets} editable />
          {/* Listed coins are priced by CoinGecko; tokens it does not list, by their pools on GeckoTerminal. */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-0.5">
            <Attribution />
            <Attribution source="geckoterminal" />
          </div>
        </>
      ) : null}
      {v.kind === "user" ? <SignIn methods={methods} google={google} /> : null}
      <FeedbackPanel signedIn={v.kind === "user"} />
      {v.kind === "user" ? <AccountActions handle={v.profile.handle} /> : null}
    </div>
  );
}

/** On phones the profile is the way to Settings, which only the admin has for now. */
async function SettingsLink() {
  if (!isAdmin(await viewer())) return null;
  return (
    <Link href="/settings" className="tap flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] text-muted hover:bg-raised hover:text-fg">
      Settings
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 3.5L10.5 8 6 12.5" />
      </svg>
    </Link>
  );
}

export default function ProfilePage() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <header className="mb-4 flex items-center justify-between">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em]">Profile</h1>
        <Suspense fallback={null}>
          <SettingsLink />
        </Suspense>
      </header>
      <Suspense
        fallback={
          <div className="flex flex-col gap-3">
            <Skeleton rows={1} height={104} />
            <Skeleton rows={1} height={240} />
          </div>
        }
      >
        <Body />
      </Suspense>
    </div>
  );
}
