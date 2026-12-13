import { saveHome } from "@/lib/account";
import { ownerOf, writer } from "@/lib/viewer";

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

/** Save the viewer's home layout and module settings. */
export async function POST(request: Request) {
  const { v, deny } = await writer();
  if (deny) return deny;
  const body = (await request.json().catch(() => null)) as { layout?: unknown; config?: unknown } | null;
  if (!body || !Array.isArray(body.layout) || body.layout.length > 40) return Response.json({ error: "Bad layout" }, { status: 400 });
  const layout = body.layout
    .filter((l): l is { i: string; x: number; y: number; w: number; h: number } => typeof l?.i === "string" && [l.x, l.y, l.w, l.h].every((n) => Number.isFinite(n)))
    .map(({ i, x, y, w, h }) => ({ i: i.slice(0, 40), x: clamp(x, 0, 48), y: clamp(y, 0, 2000), w: clamp(w, 1, 48), h: clamp(h, 1, 200) }));
  const config = typeof body.config === "object" && body.config !== null && !Array.isArray(body.config) ? body.config : {};
  // Module settings are a few short values each; anything large is not a layout.
  if (JSON.stringify(config).length > 20_000) return Response.json({ error: "Bad layout" }, { status: 400 });
  await saveHome(ownerOf(v), { layout, config } as never);
  return Response.json({ ok: true });
}
