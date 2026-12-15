import "server-only";

/**
 * The email someone gets when the admin lets them in: a short note and a button to the site, where
 * they sign in with this address and are sent their code as usual. Sent through Resend with
 * RESEND_API_KEY, from INVITE_EMAIL_FROM (an address on the domain verified in Resend). Without
 * them, people are still let in; the admin just has to tell them.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function inviteEmail(email: string, site: string): { subject: string; html: string; text: string } {
  const subject = "You're in: welcome to Kingmaker";
  const text = [
    "You're in.",
    "",
    `Your spot on Kingmaker is ready. Sign in with ${email} and we'll email you a code to finish.`,
    "",
    `Sign in: ${site}`,
    "",
    "Kingmaker: every trade call from the people you follow, priced and tracked.",
    "You're getting this because you joined the Kingmaker waitlist.",
  ].join("\n");
  // The app's own dark look: its black page, card surface and greys, the purple accent, and the white
  // button used for main actions. The logo is a PNG served by the site: mail apps drop SVG.
  const font = "-apple-system,BlinkMacSystemFont,'Inter','Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#000000;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">Your spot is ready. Sign in with this email to get started.</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000;padding:40px 16px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">
<tr><td style="padding:0 4px 20px;font-family:${font};">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle;"><img src="${esc(site)}/brand/kingmaker-email-icon.png" width="32" height="32" alt="" style="display:block;border:0;border-radius:8px;"></td>
<td style="vertical-align:middle;padding-left:10px;font-size:17px;font-weight:600;letter-spacing:-0.02em;color:#f2f2f4;">Kingmaker</td>
</tr></table>
</td></tr>
<tr><td style="background:#0c0c0e;border:1px solid #232326;border-radius:20px;padding:36px 36px 32px;font-family:${font};">
<p style="margin:0 0 18px;font-size:12px;font-weight:500;letter-spacing:0.02em;color:#9d8cff;"><span style="display:inline-block;width:7px;height:7px;border-radius:7px;background:#9d8cff;margin-right:8px;vertical-align:1px;"></span>Early access</p>
<h1 style="margin:0 0 12px;font-size:28px;line-height:1.1;font-weight:600;letter-spacing:-0.03em;color:#f2f2f4;">You&#39;re in.</h1>
<p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#9d9da8;">Your spot on Kingmaker is ready. Sign in with <span style="color:#f2f2f4;font-weight:500;">${esc(email)}</span> and we&#39;ll email you a code to finish.</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:#f2f2f4;">
<a href="${esc(site)}" style="display:inline-block;padding:13px 22px;font-size:15px;font-weight:600;color:#000000;text-decoration:none;border-radius:10px;">Sign in to Kingmaker</a>
</td></tr></table>
<p style="margin:28px 0 0;font-size:13px;line-height:1.6;color:#7c7c86;">Every trade call from the people you follow, priced and tracked.</p>
</td></tr>
<tr><td style="padding:20px 4px 0;font-family:${font};font-size:12px;line-height:1.6;color:#7c7c86;">You&#39;re getting this because you joined the Kingmaker waitlist.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { subject, html, text };
}

export async function sendInviteEmail(email: string, site: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.INVITE_EMAIL_FROM;
  if (!key || !from) return { ok: false, error: "invite emails aren't set up (RESEND_API_KEY and INVITE_EMAIL_FROM)" };
  const { subject, html, text } = inviteEmail(email, site);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject, html, text, reply_to: process.env.CONTACT_EMAIL || undefined }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return { ok: false, error: body.message || `Resend answered ${res.status}` };
  } catch {
    return { ok: false, error: "Resend didn't answer" };
  }
}
