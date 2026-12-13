import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Attribution } from "@/components/attribution";
import { Mark } from "@/components/nav";
import { isPrivate } from "@/lib/access";
import { holdsInvite, INVITE_COOKIE } from "@/lib/invite";
import { viewer } from "@/lib/viewer";
import { previewData } from "@/lib/preview";
import { MarketField } from "./market-dither";
import { DashboardFrame } from "./mock";
import { JoinForm, SignInLink, SignOutButton } from "./parts";

export const metadata: Metadata = { title: "Find your kingmaker trade" };

/**
 * The front door before launch: one page over everything, where a visitor leaves their email for
 * early access, with a look at the app below. Anyone who is in is sent on to the app.
 */
export default function WaitlistPage() {
  return (
    <div className="waitlist-page fixed inset-0 z-[60] overflow-y-auto overflow-x-hidden overscroll-none bg-bg">
      <div className="relative mx-auto flex min-h-full w-full max-w-[1400px] flex-col px-4 md:px-8">
        <header className="relative z-10 flex h-[72px] items-center justify-between">
          <span className="flex items-center gap-2.5 text-fg">
            <Mark size={26} />
            <span className="text-[17px] font-semibold tracking-[-0.02em]">Kingmaker</span>
          </span>
          {/* A visitor sees Sign in from the first paint; it goes away for someone already signed in. */}
          <Suspense fallback={<SignInLink />}>
            <HeaderSignIn />
          </Suspense>
        </header>

        <section className="relative z-10 mx-auto flex w-full max-w-[640px] flex-col items-center pt-[9vh] text-center md:pt-[12vh]">
          <h1 className="settle text-balance text-[clamp(32px,11vw,42px)] font-semibold leading-[1.02] tracking-[-0.04em] md:text-[68px]">
            Find your{" "}
            kingmaker trade.
          </h1>
          {/* The email form is there from the first paint. Checking who is visiting can't move it: a
              visitor gets the same form, and only someone already on the list sees it change. */}
          <div className="settle w-full" style={{ animationDelay: "60ms" }}>
            <Suspense fallback={<GuestDoor />}>
              <Door />
            </Suspense>
          </div>
        </section>

        {/* The moving chart rises behind the form and the top of the preview; the page ends with the preview. */}
        <div className="relative mt-auto pt-36 md:pt-32">
          {/* Wide screens: the market fills everything below a diagonal edge that runs from just above
              the preview's top-left corner up to the subtitle on the right. It fades out by the preview's
              bottom, so the page below it is plain black. */}
          <MarketField left={300} right={40} fadeBottom={300} className="absolute bottom-0 left-1/2 top-[-252px] hidden w-screen -translate-x-1/2 md:block" />
          {/* On a phone the same field, scaled down and finer, in the space between the button and the
              preview: low on the left, rising to just under the button on the right. It ends just behind
              the preview's top, so the narrow margins beside the preview stay black. */}
          <MarketField left={104} right={8} fadeTop={50} fadeBottom={70} sides={0.06} spacing={64} swing={30} reach={70} pixel={2} className="absolute left-1/2 top-[-24px] h-[230px] w-screen -translate-x-1/2 md:hidden" />
          {/* As wide as the page: its edges line up with the logo and Sign in above. */}
          <section className="relative">
            <div className="settle" style={{ animationDelay: "120ms" }}>
              <Suspense fallback={<DashboardFrame data={null} />}>
                <Preview />
              </Suspense>
            </div>
          </section>
        </div>
        <footer className="flex items-center gap-5 pb-8 pt-2 text-[12px] text-faint">
          <Link href="/privacy" className="hover:text-fg">Privacy</Link>
          <Link href="/terms" className="hover:text-fg">Terms</Link>
          <Attribution height={14} className="ml-auto" />
        </footer>
      </div>
    </div>
  );
}

/** Sign in, for a visitor. Someone signed in and waiting has Sign out under the headline instead. */
async function HeaderSignIn() {
  return (await viewer()).kind === "user" ? null : <SignInLink />;
}

/** The line under the headline and what to do: leave an email, or (signed in and waiting) wait. */
async function Door() {
  const v = await viewer();
  if (!isPrivate() || v.kind === "local" || (v.kind === "user" && (v.active || v.profile.role === "admin"))) redirect("/");
  // A visitor who opened the invite link is past the waitlist already.
  if (v.kind === "guest" && holdsInvite((await cookies()).get(INVITE_COOKIE)?.value)) redirect("/");

  if (v.kind === "user") {
    return (
      <div className="settle mt-6 flex flex-col items-center">
        <p className="text-[16px] leading-[1.55] text-muted md:text-[17px]">
          You&apos;re on the list{v.email ? <> as <span className="text-fg">{v.email}</span></> : null}. We&apos;ll let you in as soon as Kingmaker goes live.
        </p>
        <div className="mt-6">
          <SignOutButton />
        </div>
      </div>
    );
  }

  return <GuestDoor />;
}

/** What a visitor sees under the headline: the line and the email form. */
function GuestDoor() {
  return (
    <div className="mt-6 flex w-full flex-col items-center">
      <p className="text-[16px] leading-[1.55] text-muted md:text-[17px]">Leave your email for priority access when Kingmaker goes live.</p>
      <div className="mt-7 w-full max-w-[460px]">
        <JoinForm />
      </div>
    </div>
  );
}

/** The dashboard preview with real data; an empty frame if that cannot be read right now. */
async function Preview() {
  // Live data: read per request, never while the page is built.
  await connection();
  const data = await previewData().catch(() => null);
  return <DashboardFrame data={data} />;
}
