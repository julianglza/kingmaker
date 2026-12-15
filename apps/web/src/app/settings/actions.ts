"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { inviteFromWaitlist, setAccess } from "@/lib/account";
import { setFeedbackDone } from "@/lib/feedback";
import { setBudgetLimits } from "@/lib/sources";
import { canSave, isAdmin, ownerOf, viewer } from "@/lib/viewer";

const KINDS = ["price_cross", "pct_move", "new_call", "source_post", "call_resolved"] as const;
const UUID = /^[0-9a-f-]{36}$/;
const MAX_ALERTS = 100;

export async function createAlert(form: FormData): Promise<void> {
  const v = await viewer();
  if (!canSave(v)) return;
  const kind = String(form.get("kind"));
  if (!KINDS.includes(kind as (typeof KINDS)[number])) return;
  const priced = kind === "price_cross" || kind === "pct_move";
  // Only the fields that belong to the chosen kind are kept, whatever else was sent.
  const assetId = kind !== "source_post" && UUID.test(String(form.get("asset"))) ? String(form.get("asset")) : null;
  const sourceId = !priced && UUID.test(String(form.get("source"))) ? String(form.get("source")) : null;
  const value = Number(form.get("value"));
  const rule: Record<string, unknown> = {};
  if (kind === "price_cross") {
    if (!assetId || !Number.isFinite(value) || !(value > 0)) return;
    rule.price = value;
    rule.direction = form.get("direction") === "below" ? "below" : "above";
  }
  if (kind === "pct_move") {
    if (!assetId || !Number.isFinite(value) || !(value > 0) || value > 1000) return;
    rule.percent = value;
  }
  if (kind === "source_post" && !sourceId) return;
  const db = await getDb();
  // Every alert is checked on each refresh, so one account keeps to a sensible number of them.
  await db.query(
    `insert into alerts (user_id, kind, asset_id, source_id, rule)
     select $1, $2, $3, $4, $5::jsonb where (select count(*) from alerts where user_id is not distinct from $1) < $6`,
    [ownerOf(v), kind, assetId, sourceId, JSON.stringify(rule), MAX_ALERTS],
  );
  revalidatePath("/settings");
}

export async function toggleAlert(form: FormData): Promise<void> {
  const id = String(form.get("id"));
  if (!UUID.test(id)) return;
  const v = await viewer();
  if (!canSave(v)) return;
  await (await getDb()).query(`update alerts set enabled = not enabled where id = $1 and user_id is not distinct from $2`, [id, ownerOf(v)]);
  revalidatePath("/settings");
}

export async function deleteAlert(form: FormData): Promise<void> {
  const id = String(form.get("id"));
  if (!UUID.test(id)) return;
  const v = await viewer();
  if (!canSave(v)) return;
  await (await getDb()).query(`delete from alerts where id = $1 and user_id is not distinct from $2`, [id, ownerOf(v)]);
  revalidatePath("/settings");
}

/** Change a provider's daily and monthly limits. Returns false when the input is not two non-negative numbers. */
export async function updateLimits(provider: string, daily: number, monthly: number): Promise<boolean> {
  if (!isAdmin(await viewer())) return false;
  if (typeof provider !== "string" || typeof daily !== "number" || typeof monthly !== "number") return false;
  if (!Number.isFinite(daily) || !Number.isFinite(monthly) || daily < 0 || monthly < 0) return false;
  const ok = await setBudgetLimits(provider, daily, monthly);
  revalidatePath("/settings");
  return ok;
}

/** Let someone in from the waitlist, or send them back. Admin only. */
export async function setMemberAccess(userId: string, access: "active" | "waitlist"): Promise<boolean> {
  const v = await viewer();
  if (v.kind !== "user" || !v.admin || !UUID.test(userId) || (access !== "active" && access !== "waitlist")) return false;
  await setAccess(userId, access);
  revalidatePath("/settings");
  return true;
}

/** Invite an address from the waitlist. Admin only. */
export async function inviteWaitlisted(id: string): Promise<void> {
  if (!isAdmin(await viewer())) return;
  await inviteFromWaitlist(id);
  revalidatePath("/settings");
}

/** Mark a source request or a piece of feedback done, or open again. The admin's. */
export async function markFeedback(id: string, done: boolean): Promise<void> {
  if (typeof id !== "string" || typeof done !== "boolean" || !isAdmin(await viewer())) return;
  await setFeedbackDone(id, done);
  revalidatePath("/settings");
}
