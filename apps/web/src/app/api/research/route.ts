import { getDb, query } from "@/lib/db";
import { contextFor, questionParam, replay, runResearch, type AssistantContent, type UserContent } from "@/lib/research-run";
import { overAllowance, researchBlocked } from "@/lib/ai-limits";
import { ownerOf, writer } from "@/lib/viewer";

/** A conversation is replayed whole on every question; past this many it is time for a new one. */
const MAX_TURNS = 16;
const UUID = /^[0-9a-f-]{36}$/;

/**
 * Research agent. Streams one JSON object per line: {type:"thread"} first with the conversation
 * id, then the agent's events ({type:"delta"} as text is written, {type:"tool"} when it looks
 * something up, {type:"chart"} when it draws, {type:"sources"} for cited web pages, {type:"error"}),
 * and a final {type:"done"} with the cost and how long it took. Conversations are saved with the
 * full transcript (tool calls and results included), so a follow-up sees the evidence behind
 * earlier answers, not just their prose.
 */
export async function POST(request: Request) {
  // Each question is paid for; guests and the waitlist can look but not ask.
  const { v, deny } = await writer("Sign in to ask questions.");
  if (deny) return deny;
  const owner = ownerOf(v);
  const body = (await request.json().catch(() => null)) as { question?: string; threadId?: string } | null;
  const question = typeof body?.question === "string" ? body.question.trim().slice(0, 8000) : "";
  if (!question) return Response.json({ error: "Ask a question." }, { status: 400 });
  // Members' questions are capped per day, and together they keep to a share of the Claude budget.
  const blocked = await researchBlocked(v);
  if (blocked) return Response.json({ error: blocked }, { status: 429 });

  let threadId = typeof body?.threadId === "string" && UUID.test(body.threadId) ? body.threadId : null;
  let history: ReturnType<typeof replay> = [];
  if (threadId) {
    const rows = await query<{ role: "user" | "assistant"; content: UserContent | AssistantContent }>(
      `select m.role, m.content from research_messages m join research_threads t on t.id = m.thread_id
        where t.id = $1 and t.user_id is not distinct from $2 order by m.created_at`,
      [threadId, owner],
    );
    if (rows.length === 0) threadId = null;
    if (rows.filter((r) => r.role === "user").length >= MAX_TURNS) return Response.json({ error: "This conversation is long. Start a new one to keep answers sharp." }, { status: 400 });
    history = replay(rows);
  }

  const db = await getDb();
  const started = !threadId;
  if (!threadId) {
    const { rows } = await db.query<{ id: string }>(`insert into research_threads (user_id, title) values ($1, $2) returning id`, [owner, question.slice(0, 90)]);
    threadId = rows[0]!.id;
  }
  const param = questionParam(question);
  const asked = await db.query<{ id: string }>(`insert into research_messages (thread_id, user_id, role, content) values ($1, $2, 'user', $3::jsonb) returning id`, [threadId, owner, JSON.stringify({ text: question, param } satisfies UserContent)]);
  // Counted again now that this question is on record: several sent at the same moment all pass
  // the check above, and each would otherwise be answered and paid for.
  if (await overAllowance(v)) {
    await db.query(`delete from research_messages where id = $1`, [asked.rows[0]!.id]);
    if (started) await db.query(`delete from research_threads where id = $1`, [threadId]);
    return Response.json({ error: "You have asked your questions for today. More open at midnight UTC." }, { status: 429 });
  }
  const ctx = await contextFor(owner);
  const thread = threadId;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // The reader may have pressed stop and gone; the turn is still saved, so writes to a closed stream are dropped.
      const send = (event: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // closed
        }
      };
      send({ type: "thread", id: thread });
      const { saved, cost, steps } = await runResearch({ db, ctx, history, question: param, send, signal: request.signal });
      try {
        await db.query(`insert into research_messages (thread_id, user_id, role, content, citations, cost_usd) values ($1, $2, 'assistant', $3::jsonb, $4::jsonb, $5)`, [
          thread,
          owner,
          JSON.stringify(saved),
          JSON.stringify(saved.sources),
          cost,
        ]);
        await db.query(`update research_threads set updated_at = now() where id = $1`, [thread]);
      } catch {
        // The answer was already shown; failing to save it should not turn it into an error.
      }
      send({ type: "done", cost, steps, ms: saved.ms });
      try {
        controller.close();
      } catch {
        // already closed
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
