import type { ReactNode } from "react";

const ARROW = (
  <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden>
    <path d="M3 2h5v5M8 2L2.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function inline(text: string, key: string): ReactNode[] {
  // Bold, inline code and three kinds of link: a call in the feed, a coin's page and a web page.
  return text.split(/(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\((?:call:[0-9a-f-]{36}|coin:[a-z0-9.-]{1,80}|https?:\/\/[^)\s]+)\))/g).map((part, i) => {
    const k = `${key}-${i}`;
    // A reference to a call opens it on the home screen; a coin opens its page.
    const link = part.match(/^\[([^\]]+)\]\((call|coin):([a-z0-9.-]+)\)$/);
    if (link) {
      const [, label, kind, id] = link;
      return (
        <a
          key={k}
          href={kind === "call" ? `/?open=${id}` : `/coin/${id}`}
          // Inline, so a chip sits on the text's own baseline with the sentence's own spacing, and a
          // long call label wraps like the words around it instead of jumping to a new line whole.
          className={`tap rounded-[5px] px-1 py-px text-[0.92em] font-medium [box-decoration-break:clone] transition-[background-color,opacity] duration-200 hover:opacity-80 ${kind === "call" ? "bg-accent-soft text-accent" : "whitespace-nowrap bg-raised text-fg"}`}
        >
          {label}
          <span className="ml-[3px] inline-block align-[-1px]">{ARROW}</span>
        </a>
      );
    }
    const web = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (web) {
      return (
        <a key={k} href={web[2]} target="_blank" rel="noopener noreferrer" className="text-accent underline decoration-accent/30 underline-offset-2 transition-colors duration-200 hover:decoration-accent">
          {web[1]}
        </a>
      );
    }
    // Bold may hold a link, as in "**[BTC](coin:bitcoin):**", so its inside is read again.
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) return <strong key={k} className="font-semibold text-fg">{inline(part.slice(2, -2), k)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={k} className="num rounded bg-raised px-1 py-0.5 text-[0.9em]">{part.slice(1, -1)}</code>;
    return part;
  });
}

/** Renders the small subset of Markdown the agents write: headings, bullets, tables, bold and paragraphs. */
export function Markdown({ text, compact = false }: { text: string; /** Smaller type and tighter spacing, for a narrow panel such as the research chat. */ compact?: boolean }) {
  const body = compact ? "text-[14px] leading-[1.6]" : "text-[15px] leading-[1.6]";
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length === 0) return;
    const items = list;
    list = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`} className={`flex flex-col pl-1 ${compact ? "mb-3.5 gap-1.5" : "mb-4 gap-2"}`}>
        {items.map((item, i) => (
          <li key={i} className={`flex gap-2.5 ${body} text-fg/90`}>
            <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-faint" />
            <span>{inline(item, `li-${i}`)}</span>
          </li>
        ))}
      </ul>,
    );
  };
  let table: string[][] = [];
  const flushTable = () => {
    if (table.length === 0) return;
    const [head, ...body] = table;
    table = [];
    blocks.push(
      // Short values (numbers, names, sizes) stay on one line and long text gets a readable width, so
      // a table never collapses into one word per line in a narrow panel; it scrolls sideways instead.
      <div key={`t-${blocks.length}`} className="scroll-x mb-4 rounded-xl border border-line">
        <table className="w-max min-w-full text-[13.5px]">
          <thead>
            <tr className="border-b border-line">
              {head!.map((cell, i) => <th key={i} className="eyebrow whitespace-nowrap px-3.5 py-2.5 text-left font-normal">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {body.map((row, r) => (
              <tr key={r}>
                {row.map((cell, i) => (
                  <td key={i} className={`px-3.5 py-2.5 align-top ${cell.length <= 28 ? "whitespace-nowrap" : "min-w-[220px] max-w-[340px]"} ${i ? "num text-fg/90" : "font-medium"}`}>
                    {inline(cell, `td-${r}-${i}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("|") && line.endsWith("|")) {
      flush();
      const cells = line.slice(1, -1).split("|").map((c) => c.trim());
      // The |---|---| separator row carries no content.
      if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) table.push(cells);
      continue;
    }
    flushTable();
    const bullet = line.match(/^[-*•]\s+(.*)$/) ?? line.match(/^\d+\.\s+(.*)$/);
    if (bullet) {
      list.push(bullet[1]!);
      continue;
    }
    flush();
    if (!line) continue;
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const big = heading[1]!.length <= 2;
      blocks.push(
        <h2 key={`h-${blocks.length}`} className={big ? (compact ? "mb-2 mt-5 text-[15.5px] font-semibold tracking-[-0.01em] first:mt-0" : "mb-3 mt-7 text-[19px] font-semibold tracking-[-0.01em] first:mt-0") : "eyebrow mb-2 mt-5"}>
          {inline(heading[2]!, "h")}
        </h2>,
      );
    } else {
      blocks.push(<p key={`p-${blocks.length}`} className={`${compact ? "mb-3.5" : "mb-4"} ${body} text-fg/90`}>{inline(line, "p")}</p>);
    }
  }
  flush();
  flushTable();
  return <div>{blocks}</div>;
}
