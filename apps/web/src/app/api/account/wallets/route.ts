import { getDb } from "@/lib/db";
import { ownerOf, writer } from "@/lib/viewer";

const UUID = /^[0-9a-f-]{36}$/;

/** Make a wallet the primary one: its holdings are the ones shown. */
export async function PATCH(request: Request) {
  const { v, deny } = await writer();
  if (deny) return deny;
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" && UUID.test(body.id) ? body.id : null;
  if (!id) return Response.json({ error: "Unknown wallet." }, { status: 400 });
  const owner = ownerOf(v);
  const db = await getDb();
  await db.tx(async (q) => {
    const { rows } = await q.query(`select 1 from wallets where id = $1 and user_id is not distinct from $2`, [id, owner]);
    if (rows.length === 0) return;
    await q.query(`update wallets set is_primary = (id = $1) where user_id is not distinct from $2`, [id, owner]);
  });
  return Response.json({ ok: true });
}

/** Stop watching a wallet. The one used to sign in stays: it is how the account is reached. */
export async function DELETE(request: Request) {
  const { v, deny } = await writer();
  if (deny) return deny;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID.test(id)) return Response.json({ error: "Unknown wallet." }, { status: 400 });
  const owner = ownerOf(v);
  const db = await getDb();
  await db.tx(async (q) => {
    const { rows } = await q.query<{ is_primary: boolean }>(`delete from wallets where id = $1 and user_id is not distinct from $2 and not verified returning is_primary`, [id, owner]);
    // The primary went: the next wallet takes its place.
    if (rows[0]?.is_primary) {
      await q.query(
        `update wallets set is_primary = true where id = (select id from wallets where user_id is not distinct from $1 order by verified desc, created_at limit 1)`,
        [owner],
      );
    }
  });
  return Response.json({ ok: true });
}
