import "server-only";
import { latestHoldingsBrief } from "./brief-holdings";
import { storiesOf } from "./brief-shape";
import { latestBriefs } from "./queries";
import { canSave, ownerOf, type Viewer } from "./viewer";

/**
 * What the home Brief module shows: the latest brief's headline, three lines, the day's numbers,
 * its stories, and the viewer's own holdings line when they have one.
 */
export async function briefGist(v: Viewer) {
  const [latest, mine] = await Promise.all([latestBriefs(1).then((b) => b[0]), canSave(v) ? latestHoldingsBrief(ownerOf(v)) : null]);
  if (!latest) return null;
  const d = latest.data;
  const holdings = mine?.brief
    ? {
        line: mine.brief.line,
        tokens: [...mine.brief.covered, ...mine.brief.uncovered]
          .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
          .slice(0, 4)
          .map((t) => ({ symbol: t.symbol, change24h: t.change24h, longs: t.longs, shorts: t.shorts })),
      }
    : null;
  const stats = d?.stats;
  return {
    date: latest.brief_date,
    headline: d?.headline ?? latest.title,
    bullets: d?.bullets ?? [],
    // Briefs before v3 have only a paragraph.
    summary: d?.bullets?.length ? "" : (d?.summary ?? latest.content.slice(0, 400)),
    pulse: stats ? { longs: stats.longs, shorts: stats.shorts, moneyLong: stats.traderLongUsd, moneyShort: stats.traderShortUsd } : null,
    stories: d ? storiesOf(d).map((x) => ({ title: x.title, kind: x.kind, asset: x.asset, card: x.card ?? x.note, longs: x.long_ids.length, shorts: x.short_ids.length })) : [],
    holdings,
  };
}
