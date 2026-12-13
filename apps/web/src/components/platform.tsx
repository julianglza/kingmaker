"use client";

import type { ReactNode } from "react";
import type { XEntities } from "@/lib/types";
import { Avatar } from "./ui";

const HYPERLIQUID_MARK = "https://coin-images.coingecko.com/coins/images/50882/large/hyperliquid.jpg";

/** The X logo, in the text colour, as X's brand guidelines ask. */
export function XLogo({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

function YouTubeLogo({ size = 13 }: { size?: number }) {
  return (
    <svg width={Math.round(size * 1.4)} height={size} viewBox="0 0 28 20" aria-hidden className="shrink-0">
      <path fill="#FF0000" d="M27.4 3.1A3.5 3.5 0 0 0 25 .6C22.8 0 14 0 14 0S5.2 0 3 .6A3.5 3.5 0 0 0 .6 3.1C0 5.3 0 10 0 10s0 4.7.6 6.9A3.5 3.5 0 0 0 3 19.4c2.2.6 11 .6 11 .6s8.8 0 11-.6a3.5 3.5 0 0 0 2.4-2.5c.6-2.2.6-6.9.6-6.9s0-4.7-.6-6.9z" />
      <path fill="#fff" d="M11.2 14.3 18.5 10l-7.3-4.3z" />
    </svg>
  );
}

function NewsletterLogo({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden className="shrink-0">
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M5 6h6M5 8.5h6M5 11h3.5" />
    </svg>
  );
}

const PLATFORM_NAME: Record<string, string> = { x: "X", youtube: "YouTube", hyperliquid: "Hyperliquid", rss: "the newsletter", podcast: "the podcast", email: "the newsletter" };

/** The mark of where an item was published. */
export function PlatformLogo({ platform, size = 13 }: { platform?: string; size?: number }) {
  if (platform === "x") return <XLogo size={size} />;
  if (platform === "youtube") return <YouTubeLogo size={size} />;
  // eslint-disable-next-line @next/next/no-img-element
  if (platform === "hyperliquid") return <img src={HYPERLIQUID_MARK} alt="" width={size} height={size} className="shrink-0 rounded-[3px]" />;
  if (platform) return <NewsletterLogo size={size} />;
  return null;
}

/**
 * Inside a row, which is itself one button, a link to the original: the post, the moment in the
 * episode, or the wallet. It opens in a new tab and does not open the row.
 */
export function OriginalLink({ url: given, platform, label, children, className = "" }: { url: string | null; platform?: string; label?: string; children: ReactNode; className?: string }) {
  // Only a web address is ever opened; a link from a feed that is anything else is not a link.
  const url = given && /^https?:\/\//i.test(given) ? given : null;
  if (!url) return <span className={className}>{children}</span>;
  return (
    <span
      role="link"
      tabIndex={0}
      title={label ?? `Open on ${PLATFORM_NAME[platform ?? ""] ?? "the original"}`}
      onClick={(e) => {
        e.stopPropagation();
        window.open(url, "_blank", "noopener,noreferrer");
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.stopPropagation();
        window.open(url, "_blank", "noopener,noreferrer");
      }}
      className={`cursor-pointer hover:text-fg hover:underline ${className}`}
    >
      {children}
    </span>
  );
}

/** X escapes &, < and > in post text. */
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The post's text with its links, @mentions, #hashtags and $cashtags linked where X links them. */
function PostText({ text, entities }: { text: string; entities: XEntities | null }) {
  // X gives entity positions in characters (code points), not JavaScript string units.
  const chars = Array.from(text);
  const spans = [
    ...(entities?.urls ?? []).map((u) => ({ start: u.start, end: u.end, href: u.url, label: u.display_url ?? u.expanded_url ?? u.url })),
    ...(entities?.mentions ?? []).map((m) => ({ start: m.start, end: m.end, href: `https://x.com/${m.username}`, label: `@${m.username}` })),
    ...(entities?.hashtags ?? []).map((h) => ({ start: h.start, end: h.end, href: `https://x.com/search?q=${encodeURIComponent(`#${h.tag}`)}`, label: `#${h.tag}` })),
    ...(entities?.cashtags ?? []).map((c) => ({ start: c.start, end: c.end, href: `https://x.com/search?q=${encodeURIComponent(`$${c.tag}`)}`, label: `$${c.tag}` })),
  ]
    .filter((s) => s.start >= 0 && s.end <= chars.length && s.start < s.end)
    .sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let at = 0;
  for (const [i, s] of spans.entries()) {
    if (s.start < at) continue;
    if (s.start > at) out.push(unescape(chars.slice(at, s.start).join("")));
    out.push(
      <a key={i} href={s.href} target="_blank" rel="noreferrer" className="text-accent hover:underline">
        {s.label}
      </a>,
    );
    at = s.end;
  }
  if (at < chars.length) out.push(unescape(chars.slice(at).join("")));
  return <p className="mt-1 whitespace-pre-line break-words text-[14px] leading-5 text-fg">{out}</p>;
}

export interface XPostData {
  text: string;
  entities: XEntities | null;
  name: string;
  handle: string | null;
  url: string | null;
  at: string;
  avatar: string | null;
  media?: { type: string; url: string; alt: string | null }[];
  quoted?: { text: string; entities: XEntities | null; url: string } | null;
}

/** A post's photos, or a video's still frame marked with a play button; each opens the post on X. */
function PostMedia({ media, url }: { media: NonNullable<XPostData["media"]>; url: string | null }) {
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  // X serves smaller renditions on request; "medium" is sharp enough at this width.
  const src = (u: string) => (/\/media\//.test(u) && !u.includes("?") ? `${u}?name=medium` : u);
  return (
    <div className={`mt-2.5 grid gap-0.5 overflow-hidden rounded-xl border border-line ${shown.length > 1 ? "grid-cols-2" : ""}`}>
      {shown.map((m, i) => (
        <a key={m.url} href={url ?? m.url} target="_blank" rel="noreferrer" className={`relative block bg-raised ${shown.length === 3 && i === 0 ? "row-span-2" : ""}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* A fixed frame, so the card keeps its height while the picture loads: a single picture is
              shown whole (charts must not be cropped), several fill their tiles. */}
          <img src={src(m.url)} alt={m.alt ?? ""} loading="lazy" className={`block w-full ${shown.length === 1 ? "aspect-[16/9] object-contain" : `${shown.length === 3 && i === 0 ? "h-full min-h-[200px]" : "h-[100px]"} object-cover`}`} />
          {m.type !== "photo" ? (
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-black/60 text-white">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                  <path d="M4 2.5v9l7.5-4.5z" fill="currentColor" />
                </svg>
              </span>
            </span>
          ) : null}
        </a>
      ))}
    </div>
  );
}

/**
 * The original post, drawn as X's display requirements ask: the author's picture on the left,
 * display name and @username linking to their profile, the text unchanged with its links, the X
 * logo top right, and the time linking to the post with "View on X" beside it. Its photos and the
 * post it quotes come with it, and the whole card opens the post, as X asks on touch screens.
 */
export function XPost({ post }: { post: XPostData }) {
  const profile = post.handle ? `https://x.com/${post.handle}` : null;
  const when = new Date(post.at);
  const time = `${when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · ${when.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
  const open = (e: React.MouseEvent) => {
    // Links inside the card go where they point; anywhere else opens the post.
    if ((e.target as HTMLElement).closest("a") || !post.url) return;
    window.open(post.url, "_blank", "noopener,noreferrer");
  };
  return (
    <figure onClick={open} className={`mt-4 rounded-2xl border border-line px-4 py-3 transition-colors duration-200 ${post.url ? "cursor-pointer hover:border-line-strong" : ""}`}>
      <div className="flex items-start gap-2.5">
        {profile ? (
          <a href={profile} target="_blank" rel="noreferrer" className="shrink-0">
            <Avatar src={post.avatar} name={post.name} size={36} />
          </a>
        ) : (
          <Avatar src={post.avatar} name={post.name} size={36} />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <a href={profile ?? undefined} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-baseline gap-1.5 leading-5">
              <span className="truncate text-[14px] font-bold text-fg hover:underline">{post.name}</span>
              {post.handle ? <span className="truncate text-[13.5px] text-faint">@{post.handle}</span> : null}
            </a>
            {post.url ? (
              <a href={post.url} target="_blank" rel="noreferrer" aria-label="View on X" className="text-fg">
                <XLogo size={15} />
              </a>
            ) : (
              <span className="text-fg">
                <XLogo size={15} />
              </span>
            )}
          </div>
          <PostText text={post.text} entities={post.entities} />
          {post.media && post.media.length > 0 ? <PostMedia media={post.media} url={post.url} /> : null}
          {post.quoted ? (
            <a href={post.quoted.url} target="_blank" rel="noreferrer" className="mt-2.5 block rounded-xl border border-line px-3 py-2 hover:border-line-strong">
              <span className="label">Quoting</span>
              <span className="mt-0.5 line-clamp-4 block whitespace-pre-line text-[13.5px] leading-5 text-fg/90">{unescape(post.quoted.text)}</span>
            </a>
          ) : null}
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[12.5px] text-faint">
            {post.url ? (
              <a href={post.url} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                {time}
              </a>
            ) : (
              <span>{time}</span>
            )}
            {post.url ? (
              <>
                <span>·</span>
                <a href={post.url} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                  View on X
                </a>
              </>
            ) : null}
          </p>
        </div>
      </div>
    </figure>
  );
}
