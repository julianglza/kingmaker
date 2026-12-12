import { Contact, LegalDoc } from "@/components/legal/doc";

export const metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <LegalDoc title="Privacy Policy" updated="5 December 2026">
      <section>
        <p>
          Kingmaker tracks what traders and analysts say in public and how their calls turn out. This page explains what we keep about you when you use it, why, and how to have it
          removed.
        </p>
      </section>
      <section>
        <h2>What we keep</h2>
        <ul>
          <li>
            <strong>Your sign-in.</strong> Your email address if you sign in with Google or an email code, and your name and profile photo if Google shares them. If you sign in
            with a wallet, its public address. We never see a password, a private key or a seed phrase, and signing in never moves funds.
          </li>
          <li>
            <strong>The waitlist.</strong> If you leave your email on the waitlist, we keep it to let you in and to tell you when you can. Ask us and we delete it.
          </li>
          <li>
            <strong>Your profile.</strong> The name and handle you choose.
          </li>
          <li>
            <strong>What you set up.</strong> Your home layout, watchlist, alerts, and any wallet addresses you add to watch.
          </li>
          <li>
            <strong>Research questions.</strong> Questions you ask the research assistant are sent to Anthropic to be answered.
          </li>
          <li>
            <strong>Basic logs.</strong> Our hosting keeps standard request logs (IP address, browser, time) for security and debugging.
          </li>
        </ul>
      </section>
      <section>
        <h2>What we use it for</h2>
        <p>
          To sign you in, show you your own setup on every device, send the alerts you ask for, and keep the service secure. We don&apos;t sell your data, show you ads, or build
          profiles of you for anyone else.
        </p>
      </section>
      <section>
        <h2>Who processes it for us</h2>
        <ul>
          <li>Supabase: accounts, sign-in and the database.</li>
          <li>Google: only if you choose to sign in with Google.</li>
          <li>Our email provider: to send sign-in codes.</li>
          <li>Anthropic: to answer research questions and read public posts.</li>
          <li>Our hosting provider: to run the app.</li>
        </ul>
        <p className="mt-2">
          Market data comes from CoinGecko and GeckoTerminal. Wallet balances are read from public Solana nodes using only the address. None of these receive your personal details.
        </p>
      </section>
      <section>
        <h2>Public posts we show</h2>
        <p>
          The feed shows public posts from X, YouTube and other sources, credited to their authors and linked to the original. When a post is deleted or made private at its source,
          we remove it once we learn of it, and on request.
        </p>
      </section>
      <section>
        <h2>Keeping and deleting</h2>
        <p>
          We keep your data while you have an account. You can delete your account at any time from your profile: your profile, settings, wallets and alerts are deleted at once.
          Database backups are kept for a short time and then overwritten.
        </p>
      </section>
      <section>
        <h2>Your rights</h2>
        <p>
          You can ask for a copy of your data, ask us to correct it, or ask us to delete it. Write to <Contact />.
        </p>
      </section>
      <section>
        <h2>Changes</h2>
        <p>If we change this policy in a way that matters, we&apos;ll say so in the app before it takes effect.</p>
      </section>
    </LegalDoc>
  );
}
