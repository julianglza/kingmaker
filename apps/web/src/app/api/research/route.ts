import Anthropic from "@anthropic-ai/sdk";
import { llmCost, release, reserve, settle } from "@app/core";
import { getDb } from "@/lib/db";
import { writer } from "@/lib/viewer";
import { RESEARCH_MODEL, RESEARCH_TOOLS, researchSystem, runResearchTool } from "@/lib/research";

const MAX_TOKENS = 6000;
const MAX_STEPS = 10;

interface Turn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Research agent. Runs Claude in a tool loop over the feed and market data and streams one JSON
 * object per line: {type:"delta"} as text is written, {type:"tool"} when it looks something up,
 * {type:"chart"} when it draws, {type:"error"}, and a final {type:"done"} with the cost.
 * Every model call is reserved against the LLM budget first.
 */
export async function POST(request: Request) {
  // Each question is paid for; guests and the waitlist can look but not ask.
  const { deny } = await writer("Sign in to ask questions.");
  if (deny) return deny;
  const body = (await request.json().catch(() => null)) as { messages?: Turn[] } | null;
  const turns = (body?.messages ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (turns.length === 0 || turns[turns.length - 1]!.role !== "user") return Response.json({ error: "Ask a question." }, { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      let cost = 0;
      let steps = 0;
      try {
        const db = await getDb();
        if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set.");
        const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
        const system = researchSystem(new Date().toISOString().slice(0, 10));
        const messages: Anthropic.MessageParam[] = turns;

        for (; steps < MAX_STEPS; steps++) {
          const promptChars = system.length + JSON.stringify(messages).length + JSON.stringify(RESEARCH_TOOLS).length;
          const worstCase = llmCost(RESEARCH_MODEL, { inputTokens: Math.ceil(promptChars / 3) + 500, outputTokens: MAX_TOKENS });
          const hold = await reserve(db, "anthropic", "research", worstCase, {}, { model: RESEARCH_MODEL, step: steps });
          if (!hold.ok) {
            send({ type: "error", message: `The Claude budget for ${hold.reason === "daily" ? "today" : "this month"} is used up. Raise it in Settings.` });
            break;
          }
          let res: Anthropic.Message;
          try {
            const run = client.messages.stream({
              model: RESEARCH_MODEL,
              max_tokens: MAX_TOKENS,
              system,
              tools: RESEARCH_TOOLS,
              output_config: { effort: "medium" },
              // The system prompt, tools and earlier steps repeat on every loop: cache them.
              cache_control: { type: "ephemeral" },
              messages,
            });
            run.on("text", (delta) => send({ type: "delta", text: delta }));
            res = await run.finalMessage();
          } catch (err) {
            await release(db, hold.reservation, "request failed");
            throw err;
          }
          const spent = llmCost(RESEARCH_MODEL, {
            inputTokens: res.usage.input_tokens,
            outputTokens: res.usage.output_tokens,
            cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
            cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
          });
          await settle(db, hold.reservation, spent, { stopReason: res.stop_reason, cacheRead: res.usage.cache_read_input_tokens ?? 0 });
          cost += spent;

          if (res.stop_reason === "refusal") {
            send({ type: "error", message: "The model declined to answer that." });
            break;
          }
          if (res.stop_reason === "max_tokens") send({ type: "error", message: "The answer was cut off for length." });
          if (res.stop_reason !== "tool_use") break;

          // The whole reply, thinking included, goes back unchanged before the tool results.
          messages.push({ role: "assistant", content: res.content });
          const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
          for (const call of calls) if (call.name !== "show_chart") send({ type: "tool", name: call.name, input: call.input });
          // Lookups that do not depend on each other run together.
          const results = await Promise.all(
            calls.map(async (call): Promise<Anthropic.ToolResultBlockParam> => {
              try {
                const out = await runResearchTool(call.name, call.input as Record<string, unknown>);
                if (out.chart) send({ type: "chart", chart: out.chart });
                return { type: "tool_result", tool_use_id: call.id, content: out.result };
              } catch (err) {
                return { type: "tool_result", tool_use_id: call.id, is_error: true, content: err instanceof Error ? err.message : "Tool failed" };
              }
            }),
          );
          messages.push({ role: "user", content: results });
          send({ type: "break" });
        }
        if (steps >= MAX_STEPS) send({ type: "error", message: "Stopped after many lookups. Try a narrower question." });
      } catch (err) {
        send({ type: "error", message: err instanceof Error ? err.message : "Something went wrong." });
      }
      send({ type: "done", cost, steps: steps + 1 });
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
