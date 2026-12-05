import { getDb } from "@/lib/db";

/** Save the owner's home layout and module settings. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { layout?: unknown; config?: unknown } | null;
  if (!body || !Array.isArray(body.layout) || body.layout.length > 40) return Response.json({ error: "Bad layout" }, { status: 400 });
  const layout = body.layout
    .filter((l): l is { i: string; x: number; y: number; w: number; h: number } => typeof l?.i === "string" && [l.x, l.y, l.w, l.h].every((n) => Number.isFinite(n)))
    .map(({ i, x, y, w, h }) => ({ i: i.slice(0, 40), x, y, w, h }));
  const config = typeof body.config === "object" && body.config !== null ? body.config : {};
  await (await getDb()).query(
    `insert into app_settings (key, value, updated_at) values ('home2', $1::jsonb, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify({ layout, config })],
  );
  return Response.json({ ok: true });
}
