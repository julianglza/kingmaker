import { saveHome } from "@/lib/account";
import { ownerOf, writer } from "@/lib/viewer";

/** Save the viewer's home layout and module settings. */
export async function POST(request: Request) {
  const { v, deny } = await writer();
  if (deny) return deny;
  const body = (await request.json().catch(() => null)) as { layout?: unknown; config?: unknown } | null;
  if (!body || !Array.isArray(body.layout) || body.layout.length > 40) return Response.json({ error: "Bad layout" }, { status: 400 });
  const layout = body.layout
    .filter((l): l is { i: string; x: number; y: number; w: number; h: number } => typeof l?.i === "string" && [l.x, l.y, l.w, l.h].every((n) => Number.isFinite(n)))
    .map(({ i, x, y, w, h }) => ({ i: i.slice(0, 40), x, y, w, h }));
  const config = typeof body.config === "object" && body.config !== null ? body.config : {};
  await saveHome(ownerOf(v), { layout, config } as never);
  return Response.json({ ok: true });
}
