import { deleteAccount, handleTaken, updateProfile } from "@/lib/account";
import { handleProblem } from "@/lib/identity";
import { viewer } from "@/lib/viewer";

const signedIn = async () => {
  const v = await viewer();
  return v.kind === "user" ? v : null;
};

/** Change the name or handle; `onboard` finishes the first-visit step. */
export async function PATCH(request: Request) {
  const v = await signedIn();
  if (!v) return Response.json({ error: "Sign in first." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { displayName?: unknown; handle?: unknown; onboard?: unknown; removePhoto?: unknown } | null;
  if (!body) return Response.json({ error: "Nothing to change." }, { status: 400 });

  const displayName = typeof body.displayName === "string" ? body.displayName.trim().replace(/\s+/g, " ").slice(0, 40) : undefined;
  if (displayName !== undefined && displayName.length === 0) return Response.json({ error: "Your name can't be empty.", field: "name" }, { status: 400 });

  let handle: string | undefined;
  if (typeof body.handle === "string" && body.handle.trim() !== "") {
    handle = body.handle.trim().replace(/^@/, "").toLowerCase();
    const problem = handleProblem(handle);
    if (problem) return Response.json({ error: problem, field: "handle" }, { status: 400 });
    if (await handleTaken(handle, v.id)) return Response.json({ error: "That handle is taken", field: "handle" }, { status: 409 });
  }
  try {
    await updateProfile(v.id, { displayName, handle, onboard: body.onboard === true, avatarUrl: body.removePhoto === true ? null : undefined });
  } catch {
    // Two people claiming the same handle at once: the unique index stops the second.
    return Response.json({ error: "That handle is taken", field: "handle" }, { status: 409 });
  }
  return Response.json({ ok: true });
}

/** Close the account and everything saved with it. */
export async function DELETE() {
  const v = await signedIn();
  if (!v) return Response.json({ error: "Sign in first." }, { status: 401 });
  const result = await deleteAccount(v.id);
  if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
  return Response.json({ ok: true });
}
