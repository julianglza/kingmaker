"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { openSignIn } from "@/components/account/open";
import { Attribution } from "@/components/attribution";
import { Markdown } from "@/components/markdown";
import { AgentChart, type ChartSpec } from "./charts";
import type { Mode } from "./shell";

/** The research tools that read CoinGecko data. */
const COINGECKO_TOOLS = new Set(["market_data", "price_history", "coingecko", "news", "my_portfolio"]);
const THREAD_KEY = "research.thread";
/** Past this many questions a conversation is getting long; the server stops at sixteen. */
const LONG = 12;

type Part = { type: "text"; text: string } | { type: "chart"; chart: ChartSpec };
interface Step {
  name: string;
  input: Record<string, unknown>;
}
interface Source {
  url: string;
  title: string;
}
interface Message {
  role: "user" | "assistant";
  parts: Part[];
  steps: Step[];
  sources?: Source[];
  error?: string;
  cost?: number;
  ms?: number;
  stopped?: boolean;
}
interface Thread {
  id: string;
  title: string | null;
  updated_at: string;
  turns: number;
}

function stepLabel(step: Step): string {
  const i = step.input;
  const first = (...keys: string[]) => keys.map((k) => i[k]).find((v) => typeof v === "string" || Array.isArray(v));
  const detail = (v: unknown) => (Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "");
  const tail = (v: unknown) => (detail(v) ? ` · ${detail(v)}` : "");
  switch (step.name) {
    case "search_feed":
      return `Searching the feed${tail(first("assets", "asset", "sources", "source", "text"))}`;
    case "positions":
      return `Reading tracked positions${tail(first("traders", "assets", "trader", "asset"))}`;
    case "code_execution":
    case "bash_code_execution":
      return "Working through the results";
    case "track_record":
      return `Checking track records${tail(first("names", "name", "asset"))}${typeof i.days === "number" ? ` · ${i.days}d` : ""}`;
    case "confluence":
      return `Checking confluence${tail(i.asset)}${i.days === 1 ? " · 24h" : ""}`;
    case "my_portfolio":
      return "Reading your holdings";
    case "market_data":
      return `Checking prices${tail(first("assets", "symbols"))}`;
    case "price_history":
      return `Reading price history${tail(first("asset", "symbol"))}`;
    case "news":
      return `Reading the news${tail(i.asset)}`;
    case "coingecko":
      return `CoinGecko${tail(i.path)}`;
    case "web_search":
      return `Searching the web${tail(i.query)}`;
    default:
      return step.name;
  }
}

const textOf = (m: Message) => m.parts.filter((p): p is Extract<Part, { type: "text" }> => p.type === "text").map((p) => p.text).join("\n\n");
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const ago = (iso: string) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return min < 60 ? `${Math.max(1, min)}m` : min < 1440 ? `${Math.round(min / 60)}h` : `${Math.round(min / 1440)}d`;
};
const store = {
  get: () => {
    try {
      return localStorage.getItem(THREAD_KEY);
    } catch {
      return null;
    }
  },
  set: (id: string | null) => {
    try {
      if (id) localStorage.setItem(THREAD_KEY, id);
      else localStorage.removeItem(THREAD_KEY);
    } catch {
      // Remembering the open conversation is a convenience; without storage it starts fresh.
    }
  },
};

/** What the agent looked up: the latest step while it works, a folded list once it has answered. */
function Activity({ steps, live, answering }: { steps: Step[]; live: boolean; answering: boolean }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  if (live && !answering) {
    const last = steps[steps.length - 1]!;
    return (
      <div className="mb-3 flex items-center gap-2 text-[12.5px] text-muted">
        <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-accent" />
        <span key={steps.length} className="step-in shimmer-text truncate">{stepLabel(last)}</span>
        {steps.length > 1 ? <span className="num shrink-0 text-faint">· {steps.length}</span> : null}
      </div>
    );
  }
  return (
    <div className="mb-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="tap flex items-center gap-1.5 text-[12px] text-faint hover:text-muted">
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={`transition-transform duration-300 ease-out-soft ${open ? "rotate-90" : ""}`} aria-hidden><path d="M6 3.5L10.5 8 6 12.5" /></svg>
        Looked up {steps.length} {steps.length === 1 ? "thing" : "things"}
      </button>
      <div className="expand" data-open={open}>
        <div>
          <ul className="mt-1.5 flex flex-col gap-1 border-l border-line pl-3">
            {steps.map((s, j) => (
              <li key={j} className="text-[12px] text-faint">{stepLabel(s)}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        });
      }}
      className="tap inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-faint hover:bg-raised hover:text-fg"
      aria-label="Copy answer"
    >
      {done ? (
        <svg key="ok" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="pop text-up" aria-hidden><path d="M3.5 8.5l3 3 6-7" /></svg>
      ) : (
        <svg key="copy" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="5" y="5" width="8" height="8" rx="1.5" /><path d="M3 10.5V4a1 1 0 011-1h6.5" /></svg>
      )}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

function IconButton({ label, onClick, children, active }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={`tap grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg ${active ? "bg-raised text-fg" : ""}`}>
      {children}
    </button>
  );
}

export function Chat({
  suggestions,
  canAsk,
  mode,
  setMode,
  allowance = null,
}: {
  suggestions: string[];
  canAsk: boolean;
  mode: Mode;
  setMode: (m: Mode) => void;
  allowance?: { left: number; limit: number } | null;
}) {
  // Counted down as questions are asked; the server holds the real count and refuses past it.
  const [left, setLeft] = useState(allowance?.left ?? null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [history, setHistory] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const abort = useRef<AbortController | null>(null);
  const historyBox = useRef<HTMLDivElement>(null);
  const turns = messages.filter((m) => m.role === "user").length;
  const latestQuestion = textOf([...messages].reverse().find((m) => m.role === "user") ?? { role: "user", parts: [], steps: [] });

  const toBottom = useCallback((smooth = true) => {
    const el = scroller.current;
    if (el) requestAnimationFrame(() => el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" }));
  }, []);

  const open = useCallback(
    async (id: string) => {
      setHistory(false);
      setLoading(true);
      try {
        const res = await fetch(`/api/research/threads?id=${id}`);
        if (!res.ok) throw new Error();
        const body = (await res.json()) as { messages: Message[] };
        setMessages(body.messages);
        setThreadId(id);
        store.set(id);
        toBottom(false);
      } catch {
        store.set(null);
      } finally {
        setLoading(false);
      }
    },
    [toBottom],
  );

  // Pick up where the reader left off on this device.
  useEffect(() => {
    const saved = store.get();
    if (saved && canAsk) void open(saved);
  }, [canAsk, open]);

  useEffect(() => {
    if (!history) return;
    void fetch("/api/research/threads").then((r) => r.json()).then((b: { threads: Thread[] }) => setThreads(b.threads ?? []));
    const close = (e: PointerEvent) => !historyBox.current?.contains(e.target as Node) && setHistory(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setHistory(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [history]);

  // The textarea grows with what is typed, up to a few lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  function reset() {
    abort.current?.abort();
    setMessages([]);
    setThreadId(null);
    store.set(null);
    setInput("");
    field.current?.focus();
  }

  async function remove(id: string) {
    setThreads((t) => t?.filter((x) => x.id !== id) ?? null);
    await fetch(`/api/research/threads?id=${id}`, { method: "DELETE" });
    if (id === threadId) reset();
  }

  const ask = useCallback(
    async (question: string) => {
      const text = question.trim();
      if (!text) return;
      // Another answer is still running: keep the question in the box rather than losing it.
      if (busy) {
        setInput(text);
        field.current?.focus();
        return;
      }
      if (!canAsk) {
        openSignIn("Sign in to ask questions.");
        return;
      }
      const controller = new AbortController();
      abort.current = controller;
      setMessages((all) => [...all, { role: "user", parts: [{ type: "text", text }], steps: [] }, { role: "assistant", parts: [], steps: [] }]);
      setInput("");
      setBusy(true);
      toBottom();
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
          body: JSON.stringify({ question: text, threadId }),
          signal: controller.signal,
        });
        if (res.status === 401) openSignIn("Sign in to ask questions.");
        if (res.status === 429) setLeft((n) => (n === null ? n : 0));
        if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? "The request failed.");
        setLeft((n) => (n === null ? n : Math.max(0, n - 1)));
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
            const event = JSON.parse(line) as { type: string; id?: string; text?: string; name?: string; input?: Record<string, unknown>; chart?: ChartSpec; sources?: Source[]; message?: string; cost?: number; ms?: number };
            if (event.type === "thread" && event.id) {
              setThreadId(event.id);
              store.set(event.id);
            }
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
            if (event.type === "sources" && event.sources) update((m) => ({ ...m, sources: event.sources }));
            if (event.type === "error") update((m) => ({ ...m, error: event.message }));
            if (event.type === "done") update((m) => ({ ...m, cost: event.cost, ms: event.ms }));
          }
        }
      } catch (err) {
        if (controller.signal.aborted) update((m) => ({ ...m, stopped: true }));
        else update((m) => ({ ...m, error: err instanceof Error ? err.message : "Something went wrong." }));
      } finally {
        setBusy(false);
        abort.current = null;
      }
    },
    [busy, canAsk, threadId, toBottom],
  );

  // Questions handed over from the brief ("Ask why", "Dig in").
  useEffect(() => {
    const onAsk = (e: Event) => void ask((e as CustomEvent<string>).detail);
    window.addEventListener("research:ask", onAsk);
    return () => window.removeEventListener("research:ask", onAsk);
  }, [ask]);

  return (
    <section className="panel flex h-full flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line pl-4 pr-2">
        {/* The question being answered now, not the one that started the conversation. */}
        <h2 key={latestQuestion} className="settle mr-auto truncate text-[12.5px] font-medium">{latestQuestion || "Ask"}</h2>
        {canAsk ? (
          <div ref={historyBox} className="relative">
            <IconButton label="Conversations" onClick={() => setHistory((h) => !h)} active={history}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><circle cx="8" cy="8" r="5.75" /><path d="M8 5v3l2 1.5" /></svg>
            </IconButton>
            {history ? (
              <div className="pop panel absolute right-0 top-9 z-30 w-[300px] p-1.5 shadow-[0_20px_60px_-12px_rgb(0_0_0/0.65)]" role="menu">
                {threads === null ? (
                  <div className="skeleton m-1 h-24 rounded-lg" />
                ) : threads.length === 0 ? (
                  <p className="px-3 py-4 text-center text-[12.5px] text-faint">No conversations yet</p>
                ) : (
                  <ul className="scroll-thin max-h-[360px]">
                    {threads.map((t, i) => (
                      <li key={t.id} className="stagger group flex items-center rounded-lg hover:bg-raised" style={{ "--i": i } as React.CSSProperties}>
                        <button type="button" onClick={() => void open(t.id)} className={`flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left ${t.id === threadId ? "text-fg" : "text-fg/85"}`}>
                          {t.id === threadId ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" /> : null}
                          <span className="min-w-0 flex-1 truncate text-[12.5px]">{t.title ?? "Conversation"}</span>
                          <span className="num shrink-0 text-[11px] text-faint">{ago(t.updated_at)}</span>
                        </button>
                        <button type="button" onClick={() => void remove(t.id)} aria-label="Delete conversation" className="tap mr-1 grid h-6 w-6 place-items-center rounded-md text-faint opacity-0 hover:text-down group-hover:opacity-100 focus-visible:opacity-100">
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
        {messages.length > 0 ? (
          <IconButton label="New conversation" onClick={reset}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M8 3.5v9M3.5 8h9" /></svg>
          </IconButton>
        ) : null}
        {/* Layout: focus the chat, or fold it away to read. Large screens only. */}
        <span className="hidden items-center gap-1 lg:flex">
          <span className="mx-1 h-4 w-px bg-line" />
          <IconButton label={mode === "chat" ? "Back to side by side" : "Focus the chat"} onClick={() => setMode(mode === "chat" ? "split" : "chat")} active={mode === "chat"}>
            {mode === "chat" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9.5 2.5v4h4M6.5 13.5v-4h-4M13.5 2.5l-4 4M2.5 13.5l4-4" /></svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5L9 7M2.5 13.5L7 9" /></svg>
            )}
          </IconButton>
          <IconButton label="Fold the chat away" onClick={() => setMode("read")}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3.5L10.5 8 6 12.5" /></svg>
          </IconButton>
        </span>
      </div>

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
        }}
        className="scroll-thin relative min-h-0 flex-1 px-5 py-5"
      >
        {loading ? (
          <div className="flex flex-col gap-3">
            <div className="skeleton ml-auto h-10 w-2/3 rounded-2xl" />
            <div className="skeleton h-24 rounded-xl" />
          </div>
        ) : messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-[520px] flex-col justify-center">
            <p className="rise text-[17px] font-medium tracking-[-0.01em]">Ask about your feed or the market</p>
            <p className="rise mt-1.5 text-[12.5px] leading-relaxed text-muted" style={{ animationDelay: "60ms" }}>
              It reads your sources&apos; calls, tracked wallets, your holdings, live CoinGecko data and the news, and draws charts. Conversations are saved.
            </p>
            <div className="mt-5 flex flex-col gap-2">
              {suggestions.map((s, i) => (
                <button
                  key={s}
                  onClick={() => void ask(s)}
                  className="suggest tap stagger group flex items-center justify-between gap-3 rounded-xl border border-line bg-bg/40 px-3.5 py-3 text-left text-[13px] leading-snug text-muted hover:border-line-strong hover:text-fg"
                  style={{ "--i": i + 2 } as React.CSSProperties}
                >
                  {s}
                  <span className="shrink-0 text-faint transition-transform duration-300 ease-out-soft group-hover:translate-x-0.5 group-hover:text-accent">→</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto flex max-w-[760px] flex-col gap-6">
            {messages.map((m, i) => {
              const live = busy && i === messages.length - 1;
              if (m.role === "user") {
                return (
                  <div key={i} className="msg-in ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-raised px-4 py-2.5 text-[14px] leading-relaxed">
                    {textOf(m)}
                  </div>
                );
              }
              const answering = m.parts.length > 0;
              const text = textOf(m);
              return (
                <div key={i} className="group/answer msg-in">
                  <Activity steps={m.steps} live={live} answering={answering} />
                  <div className={live && answering ? "streaming" : ""}>
                    {m.parts.map((p, j) => (p.type === "text" ? <Markdown key={j} text={p.text} compact /> : <div key={j} className="settle"><AgentChart chart={p.chart} /></div>))}
                  </div>
                  {live && !answering && m.steps.length === 0 ? (
                    <p className="flex items-center gap-2 text-[12.5px] text-muted">
                      <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-muted" />
                      <span className="shimmer-text">Thinking</span>
                    </p>
                  ) : null}
                  {m.sources && m.sources.length > 0 ? (
                    <div className="settle mt-1 flex flex-wrap gap-1.5">
                      {m.sources.map((s) => (
                        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title} className="tap inline-flex h-6 max-w-[220px] items-center gap-1.5 rounded-full border border-line px-2 text-[11.5px] text-muted hover:border-line-strong hover:text-fg">
                          <span className="truncate">{host(s.url)}</span>
                        </a>
                      ))}
                    </div>
                  ) : null}
                  {m.error ? <p className="settle mt-2 text-[13px] text-down">{m.error}</p> : null}
                  {m.stopped ? <p className="settle mt-2 text-[12px] text-faint">Stopped.</p> : null}
                  {!live && answering ? (
                    <div className="mt-2 flex items-center gap-2 opacity-60 transition-opacity duration-200 group-hover/answer:opacity-100">
                      <CopyButton text={text} />
                      {m.steps.some((s) => COINGECKO_TOOLS.has(s.name)) ? <Attribution height={13} /> : null}
                      {m.cost ? (
                        <span className="num ml-auto text-[11px] text-faint">
                          {m.ms ? `${Math.max(1, Math.round(m.ms / 1000))}s · ` : ""}${m.cost.toFixed(3)}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
            {turns >= LONG && !busy ? (
              <p className="settle rounded-lg bg-raised/60 px-3 py-2 text-center text-[12px] text-muted">
                This conversation is getting long. <button onClick={reset} className="text-fg underline underline-offset-2">Start a new one</button> to keep answers sharp.
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="relative shrink-0 border-t border-line p-2.5">
        {!atBottom && messages.length > 0 ? (
          <button type="button" onClick={() => toBottom()} className="pop tap absolute -top-11 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 text-[12px] text-muted shadow-[0_8px_24px_-8px_rgb(0_0_0/0.6)] hover:text-fg">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M8 3v10M4 9l4 4 4-4" /></svg>
            Latest
          </button>
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
          className="field-frame flex items-end gap-2 rounded-xl border border-line bg-bg/60 p-1.5 transition-[border-color,box-shadow] duration-200 focus-within:border-line-strong focus-within:shadow-[0_0_0_3px_var(--accent-soft)]"
        >
          <textarea
            ref={field}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask(input);
              }
            }}
            rows={1}
            placeholder={messages.length > 0 ? "Ask a follow-up" : "Ask about your feed, holdings or prices"}
            aria-label="Question for the research agent"
            className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent px-2.5 py-2 text-[14px] leading-5 outline-none placeholder:text-faint"
          />
          {busy ? (
            <button type="button" onClick={() => abort.current?.abort()} aria-label="Stop" className="pop tap grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-raised text-fg hover:bg-hover">
              <span className="h-3 w-3 rounded-[3px] bg-current" />
            </button>
          ) : (
            <button disabled={!input.trim()} aria-label="Ask" className="tap grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-fg text-bg transition-[opacity,transform] duration-200 hover:opacity-90 active:scale-95 disabled:opacity-25">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" /></svg>
            </button>
          )}
        </form>
        {left !== null && allowance ? (
          <p className={`mt-1.5 px-1 text-[11px] ${left === 0 ? "text-down" : "text-faint"}`}>
            {left === 0 ? "No questions left today. More open at midnight UTC." : `${left} of ${allowance.limit} questions left today`}
          </p>
        ) : null}
      </div>
    </section>
  );
}
