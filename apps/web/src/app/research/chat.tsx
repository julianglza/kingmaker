"use client";

import { useRef, useState } from "react";
import { openSignIn } from "@/components/account/open";
import { Markdown } from "@/components/markdown";
import { AgentChart, type ChartSpec } from "./charts";
import { Attribution } from "@/components/attribution";

/** The research tools that read CoinGecko data. */
const COINGECKO_TOOLS = new Set(["market_data", "price_history", "coingecko"]);

type Part = { type: "text"; text: string } | { type: "chart"; chart: ChartSpec };

interface Step {
  name: string;
  input: Record<string, unknown>;
}

interface Message {
  role: "user" | "assistant";
  parts: Part[];
  steps: Step[];
  error?: string;
  cost?: number;
}

const SUGGESTIONS = [
  "Where do my sources and the tracked wallets disagree right now?",
  "What are my sources saying about HYPE, and what has price done since?",
  "Which guests and traders have the best record so far?",
  "Compare BTC, ETH, SOL and HYPE over the last 30 days",
];

function stepLabel(step: Step): string {
  const i = step.input;
  const first = (...keys: string[]) => keys.map((k) => i[k]).find((v) => typeof v === "string" || Array.isArray(v));
  const detail = (v: unknown) => (Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "");
  if (step.name === "search_feed") return `Searching the feed${first("asset", "source", "text") ? ` · ${detail(first("asset", "source", "text"))}` : ""}`;
  if (step.name === "track_record") return `Checking track records${i.name ? ` · ${detail(i.name)}` : ""}`;
  if (step.name === "market_data") return `Checking prices · ${detail(first("assets", "symbols"))}`;
  if (step.name === "price_history") return `Reading price history · ${detail(first("asset", "symbol"))}`;
  if (step.name === "coingecko") return `CoinGecko · ${detail(i.path)}`;
  return step.name;
}

const textOf = (m: Message) => m.parts.filter((p): p is Extract<Part, { type: "text" }> => p.type === "text").map((p) => p.text).join("\n\n");

export function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    const history: Message[] = [...messages, { role: "user", parts: [{ type: "text", text }], steps: [] }];
    setMessages([...history, { role: "assistant", parts: [], steps: [] }]);
    setInput("");
    setBusy(true);
    // After a tool round the next text starts a new paragraph rather than joining the last one.
    let fresh = true;
    const update = (fn: (m: Message) => Message) => {
      setMessages((all) => all.map((m, i) => (i === all.length - 1 ? fn(m) : m)));
      // Follow the answer only while the reader is already at the bottom.
      const el = scroller.current;
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) requestAnimationFrame(() => el.scrollTo({ top: el.scrollHeight }));
    };
    try {
      const res = await fetch("/api/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history.map((m) => ({ role: m.role, content: textOf(m) })).filter((m) => m.content) }),
      });
      if (res.status === 401) openSignIn("Sign in to ask questions.");
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? "The request failed.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as { type: string; text?: string; name?: string; input?: Record<string, unknown>; chart?: ChartSpec; message?: string; cost?: number };
          if (event.type === "delta" && event.text) {
            const startNew = fresh;
            fresh = false;
            update((m) => {
              const last = m.parts[m.parts.length - 1];
              if (!startNew && last?.type === "text") return { ...m, parts: [...m.parts.slice(0, -1), { type: "text", text: last.text + event.text }] };
              return { ...m, parts: [...m.parts, { type: "text", text: event.text! }] };
            });
          }
          if (event.type === "break") fresh = true;
          if (event.type === "tool") update((m) => ({ ...m, steps: [...m.steps, { name: event.name!, input: event.input ?? {} }] }));
          if (event.type === "chart" && event.chart) {
            fresh = true;
            update((m) => ({ ...m, parts: [...m.parts, { type: "chart", chart: event.chart! }] }));
          }
          if (event.type === "error") update((m) => ({ ...m, error: event.message }));
          if (event.type === "done") update((m) => ({ ...m, cost: event.cost }));
        }
      }
    } catch (err) {
      update((m) => ({ ...m, error: err instanceof Error ? err.message : "Something went wrong." }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel flex h-full flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-5">
        <h2 className="text-[12.5px] font-medium">Ask</h2>
        {messages.length > 0 && !busy ? (
          <button onClick={() => setMessages([])} className="tap text-[11.5px] text-muted hover:text-fg">
            New
          </button>
        ) : null}
      </div>
      <div ref={scroller} className="scroll-thin min-h-0 flex-1 px-5 py-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col justify-end">
            <p className="mb-1 text-[15px] font-medium tracking-[-0.01em]">Ask about your feed or the market</p>
            <p className="mb-3 text-[12.5px] text-muted">It reads your calls, tracked wallets and live CoinGecko data, and can draw charts.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {SUGGESTIONS.map((s, i) => (
                <button key={s} onClick={() => void ask(s)} className="tap stagger rounded-xl border border-line bg-bg/40 px-3.5 py-3 text-left text-[12.5px] leading-snug text-muted hover:border-line-strong hover:text-fg" style={{ "--i": i } as React.CSSProperties}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {messages.map((m, i) => {
              const live = busy && i === messages.length - 1;
              return m.role === "user" ? (
                <div key={i} className="rise ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-raised px-4 py-2.5 text-[14px] leading-relaxed">
                  {textOf(m)}
                </div>
              ) : (
                <div key={i} className="rise">
                  {m.steps.length > 0 ? (
                    <ul className="mb-3 flex flex-col gap-1">
                      {m.steps.map((s, j) => (
                        <li key={j} className="rise flex items-center gap-2 text-[12.5px] text-faint">
                          <span className={`h-1 w-1 rounded-full bg-accent ${live && j === m.steps.length - 1 && m.parts.length === 0 ? "pulse-dot" : ""}`} />
                          {stepLabel(s)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {m.parts.map((p, j) => (p.type === "text" ? <Markdown key={j} text={p.text} /> : <AgentChart key={j} chart={p.chart} />))}
                  {live && m.parts.length === 0 ? (
                    <p className="flex items-center gap-2 text-[12.5px] text-muted">
                      <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-muted" />
                      {m.steps.length === 0 ? "Thinking" : "Reading"}
                    </p>
                  ) : null}
                  {/* An answer that drew on CoinGecko's prices or history credits it underneath. */}
                  {!live && m.parts.length > 0 && m.steps.some((s) => COINGECKO_TOOLS.has(s.name)) ? <Attribution height={14} className="mt-3" /> : null}
                  {m.error ? <p className="text-[13px] text-down">{m.error}</p> : null}
                  {m.cost && !live ? <p className="num mt-1 text-[11px] text-faint">${m.cost.toFixed(3)}</p> : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
        className="flex shrink-0 items-end gap-2 border-t border-line p-2.5"
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void ask(input);
            }
          }}
          rows={1}
          placeholder="Ask about your sources, calls or prices. Not financial advice."
          aria-label="Question for the research agent"
          className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-3 py-2.5 text-[14px] outline-none placeholder:text-faint"
        />
        <button disabled={busy || !input.trim()} className="tap h-10 rounded-lg bg-fg px-4 text-[13px] font-medium text-bg hover:opacity-90 disabled:opacity-30">
          {busy ? "Working" : "Ask"}
        </button>
      </form>
    </section>
  );
}
