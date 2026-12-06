import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { llmCost, release, reserve, settle, WEB_SEARCH_USD, type Db } from "@app/core";
import { storiesOf } from "./brief-shape";
import { query } from "./db";
import { latestBriefs } from "./queries";
import { RESEARCH_MODEL, RESEARCH_TOOLS, researchSystem, runResearchTool, WEB_SEARCH_TOOL, type ChartSpec, type ResearchContext } from "./research";

/**
 * The research agent's loop, shared by the API route and the agent checks, so both run exactly the
 * same agent. It streams events through `send` and returns what was said and what it cost.
 */

const MAX_TOKENS = 8000;
const MAX_STEPS = 10;

/** Web search is on unless turned off, and turns itself off for the process if the account lacks it. */
let webSearch = process.env.RESEARCH_WEB_SEARCH !== "off";

export type Part = { type: "text"; text: string } | { type: "chart"; chart: ChartSpec };
export interface Source {
  url: string;
  title: string;
}
export interface Step {
  name: string;
  input: Record<string, unknown>;
}
/** What is saved for an assistant turn: what the reader saw, and the exact transcript to replay. */
export interface AssistantContent {
  parts: Part[];
  steps: Step[];
  sources: Source[];
  error?: string;
  transcript: Anthropic.Beta.BetaMessageParam[];
  /** How long the answer took, in milliseconds. */
  ms?: number;
}
export interface UserContent {
  text: string;
  param: Anthropic.Beta.BetaMessageParam;
}

/**
 * Earlier turns of a conversation, replayed exactly as they ran. A question that never got an
 * answer (it failed, or was stopped before the model said anything) is left out with its empty
 * reply, so the next answer does not pick it up and answer two questions at once.
 */
export function replay(rows: { role: "user" | "assistant"; content: UserContent | AssistantContent }[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.role !== "user") continue;
    const reply = rows[i + 1]?.role === "assistant" ? (rows[i + 1]!.content as AssistantContent) : null;
    const transcript = reply?.transcript ?? [];
    if (transcript.length === 0) continue;
    out.push((row.content as UserContent).param, ...transcript);
  }
  return out;
}

/** What the agent knows about the person asking and their day. */
export async function contextFor(owner: string | null): Promise<ResearchContext> {
  const [wallets, brief] = await Promise.all([
    query<{ n: number }>(`select count(*)::int as n from wallets where user_id is not distinct from $1 and network in ('solana', 'ethereum')`, [owner]),
    latestBriefs(1).then((b) => b[0]),
  ]);
  const data = brief?.data;
  return {
    owner,
    hasWallet: (wallets[0]?.n ?? 0) > 0,
    brief: data
      ? {
          date: brief.brief_date,
          headline: data.headline,
          points: data.bullets ?? [data.summary],
          stories: storiesOf(data).map((s) => ({ title: s.title, line: s.card ?? s.note })),
        }
      : null,
  };
}

/** Cost at the model that answered (a refusal may be re-run on a fallback model), plus web searches. */
function costOf(res: Anthropic.Beta.BetaMessage): number {
  const tokens = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0, cacheReadTokens: res.usage.cache_read_input_tokens ?? 0 };
  let cost: number;
  try {
    cost = llmCost(res.model, tokens);
  } catch {
    cost = llmCost(RESEARCH_MODEL, tokens);
  }
  return cost + (res.usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD;
}

/** The web pages an answer cited, once each, for showing under it. */
function citations(content: Anthropic.Beta.BetaContentBlock[]): Source[] {
  const out = new Map<string, Source>();
  for (const block of content) {
    if (block.type !== "text") continue;
    for (const c of block.citations ?? []) if (c.type === "web_search_result_location" && c.url) out.set(c.url, { url: c.url, title: c.title ?? new URL(c.url).hostname });
  }
  return [...out.values()];
}

/** Every page web search returned in a reply, by address, so a page the answer links to can be named. */
function searchResults(content: Anthropic.Beta.BetaContentBlock[], into: Map<string, string>) {
  for (const block of content) {
    if (block.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
    for (const r of block.content) if (r.type === "web_search_result" && r.url) into.set(r.url, r.title || r.url);
  }
}

/** Pages from the web search that the answer linked in its text rather than cited. */
function linked(parts: Part[], results: Map<string, string>): Source[] {
  const out: Source[] = [];
  for (const p of parts) {
    if (p.type !== "text") continue;
    for (const m of p.text.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) {
      const url = m[1]!;
      if (results.has(url)) out.push({ url, title: results.get(url)! });
    }
  }
  return out;
}

/** A sentence a reader can act on, instead of the API's raw error. */
export function explain(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Claude rejected the API key. Update ANTHROPIC_API_KEY in .env and restart the app.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This Claude API key is not allowed to use that model or feature.";
  if (err instanceof Anthropic.RateLimitError) return "Claude is busy right now. Try again in a moment.";
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check the connection and try again.";
  if (err instanceof Anthropic.APIError) return `Claude returned an error${err.status ? ` (${err.status})` : ""}. Try again.`;
  return err instanceof Error ? err.message : "Something went wrong.";
}

/** The user message for a question, with the time it was asked (kept out of the cached system prompt). */
export function questionParam(question: string, now = new Date()): Anthropic.Beta.BetaMessageParam {
  return { role: "user", content: [{ type: "text", text: question }, { type: "text", text: `(Asked ${now.toISOString().slice(0, 16).replace("T", " ")} UTC.)` }] };
}

/**
 * Answer one question: the model in a tool loop over the feed, the person's holdings and market
 * data. Every model call is reserved against the Claude budget first. Events stream through `send`:
 * delta, tool, chart, sources, break and error.
 */
export async function runResearch(opts: {
  db: Db;
  ctx: ResearchContext;
  history: Anthropic.Beta.BetaMessageParam[];
  question: Anthropic.Beta.BetaMessageParam;
  send: (event: Record<string, unknown>) => void;
  signal?: AbortSignal;
}): Promise<{ saved: AssistantContent; cost: number; steps: number }> {
  const { db, ctx, send, signal } = opts;
  const started = Date.now();
  const system = researchSystem(new Date().toISOString().slice(0, 10), ctx);
  const saved: AssistantContent = { parts: [], steps: [], sources: [], transcript: [] };
  const messages: Anthropic.Beta.BetaMessageParam[] = [...opts.history, opts.question];
  let cost = 0;
  let steps = 0;
  let fresh = true;
  const pages = new Map<string, string>();
  const fail = (message: string) => {
    saved.error = message;
    send({ type: "error", message });
  };
  try {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set.");
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    for (; steps < MAX_STEPS; steps++) {
      // Stopped by the reader: no more paid steps.
      if (signal?.aborted) {
        saved.error = "Stopped.";
        break;
      }
      const tools: Anthropic.Beta.BetaToolUnion[] = webSearch ? [...RESEARCH_TOOLS, WEB_SEARCH_TOOL] : RESEARCH_TOOLS;
      const promptChars = system.length + JSON.stringify(messages).length + JSON.stringify(tools).length;
      const worstCase = llmCost(RESEARCH_MODEL, { inputTokens: Math.ceil(promptChars / 3) + 500, outputTokens: MAX_TOKENS }) + (webSearch ? (WEB_SEARCH_TOOL.max_uses ?? 3) * WEB_SEARCH_USD : 0);
      const hold = await reserve(db, "anthropic", "research", worstCase, {}, { model: RESEARCH_MODEL, step: steps });
      if (!hold.ok) {
        fail(`The Claude budget for ${hold.reason === "daily" ? "today" : "this month"} is used up. Raise it in Settings.`);
        break;
      }
      let res: Anthropic.Beta.BetaMessage;
      try {
        const run = client.beta.messages.stream({
          model: RESEARCH_MODEL,
          max_tokens: MAX_TOKENS,
          system,
          tools,
          output_config: { effort: "medium" },
          // A policy decline is retried on the server's default fallback model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          // The system prompt, tools and earlier steps repeat on every loop and follow-up: cache them.
          cache_control: { type: "ephemeral" },
          messages,
        });
        run.on("text", (delta) => {
          if (fresh) saved.parts.push({ type: "text", text: "" });
          fresh = false;
          const last = saved.parts[saved.parts.length - 1];
          if (last?.type === "text") last.text += delta;
          send({ type: "delta", text: delta });
        });
        res = await run.finalMessage();
      } catch (err) {
        await release(db, hold.reservation, "request failed");
        // An account without web search: drop it and ask again without it.
        if (webSearch && err instanceof Anthropic.BadRequestError && /web[_ ]search/i.test(err.message)) {
          webSearch = false;
          steps--;
          continue;
        }
        throw err;
      }
      const spent = costOf(res);
      await settle(db, hold.reservation, spent, { stopReason: res.stop_reason, model: res.model, cacheRead: res.usage.cache_read_input_tokens ?? 0 });
      cost += spent;

      searchResults(res.content, pages);
      const found = citations(res.content).filter((s) => !saved.sources.some((x) => x.url === s.url));
      if (found.length) {
        saved.sources.push(...found);
        send({ type: "sources", sources: saved.sources });
      }
      for (const block of res.content) {
        if (block.type === "server_tool_use") {
          const step = { name: block.name, input: (block.input ?? {}) as Record<string, unknown> };
          saved.steps.push(step);
          send({ type: "tool", ...step });
        }
      }

      if (res.stop_reason === "refusal") {
        fail("The model declined to answer that.");
        break;
      }
      if (res.stop_reason === "max_tokens") {
        fail("The answer was cut off for length.");
        break;
      }
      // The whole reply, thinking included, goes back unchanged.
      messages.push({ role: "assistant", content: res.content });
      saved.transcript.push({ role: "assistant", content: res.content });
      // A long server-side search pauses the turn; send it back as it is to let it finish.
      if (res.stop_reason === "pause_turn") continue;
      if (res.stop_reason !== "tool_use") break;

      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      for (const call of calls) {
        if (call.name === "show_chart") continue;
        const step = { name: call.name, input: call.input as Record<string, unknown> };
        saved.steps.push(step);
        send({ type: "tool", ...step });
      }
      // Lookups that do not depend on each other run together.
      const results = await Promise.all(
        calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          try {
            const out = await runResearchTool(call.name, call.input as Record<string, unknown>, ctx);
            if (out.chart) {
              saved.parts.push({ type: "chart", chart: out.chart });
              fresh = true;
              send({ type: "chart", chart: out.chart });
            }
            return { type: "tool_result", tool_use_id: call.id, content: out.result };
          } catch (err) {
            return { type: "tool_result", tool_use_id: call.id, is_error: true, content: err instanceof Error ? err.message : "Tool failed" };
          }
        }),
      );
      messages.push({ role: "user", content: results });
      saved.transcript.push({ role: "user", content: results });
      // After a tool round the next text starts a new paragraph rather than joining the last one.
      fresh = true;
      send({ type: "break" });
    }
    if (steps >= MAX_STEPS) fail("Stopped after many lookups. Try a narrower question.");
    const more = linked(saved.parts, pages).filter((s, i, all) => !saved.sources.some((x) => x.url === s.url) && all.findIndex((y) => y.url === s.url) === i);
    if (more.length) {
      saved.sources.push(...more);
      send({ type: "sources", sources: saved.sources });
    }
  } catch (err) {
    fail(explain(err));
  }
  saved.ms = Date.now() - started;
  return { saved, cost, steps: steps + 1 };
}
