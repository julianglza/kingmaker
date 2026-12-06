import type { BriefData, BriefStory } from "./queries";

/**
 * The day's stories, whatever version wrote the brief. From v4 the brief writes them; older briefs
 * had separate disagreements and themes, which become split and theme stories here so every brief
 * reads the same way. A theme's ids carry no side, so they are all kept as key calls.
 */
export function storiesOf(data: BriefData): BriefStory[] {
  if (data.stories) return data.stories;
  const splits: BriefStory[] = (data.disagreements ?? []).map((d) => ({
    title: d.asset,
    kind: "split",
    asset: d.asset,
    note: d.note,
    long_ids: d.long_ids,
    short_ids: d.short_ids,
    key_ids: [...d.long_ids.slice(0, 1), ...d.short_ids.slice(0, 1)],
  }));
  const themes: BriefStory[] = (data.themes ?? []).map((t) => ({ title: t.title, kind: "theme", asset: null, note: t.text, long_ids: [], short_ids: [], key_ids: t.ids.slice(0, 3) }));
  return [...splits, ...themes].slice(0, 4);
}
