/** The frame for the privacy policy and terms: one readable column. */
export function LegalDoc({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <article className="settle mx-auto max-w-[680px] pb-16 pt-4">
      <h1 className="text-[26px] font-semibold tracking-[-0.025em]">{title}</h1>
      <p className="mt-1 text-[12.5px] text-faint">Last updated {updated}</p>
      <div className="mt-8 flex flex-col gap-7 text-[14px] leading-[1.7] text-muted [&_a]:text-fg [&_a]:underline [&_a]:decoration-line-strong [&_a]:underline-offset-2 [&_h2]:mb-2 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-fg [&_li]:mt-1 [&_strong]:font-medium [&_strong]:text-fg [&_ul]:list-disc [&_ul]:pl-5">
        {children}
      </div>
    </article>
  );
}

export const contact = () => process.env.CONTACT_EMAIL ?? null;

export function Contact() {
  const email = contact();
  return email ? <a href={`mailto:${email}`}>{email}</a> : <span>the contact address listed on our website</span>;
}
