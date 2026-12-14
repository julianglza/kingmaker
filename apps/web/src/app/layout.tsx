import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import { SignInButton } from "@/components/account/gate";
import { AccountLayer, AccountMenu, PreviewBar } from "@/components/account/menu";
import { Mark, Nav } from "@/components/nav";
import { signInOptions } from "@/lib/supabase/options";
import { summarize, viewer } from "@/lib/viewer";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Kingmaker", template: "%s · Kingmaker" },
  description: "Every call from the people you follow, priced and tracked.",
  // A shared link shows the name, this line and the picture from opengraph-image.
  openGraph: { title: "Kingmaker", description: "Every call from the people you follow, priced and tracked.", siteName: "Kingmaker", type: "website" },
  twitter: { card: "summary_large_image", title: "Kingmaker", description: "Every call from the people you follow, priced and tracked." },
};

export const viewport: Viewport = { themeColor: "#050506", width: "device-width", initialScale: 1 };

async function SideNav({ account }: { account: React.ReactNode }) {
  return <Nav account={account} admin={summarize(await viewer()).admin} />;
}

async function Account() {
  return <AccountMenu me={summarize(await viewer())} />;
}

async function Layer() {
  const me = summarize(await viewer());
  return <AccountLayer me={me} google={(await signInOptions()).google} />;
}

/** A visitor's way in from the phone's title bar. Someone signed in has the Profile tab. */
async function TitleBarSignIn() {
  return (await viewer()).kind === "guest" ? <SignInButton /> : null;
}

async function Preview() {
  return <PreviewBar me={summarize(await viewer())} />;
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full`}>
      <body className="min-h-full">
        {/* The nav reads the current path, which is only known per request. */}
        <Suspense fallback={null}>
          <SideNav
            account={
              <Suspense fallback={<div className="mx-2.5 mb-1 h-11" />}>
                <Account />
              </Suspense>
            }
          />
        </Suspense>
        <Suspense fallback={null}>
          <Layer />
        </Suspense>
        <div className="with-nav">
          <Suspense fallback={null}>
            <Preview />
          </Suspense>
          {/* Phones get a slim title bar; on desktop the sidebar carries the brand. */}
          <header className="sticky top-0 z-30 flex h-11 items-center gap-2 border-b border-line bg-bg/75 px-3 backdrop-blur-xl md:hidden">
            <Link href="/" className="tap flex items-center gap-2 text-fg">
              <Mark />
              <span className="text-[14px] font-semibold tracking-[-0.02em]">Kingmaker</span>
            </Link>
            <div className="ml-auto">
              <Suspense fallback={null}>
                <TitleBarSignIn />
              </Suspense>
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1760px] px-3 pb-24 pt-3 md:px-4 md:pb-3">{children}</main>
        </div>
      </body>
    </html>
  );
}
