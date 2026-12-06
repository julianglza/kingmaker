import { query } from "@/lib/db";
import { canSave, ownerOf, viewer } from "@/lib/viewer";

const UUID = /^[0-9a-f-]{36}$/;

interface Saved {
  role: "user" | "assistant";
  content: { text?: string; parts?: unknown[]; steps?: unknown[]; sources?: unknown[]; error?: string; ms?: number };
  cost_usd: number;
}

/**
 * The viewer's research conversations. With no id: the most recent, for the history list. With
 * `?id=`: that conversation's messages as the reader saw them (the replay transcript stays on the
 * server). Guests have none.
 */
export async function GET(request: Request) {
  const v = await viewer();
  if (!canSave(v)) return Response.json({ threads: [] });
  const owner = ownerOf(v);
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    if (!UUID.test(id)) return Response.json({ error: "Unknown conversation." }, { status: 404 });
    const rows = await query<Saved>(
      `select m.role, m.content, m.cost_usd::float8 as cost_usd from research_messages m join research_threads t on t.id = m.thread_id
        where t.id = $1 and t.user_id is not distinct from $2 order by m.created_at`,
      [id, owner],
    );
    if (rows.length === 0) return Response.json({ error: "Unknown conversation." }, { status: 404 });
    return Response.json({
      id,
      messages: rows.map((r) =>
        r.role === "user"
          ? { role: "user", parts: [{ type: "text", text: r.content.text ?? "" }], steps: [] }
          : { role: "assistant", parts: r.content.parts ?? [], steps: r.content.steps ?? [], sources: r.content.sources ?? [], error: r.content.error, cost: r.cost_usd, ms: r.content.ms },
      ),
    });
  }
  const threads = await query<{ id: string; title: string | null; updated_at: string; turns: number }>(
    `select t.id, t.title, t.updated_at, (select count(*)::int from research_messages m where m.thread_id = t.id and m.role = 'user') as turns
       from research_threads t where t.user_id is not distinct from $1 order by t.updated_at desc limit 30`,
    [owner],
  );
  return Response.json({ threads });
}

/** Delete one of the viewer's conversations. */
export async function DELETE(request: Request) {
  const v = await viewer();
  if (!canSave(v)) return Response.json({ error: "Sign in first." }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID.test(id)) return Response.json({ error: "Unknown conversation." }, { status: 404 });
  await query(`delete from research_threads where id = $1 and user_id is not distinct from $2`, [id, ownerOf(v)]);
  return Response.json({ ok: true });
}
