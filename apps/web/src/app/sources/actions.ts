"use server";

import { revalidatePath } from "next/cache";
import { addFeed, isUuid, removeEmptyFeed, setFeedEnabled, setSourceMuted, type AddFeedResult } from "@/lib/sources";

export async function muteSource(id: string, muted: boolean): Promise<boolean> {
  if (!isUuid(id) || typeof muted !== "boolean") return false;
  const ok = await setSourceMuted(id, muted);
  revalidatePath("/sources");
  revalidatePath(`/source/${id}`);
  return ok;
}

export async function enableFeed(id: string, enabled: boolean): Promise<boolean> {
  if (!isUuid(id) || typeof enabled !== "boolean") return false;
  const ok = await setFeedEnabled(id, enabled);
  revalidatePath("/sources");
  return ok;
}

export async function createFeed(kind: string, input: string): Promise<AddFeedResult> {
  if (typeof kind !== "string" || typeof input !== "string") return { ok: false, error: "Enter an address" };
  const result = await addFeed(kind, input);
  if (result.ok) revalidatePath("/sources");
  return result;
}

export async function removeFeed(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const ok = await removeEmptyFeed(id);
  revalidatePath("/sources");
  return ok;
}
