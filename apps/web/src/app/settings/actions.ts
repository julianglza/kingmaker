"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { setBudgetLimits } from "@/lib/sources";

const KINDS = ["price_cross", "pct_move", "new_call", "source_post", "call_resolved"] as const;
const UUID = /^[0-9a-f-]{36}$/;

export async function createAlert(form: FormData): Promise<void> {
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
  await db.query(`insert into alerts (kind, asset_id, source_id, rule) values ($1, $2, $3, $4::jsonb)`, [kind, assetId, sourceId, JSON.stringify(rule)]);
  revalidatePath("/settings");
}

export async function toggleAlert(form: FormData): Promise<void> {
  const id = String(form.get("id"));
  if (!UUID.test(id)) return;
  await (await getDb()).query(`update alerts set enabled = not enabled where id = $1`, [id]);
  revalidatePath("/settings");
}

export async function deleteAlert(form: FormData): Promise<void> {
  const id = String(form.get("id"));
  if (!UUID.test(id)) return;
  await (await getDb()).query(`delete from alerts where id = $1`, [id]);
  revalidatePath("/settings");
}

/** Change a provider's daily and monthly limits. Returns false when the input is not two non-negative numbers. */
export async function updateLimits(provider: string, daily: number, monthly: number): Promise<boolean> {
  if (typeof provider !== "string" || typeof daily !== "number" || typeof monthly !== "number") return false;
  if (!Number.isFinite(daily) || !Number.isFinite(monthly) || daily < 0 || monthly < 0) return false;
  const ok = await setBudgetLimits(provider, daily, monthly);
  revalidatePath("/settings");
  return ok;
}
