import { Contact, LegalDoc } from "@/components/legal/doc";

export const metadata = { title: "Terms" };

export default function TermsPage() {
  return (
    <LegalDoc title="Terms of Use" updated="5 December 2026">
      <section>
        <p>These terms apply when you use Kingmaker. By signing in you agree to them.</p>
      </section>
      <section>
        <h2>Not financial advice</h2>
        <p>
          Kingmaker shows what other people say about markets and measures how their calls turned out against market prices. None of it is investment advice, a recommendation, or
          an offer to buy or sell anything. Past results don&apos;t predict future ones. Make your own decisions, and only risk what you can afford to lose.
        </p>
      </section>
      <section>
        <h2>Accuracy</h2>
        <p>
          Calls are read from posts and transcripts automatically, and prices come from third parties. Both can be wrong, late or incomplete. Every call links to its original
          post so you can check it.
        </p>
      </section>
      <section>
        <h2>Your account</h2>
        <ul>
          <li>Keep your sign-in secure. You&apos;re responsible for what happens under your account.</li>
          <li>Signing in with a wallet only signs a message. Kingmaker never asks for a transaction, a private key or a seed phrase. If anything claiming to be us does, it isn&apos;t us.</li>
          <li>Access may be limited while we let people in gradually.</li>
        </ul>
      </section>
      <section>
        <h2>Fair use</h2>
        <p>
          Don&apos;t scrape, resell or redistribute the feed or its data, try to break or overload the service, or use it to harass anyone. We may suspend accounts that do.
        </p>
      </section>
      <section>
        <h2>Content from others</h2>
        <p>Posts, videos and data shown in Kingmaker belong to their authors and providers, and are shown with credit and a link to the source.</p>
      </section>
      <section>
        <h2>The service</h2>
        <p>
          Kingmaker is provided as it is, without guarantees. We may change or stop features. To the extent the law allows, we aren&apos;t liable for losses from using it or relying
          on it.
        </p>
      </section>
      <section>
        <h2>Contact</h2>
        <p>
          Questions about these terms: <Contact />.
        </p>
      </section>
    </LegalDoc>
  );
}
