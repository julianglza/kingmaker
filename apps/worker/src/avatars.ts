import type { Ctx } from './types';

/**
 * Profile pictures for shows and newsletters, which their feeds do not carry.
 * - A YouTube show: the channel's picture, from its public channel page.
 * - A newsletter: its site's icon (the apple-touch-icon, which Substack, Beehiiv and Ghost set to
 *   the publication's logo), found from the address of an issue, its List-Id or its sender.
 * A source with no picture is looked at again after a week.
 */

const USER_AGENT = 'Mozilla/5.0 (compatible; feed-reader/1.0)';
const RETRY_DAYS = 7;

/** Mail platforms send for many newsletters: their domain says nothing about which one. */
const PLATFORM_DOMAINS = /(^|\.)(substack\.com|beehiiv\.com|mail\.beehiiv\.com|convertkit\.com|kit\.com|ck\.page|mailchimp\.com|mcsv\.net|mcdlv\.net|sendgrid\.net|ghost\.io|buttondown\.email|buttondown\.com|gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|yahoo\.com|icloud\.com|proton\.me|protonmail\.com)$/i;

/** A public https site, or null. Newsletter addresses come from email, so local and private hosts are refused. */
export function publicSite(input: string | null | undefined): URL | null {
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password || url.port) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  if (/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return null;
  return new URL(`https://${host}/`);
}

async function page(ctx: Ctx, url: string): Promise<string | null> {
  try {
    const res = await ctx.fetch(url, { headers: { 'user-agent': USER_AGENT, 'accept-language': 'en' }, redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    // A YouTube channel page runs to about 2 MB, and its picture is declared well into it.
    return (await res.text()).slice(0, 4_000_000);
  } catch {
    return null;
  }
}

function attr(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1] ?? null;
}

/** The site's logo: its apple-touch-icon, else its largest icon (a small favicon beats initials). */
export function siteIcon(html: string, base: URL): string | null {
  const icons = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => m[0])
    .map((tag) => ({ rel: (attr(tag, 'rel') ?? '').toLowerCase(), href: attr(tag, 'href'), size: Number((attr(tag, 'sizes') ?? '').split('x')[0]) || 0 }))
    .filter((i) => i.href && /icon/.test(i.rel));
  const touch = icons.filter((i) => i.rel.includes('apple-touch-icon')).sort((a, b) => b.size - a.size)[0];
  const largest = [...icons].sort((a, b) => b.size - a.size)[0];
  const chosen = touch ?? largest;
  if (!chosen?.href) return null;
  try {
    const url = new URL(chosen.href.replace(/&amp;/g, '&'), base);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

interface Pending {
  id: string;
  kind: 'show' | 'publication';
  external_id: string;
  url: string | null;
  item_url: string | null;
  list_id: string | null;
  sender: string | null;
}

/** Where a newsletter lives on the web: its own address, an issue's, its List-Id's, or its sender's domain. */
function newsletterSite(s: Pending): URL | null {
  for (const candidate of [s.url, s.item_url]) {
    const site = publicSite(candidate);
    if (site && !/^(www\.)?substack\.com$/.test(site.hostname)) return site;
  }
  for (const domain of [s.list_id, s.sender?.split('@')[1]]) {
    const site = publicSite(domain);
    if (site && !PLATFORM_DOMAINS.test(site.hostname)) return site;
    // A Substack list id names the publication's own subdomain (bankless.substack.com).
    if (site && /^[\w-]+\.substack\.com$/.test(site.hostname)) return site;
  }
  return null;
}

/** Find pictures for shows and newsletters that have none. Reading pages is free. */
export async function syncSourcePictures(ctx: Ctx, opts: { limit?: number; force?: boolean } = {}): Promise<{ checked: number; found: number }> {
  const { rows } = await ctx.db.query<Pending>(
    `select s.id, s.kind, s.external_id, s.url,
            (select i.url from items i where i.source_id = s.id and i.url is not null order by i.published_at desc limit 1) as item_url,
            (select i.raw->>'listId' from items i where i.source_id = s.id and i.platform = 'email' order by i.published_at desc limit 1) as list_id,
            (select i.raw->>'from' from items i where i.source_id = s.id and i.platform = 'email' order by i.published_at desc limit 1) as sender
       from sources s
      where s.kind in ('show', 'publication') and s.avatar_url is null
        and ($3 or coalesce((s.meta->>'pictureCheckedAt')::timestamptz, 'epoch') < $1::timestamptz - interval '${RETRY_DAYS} days')
      order by s.created_at desc
      limit $2`,
    [ctx.now().toISOString(), opts.limit ?? 10, opts.force === true],
  );
  let found = 0;
  for (const s of rows) {
    let picture: string | null = null;
    let site: string | null = null;
    if (s.kind === 'show' && /^UC[\w-]{22}$/.test(s.external_id)) {
      const html = await page(ctx, `https://www.youtube.com/channel/${s.external_id}`);
      picture = html?.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? null;
    } else if (s.kind === 'publication') {
      const home = newsletterSite(s);
      if (home) {
        const html = await page(ctx, home.toString());
        picture = html ? siteIcon(html, home) : null;
        site = home.toString();
      }
    }
    await ctx.db.query(
      `update sources set avatar_url = coalesce($2, avatar_url), url = coalesce(url, $3),
              meta = meta || jsonb_build_object('pictureCheckedAt', $4::text), updated_at = now()
        where id = $1`,
      [s.id, picture, site, ctx.now().toISOString()],
    );
    if (picture) found++;
  }
  return { checked: rows.length, found };
}
