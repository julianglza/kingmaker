import { handleTaken } from "@/lib/account";
import { handleProblem } from "@/lib/identity";
import { viewer } from "@/lib/viewer";

/** Whether a handle can be used, checked as it is typed. */
export async function GET(request: Request) {
  const v = await viewer();
  if (v.kind !== "user") return Response.json({ error: "Sign in first." }, { status: 401 });
  const handle = (new URL(request.url).searchParams.get("h") ?? "").trim().replace(/^@/, "").toLowerCase();
  const problem = handleProblem(handle);
  if (problem) return Response.json({ ok: false, problem });
  if (await handleTaken(handle, v.id)) return Response.json({ ok: false, problem: "That handle is taken" });
  return Response.json({ ok: true });
}
