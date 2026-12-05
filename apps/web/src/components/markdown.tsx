import type { ReactNode } from "react";

function inline(text: string, key: string): ReactNode[] {
  // Bold and inline code only: the brief and agent replies do not use more than that.
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(call:[0-9a-f-]{36}\))/g).map((part, i) => {
    // A reference to a call in the feed: a chip that opens it on the home screen.
    const link = part.match(/^\[([^\]]+)\]\(call:([0-9a-f-]{36})\)$/);
    const call = link ? [link[0], link[2], link[1]] : null;
    if (call) {
      return (
        <a key={`${key}-${i}`} href={`/?open=${call[1]}`} className="tap mx-0.5 inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-px text-[0.92em] font-medium text-accent hover:opacity-80">
          {call[2]}
          <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden>
            <path d="M3 2h5v5M8 2L2.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </a>
      );
    }
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={`${key}-${i}`} className="font-semibold text-fg">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={`${key}-${i}`} className="num rounded bg-raised px-1 py-0.5 text-[0.9em]">{part.slice(1, -1)}</code>;
    return part;
  });
}

/** Renders the small subset of Markdown the agents write: headings, bullets, tables, bold and paragraphs. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length === 0) return;
    const items = list;
    list = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="mb-4 flex flex-col gap-2 pl-1">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-[15px] leading-[1.55] text-fg/90">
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
      <div key={`t-${blocks.length}`} className="scroll-x mb-4 rounded-xl border border-line">
        <table className="w-full min-w-[420px] text-[13.5px]">
          <thead>
            <tr className="border-b border-line">
              {head!.map((cell, i) => <th key={i} className="eyebrow px-3.5 py-2.5 text-left font-normal">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {body.map((row, r) => (
              <tr key={r}>
                {row.map((cell, i) => <td key={i} className={`px-3.5 py-2.5 ${i ? "num text-fg/90" : "font-medium"}`}>{inline(cell, `td-${r}-${i}`)}</td>)}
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
        <h2 key={`h-${blocks.length}`} className={big ? "mb-3 mt-7 text-[19px] font-semibold tracking-[-0.01em] first:mt-0" : "eyebrow mb-2 mt-5"}>
          {inline(heading[2]!, "h")}
        </h2>,
      );
    } else {
      blocks.push(<p key={`p-${blocks.length}`} className="mb-4 text-[15px] leading-[1.6] text-fg/90">{inline(line, "p")}</p>);
    }
  }
  flush();
  flushTable();
  return <div>{blocks}</div>;
}
