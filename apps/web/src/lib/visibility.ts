import "server-only";
import { cache } from "react";
import { getDb, query } from "./db";
import { ownerOf, viewer } from "./viewer";

/**
 * What a person sees. Every source is read once, for everyone; each person can then hide single
 * sources, or a whole group (an X list, a show's feed, the traders, the newsletter inbox), from
 * their own feed, research and briefs. The admin's mute is different: it removes a source for
 * everyone, and stops it being read.
 */

const NOBODY = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The sources an owner has hidden: the ones hidden one by one, and those whose every feed is hidden. */
export async function hiddenSourcesFor(owner: string | null): Promise<string[]> {
  if (owner === NOBODY) return [];
  const rows = await query<{ id: string }>(
    `with mine as (select kind, ref_id from user_hidden where user_id is not distinct from $1)
     select ref_id as id from mine where kind = 'source'
     union
     select fs.source_id from feed_sources fs
      group by fs.source_id
     having bool_and(fs.feed_id in (select ref_id from mine where kind = 'feed'))`,
    [owner],
  );
  return rows.map((r) => r.id);
}

/** The viewer's hidden sources, worked out once per request. A guest has hidden nothing. */
export const hiddenSources = cache(async (): Promise<string[]> => hiddenSourcesFor(ownerOf(await viewer())));

/**
 * SQL for "shown to this person": the source, and the guest speaking on a show if there is one,
 * are neither muted for everyone nor hidden by them. `n` is the $ index of the hidden ids.
 */
export function shown(n: number, src = "src", speaker: string | null = "p"): string {
  const own = `not ${src}.muted and not (${src}.id = any($${n}::uuid[]))`;
  if (!speaker) return own;
  return `${own} and not coalesce(${speaker}.muted, false) and not coalesce(${speaker}.id = any($${n}::uuid[]), false)`;
}

/** What one person has hidden, as the Sources page shows it. */
export async function myHidden(owner: string | null): Promise<{ sources: Set<string>; feeds: Set<string> }> {
  if (owner === NOBODY) return { sources: new Set(), feeds: new Set() };
  const rows = await query<{ kind: "source" | "feed"; ref_id: string }>(`select kind, ref_id from user_hidden where user_id is not distinct from $1`, [owner]);
  return {
    sources: new Set(rows.filter((r) => r.kind === "source").map((r) => r.ref_id)),
    feeds: new Set(rows.filter((r) => r.kind === "feed").map((r) => r.ref_id)),
  };
}

/** Hide or show one source, or a whole feed, for one person. */
export async function setHidden(owner: string | null, kind: "source" | "feed", id: string, hidden: boolean): Promise<boolean> {
  if (owner === NOBODY || !UUID.test(id) || (kind !== "source" && kind !== "feed")) return false;
  const db = await getDb();
  if (hidden) {
    await db.query(
      `insert into user_hidden (user_id, kind, ref_id) select $1, $2, $3
        where exists (select 1 from ${kind === "source" ? "sources" : "feeds"} where id = $3)
       on conflict do nothing`,
      [owner, kind, id],
    );
  } else {
    await db.query(`delete from user_hidden where user_id is not distinct from $1 and kind = $2 and ref_id = $3`, [owner, kind, id]);
  }
  return true;
}
