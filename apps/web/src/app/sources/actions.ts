"use server";

import { revalidatePath } from "next/cache";
import { canSave, isAdmin, ownerOf, viewer } from "@/lib/viewer";
import { setHidden } from "@/lib/visibility";
import { addFeed, askForCastDraft, cleanCast, dismissConfirmation, isUuid, removeEmptyFeed, renameFeed, saveCast, setFeedEnabled, setSourceMuted, type AddFeedResult } from "@/lib/sources";

export async function muteSource(id: string, muted: boolean): Promise<boolean> {
  if (!isUuid(id) || typeof muted !== "boolean" || !isAdmin(await viewer())) return false;
  const ok = await setSourceMuted(id, muted);
  revalidatePath("/sources");
  revalidatePath(`/source/${id}`);
  return ok;
}

/** Hide a source, or a whole group (a feed), from the viewer's own feed. Changes nothing for anyone else. */
export async function hideForMe(kind: "source" | "feed", id: string, hidden: boolean): Promise<boolean> {
  if ((kind !== "source" && kind !== "feed") || !isUuid(id) || typeof hidden !== "boolean") return false;
  const v = await viewer();
  if (!canSave(v)) return false;
  return setHidden(ownerOf(v), kind, id, hidden);
}

export async function enableFeed(id: string, enabled: boolean): Promise<boolean> {
  if (!isUuid(id) || typeof enabled !== "boolean" || !isAdmin(await viewer())) return false;
  const ok = await setFeedEnabled(id, enabled);
  revalidatePath("/sources");
  return ok;
}

export async function createFeed(kind: string, input: string, opts: { uploads?: string; name?: string } = {}): Promise<AddFeedResult> {
  if (!isAdmin(await viewer())) return { ok: false, error: "Only the admin can add sources" };
  if (typeof kind !== "string" || typeof input !== "string") return { ok: false, error: "Enter an address" };
  const options = {
    uploads: typeof opts?.uploads === "string" ? opts.uploads : undefined,
    name: typeof opts?.name === "string" ? opts.name : undefined,
  };
  const result = await addFeed(kind, input, options);
  if (result.ok) revalidatePath("/sources");
  return result;
}

export async function changeFeedName(id: string, name: string): Promise<boolean> {
  if (!isUuid(id) || typeof name !== "string" || !isAdmin(await viewer())) return false;
  const ok = await renameFeed(id, name);
  revalidatePath("/sources");
  return ok;
}

export async function confirmationDone(id: string): Promise<boolean> {
  if (!isUuid(id) || !isAdmin(await viewer())) return false;
  const ok = await dismissConfirmation(id);
  revalidatePath("/sources");
  return ok;
}

export async function removeFeed(id: string): Promise<boolean> {
  if (!isUuid(id) || !isAdmin(await viewer())) return false;
  const ok = await removeEmptyFeed(id);
  revalidatePath("/sources");
  return ok;
}

export async function saveShowCast(id: string, cast: unknown): Promise<boolean> {
  if (!isUuid(id) || !isAdmin(await viewer())) return false;
  const cleaned = cleanCast(cast);
  if (!cleaned) return false;
  const ok = await saveCast(id, cleaned);
  revalidatePath(`/source/${id}`);
  return ok;
}

export async function redraftShowCast(id: string): Promise<boolean> {
  if (!isUuid(id) || !isAdmin(await viewer())) return false;
  const ok = await askForCastDraft(id);
  revalidatePath(`/source/${id}`);
  return ok;
}
