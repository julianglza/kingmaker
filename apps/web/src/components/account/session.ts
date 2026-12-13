"use client";

/**
 * Load the page again from the server after signing in or out. The person looking has changed, and
 * with them every page the browser fetched ahead of time: router.refresh() renews only the page on
 * screen, so the others would still be shown as the previous visitor saw them. Before launch that
 * is a redirect to the waitlist, which left someone who had just signed in there on a blank page.
 */
export function loadFresh(path?: string): void {
  if (path) window.location.assign(path);
  else window.location.reload();
}
