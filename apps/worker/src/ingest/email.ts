import { chunkText } from '@app/core';
import { linkFeedSource, replaceSegments, upsertItem, upsertSource } from '../repo';
import type { Ctx, Feed, IngestResult, MailboxReader, MailMessage } from '../types';
import { htmlToText } from './rss';

/**
 * Email newsletters. Most newsletters have no feed and only arrive by email, so they are
 * subscribed to with a mailbox kept for this, and the worker reads that inbox over IMAP. Each
 * newsletter that writes to it becomes a source (a publication), which can be muted on its own.
 *
 * Email is untrusted input: only mail that passed the receiving server's sender checks is stored,
 * only its cleaned text is kept (never the raw message), the inbox's own address is scrubbed from
 * it, and personal tokens are dropped from the link to the issue.
 */

const SEGMENT_CHARS = 6000;
/** Messages read per poll. A larger backlog is read over the next polls, oldest first. */
const MAX_PER_RUN = 40;

// ── Reading the inbox ───────────────────────────────────────────────────────

/** An IMAP reader from IMAP_HOST, IMAP_PORT, IMAP_USER, IMAP_PASSWORD and IMAP_MAILBOX. */
export function createImapReader(env: Record<string, string | undefined>): MailboxReader {
  return async (feed, after) => {
    const host = env.IMAP_HOST;
    const pass = env.IMAP_PASSWORD;
    if (!host || !pass) throw new Error('IMAP_HOST and IMAP_PASSWORD must be set to read the newsletter inbox');
    const port = Number(env.IMAP_PORT ?? 993);
    const { ImapFlow } = await import('imapflow');
    const client = new ImapFlow({ host, port, secure: port === 993, auth: { user: env.IMAP_USER || feed.external_ref, pass }, logger: false });
    await client.connect();
    try {
      const lock = await client.getMailboxLock(env.IMAP_MAILBOX || 'INBOX');
      try {
        const box = client.mailbox;
        if (!box) throw new Error('The newsletter mailbox could not be opened');
        const uidValidity = String(box.uidValidity);
        if (box.exists === 0) return { uidValidity, messages: [] };
        const fresh = after.uidValidity !== uidValidity || after.lastUid === null;
        // A first read takes the newest messages by position; after that, everything past the last UID.
        const range = fresh ? `${Math.max(1, box.exists - after.backfill + 1)}:*` : `${after.lastUid! + 1}:*`;
        const messages: MailMessage[] = [];
        for await (const m of client.fetch(range, { uid: true, source: true, internalDate: true }, fresh ? {} : { uid: true })) {
          // "n:*" always includes the newest message, even when it is older than n.
          if (!fresh && m.uid <= after.lastUid!) continue;
          if (m.source) messages.push({ uid: m.uid, raw: m.source, receivedAt: m.internalDate ? new Date(m.internalDate) : null });
        }
        return { uidValidity, messages };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
  };
}

// ── Reading one issue ───────────────────────────────────────────────────────

export interface Issue {
  messageId: string | null;
  fromName: string;
  fromAddress: string;
  /** The List-Id, which names a newsletter more reliably than its sending address. */
  listId: string | null;
  subject: string;
  date: Date | null;
  text: string;
  /** The issue on the web, with personal tokens removed. */
  url: string | null;
  /** True or false when the receiving server checked the sender (DKIM, SPF, DMARC); null when it said nothing. */
  authenticated: boolean | null;
  /** A subscription asking to be confirmed, with the link that does it. */
  confirmLink: string | null;
  welcome: boolean;
  /** Sent as bulk mail: it carries a List-Unsubscribe header, as every newsletter platform adds. */
  bulk: boolean;
}

/**
 * The mailbox provider's own mail (security alerts, account tips) arrives in the inbox too. It is
 * not a newsletter, even where it is sent as bulk mail.
 */
const PROVIDER_SENDER = /@([\w-]+\.)*(google\.com|googlemail\.com)$/i;

/**
 * Whether a message belongs in the feed. Newsletters are bulk mail, so a message without an
 * unsubscribe header (a personal note, a receipt, an account alert) is left alone; the exception
 * is a subscription confirmation, which is often sent as a one-off.
 */
export function isNewsletter(issue: Issue): boolean {
  if (PROVIDER_SENDER.test(issue.fromAddress)) return false;
  return issue.bulk || issue.confirmLink !== null;
}

interface Link {
  href: string;
  text: string;
}

function links(html: string): Link[] {
  const out: Link[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]!.replace(/&amp;/g, '&').trim();
    if (!/^https?:\/\//i.test(href)) continue;
    out.push({ href, text: m[2]!.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** Query parameters that identify the reader: they are dropped from any link that is kept. */
const PERSONAL = /^(token|r|e|email|mail|subscriber.*|uid|u_?id|user.*|ck_subscriber_id|mc_eid|_hsenc|_hsmi|utm_.*|ref|referrer)$/i;

export function cleanUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  for (const key of [...url.searchParams.keys()]) if (PERSONAL.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.toString();
}

/** The issue's web address: a post link on the newsletter's site, or its "view in browser" link. */
function issueUrl(all: Link[]): string | null {
  const post = all.find((l) => /^https?:\/\/[^/]+\/p\/[\w-]+/i.test(l.href) && !/\/(subscribe|account|unsubscribe)/i.test(l.href));
  const view = all.find((l) => /\b(view|read|open)\b.{0,20}\b(browser|online|web|app)\b/i.test(l.text));
  const chosen = post ?? view;
  return chosen ? cleanUrl(chosen.href) : null;
}

const CONFIRM_SUBJECT = /\b(confirm|verify|activate)\b|complete your (sign ?up|subscription)|one more step/i;
const CONFIRM_LINK = /\b(confirm|verify|activate)\b|yes,? (subscribe|sign me up)|complete (sign ?up|subscription)/i;
const WELCOME_SUBJECT = /^(re:\s*)?welcome\b|thanks? (you )?for (subscribing|signing up|joining)|you('re| are) (now )?(subscribed|in)\b/i;

/** Lines that frame an issue but are not part of it. */
const CHROME_LINE = /view (this )?(email |post )?in (your )?browser|read (it )?online|view online|open in (the )?app|read in (the )?app|forwarded this email|subscribe here|share this post|upgrade to paid|^\s*(like|comment|restack|share|reply)\s*$/i;
/** Where the footer starts: what follows is addresses, preferences and legal text. */
const FOOTER = /^\s*(unsubscribe|you (are )?receiv(ed|ing) this (e-?mail|newsletter|because)|update your (e-?mail )?preferences|manage (your )?(subscription|preferences)|why did i get this|this e-?mail was sent to|copyright ©|© ?\d{4}|powered by (beehiiv|substack|ghost|convertkit|kit|mailchimp|buttondown))/im;

/**
 * The issue as plain text: images and link targets dropped, the frame ("view in browser",
 * share buttons) and the footer cut, and the inbox's own address scrubbed.
 */
export function issueText(body: string, inbox: string | null): string {
  let text = body.replace(/\r/g, '');
  // The first footer marker in the second half: one near the top is a header link ("unsubscribe"
  // beside "view in browser"), not the footer.
  const footer = [...text.matchAll(new RegExp(FOOTER.source, 'gim'))].find((m) => m.index > text.length * 0.5);
  if (footer) text = text.slice(0, footer.index);
  text = text
    .split('\n')
    .filter((line) => !(line.trim().length < 80 && CHROME_LINE.test(line)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (inbox) text = text.split(inbox).join('[the subscriber]');
  return text;
}

function header(email: { headers: { key: string; value: string }[] }, key: string): string[] {
  return email.headers.filter((h) => h.key === key).map((h) => h.value);
}

/** Parse a raw message into an issue. */
export async function readIssue(raw: Uint8Array | string, inbox: string | null): Promise<Issue | null> {
  const { default: PostalMime } = await import('postal-mime');
  const email = await PostalMime.parse(raw);
  const from = email.from && 'address' in email.from && email.from.address ? email.from : null;
  if (!from?.address) return null;
  const results = header(email, 'authentication-results').join(' ').toLowerCase();
  const authenticated = results ? /\b(dkim|spf|dmarc)=pass\b/.test(results) : null;
  const listId = header(email, 'list-id')[0]?.match(/<([^>]+)>/)?.[1]?.toLowerCase() ?? null;
  const subject = (email.subject ?? '').replace(/\s+/g, ' ').trim();
  const html = email.html ?? '';
  const all = html ? links(html) : [];
  const body = html ? htmlToText(html) : (email.text ?? '');
  const parsedDate = email.date ? new Date(email.date) : null;
  const confirm = CONFIRM_SUBJECT.test(subject) ? all.find((l) => CONFIRM_LINK.test(l.text) || CONFIRM_LINK.test(l.href)) : undefined;
  return {
    messageId: email.messageId?.replace(/^<|>$/g, '') ?? null,
    fromName: (from.name || from.address).trim(),
    fromAddress: from.address.toLowerCase(),
    listId,
    subject,
    date: parsedDate && Number.isFinite(parsedDate.getTime()) ? parsedDate : null,
    text: issueText(body, inbox),
    url: issueUrl(all),
    authenticated,
    // Kept whole: it is only shown to the admin, and confirming needs its token.
    confirmLink: confirm?.href ?? null,
    welcome: WELCOME_SUBJECT.test(subject),
    bulk: header(email, 'list-unsubscribe').length > 0,
  };
}

// ── Storing ─────────────────────────────────────────────────────────────────

/** Store one issue. Returns whether it was new. */
async function storeIssue(ctx: Ctx, feed: Feed, message: MailMessage): Promise<'added' | 'known' | 'rejected' | 'ignored'> {
  const inbox = feed.external_ref.includes('@') ? feed.external_ref : null;
  const issue = await readIssue(message.raw, inbox);
  if (!issue) return 'rejected';
  if (!isNewsletter(issue)) return 'ignored';
  if (issue.authenticated === false) {
    ctx.log('newsletter rejected: sender not verified', { from: issue.fromAddress });
    return 'rejected';
  }
  const key = issue.listId ? `list:${issue.listId}` : `mailto:${issue.fromAddress}`;
  const sourceId = await upsertSource(ctx.db, { kind: 'publication', externalId: key, name: issue.fromName.slice(0, 120) });
  await linkFeedSource(ctx.db, feed.id, sourceId);

  const now = ctx.now();
  // The sent date, unless it is missing or claims to be in the future.
  const sent = issue.date && issue.date.getTime() <= now.getTime() + 5 * 60_000 ? issue.date : (message.receivedAt ?? now);
  // Confirmations and welcome notes are kept for the record (a confirmation is shown to the admin) but never read.
  const skip = issue.confirmLink ? 'confirmation' : issue.welcome ? 'welcome' : null;
  const result = await upsertItem(
    ctx.db,
    {
      platform: 'email',
      externalId: issue.messageId ?? `${key}#${message.uid}`,
      feedId: feed.id,
      sourceId,
      kind: 'article',
      url: issue.url,
      title: issue.subject || null,
      text: issue.text,
      publishedAt: sent,
      raw: {
        from: issue.fromAddress,
        listId: issue.listId,
        ...(issue.confirmLink ? { confirmLink: issue.confirmLink } : {}),
        ...(skip ? { skipped: skip } : {}),
      },
      extractionStatus: skip || !issue.text ? 'skipped' : 'pending',
    },
    now,
  );
  if (result.inserted && issue.text.length > SEGMENT_CHARS) {
    await replaceSegments(ctx.db, result.id, chunkText(issue.text, SEGMENT_CHARS).map((t) => ({ text: t })));
  }
  return result.inserted ? 'added' : 'known';
}

function backfillOf(feed: Feed): number {
  const v = feed.config.initialBackfill;
  return typeof v === 'number' && v >= 0 ? Math.round(v) : 10;
}

/** New mail in the newsletter inbox. Reading it is free; each issue is read by the model later. */
export async function ingestEmail(ctx: Ctx, feed: Feed): Promise<IngestResult> {
  const cursor: Record<string, unknown> = { ...feed.cursor };
  const reader = ctx.mailbox ?? createImapReader(ctx.env);
  const batch = await reader(feed, {
    uidValidity: typeof cursor.uidValidity === 'string' ? cursor.uidValidity : null,
    lastUid: typeof cursor.lastUid === 'number' ? cursor.lastUid : null,
    backfill: backfillOf(feed),
  });
  const rebuilt = cursor.uidValidity !== batch.uidValidity;
  const messages = [...batch.messages].sort((a, b) => a.uid - b.uid).slice(0, MAX_PER_RUN);
  let added = 0;
  let rejected = 0;
  let ignored = 0;
  let lastUid = rebuilt ? null : typeof cursor.lastUid === 'number' ? cursor.lastUid : null;
  for (const message of messages) {
    try {
      const outcome = await storeIssue(ctx, feed, message);
      if (outcome === 'added') added++;
      if (outcome === 'rejected') rejected++;
      if (outcome === 'ignored') ignored++;
    } catch (err) {
      // One message that cannot be parsed must not hold up the rest of the inbox.
      rejected++;
      ctx.log('newsletter message skipped', { uid: message.uid, error: err instanceof Error ? err.message : String(err) });
    }
    lastUid = Math.max(lastUid ?? 0, message.uid);
  }
  cursor.uidValidity = batch.uidValidity;
  if (lastUid !== null) cursor.lastUid = lastUid;
  return { status: 'ok', fetched: messages.length, added, requests: 1, cost: 0, cursor, meta: rejected || ignored ? { rejected, ignored } : undefined };
}
