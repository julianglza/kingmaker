"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { canPreview, VIEW_COOKIE, viewer } from "@/lib/viewer";

/**
 * Switch the admin between their own view and a member's. Only someone who really is the admin can
 * switch; the cookie changes nothing for anyone else, and a member who sets it by hand gets nothing.
 */
export async function viewAsMember(on: boolean): Promise<boolean> {
  if (typeof on !== "boolean" || !canPreview(await viewer())) return false;
  const jar = await cookies();
  if (on) jar.set(VIEW_COOKIE, "member", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7 });
  else jar.delete(VIEW_COOKIE);
  revalidatePath("/", "layout");
  return true;
}
