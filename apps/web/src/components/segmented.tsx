"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** A row of options with a pill that slides to the selected one. */
export function Segmented<T extends string>({ options, value, onChange, size = "md" }: { options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; size?: "sm" | "md" }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const labels = options.map((o) => o.label).join("|");

  useLayoutEffect(() => {
    const el = refs.current[value];
    if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
  }, [value, labels]);

  const pad = size === "sm" ? "h-6 px-2 text-[12px]" : "h-7 px-2.5 text-[12.5px]";
  return (
    <div className="scroll-x relative flex shrink-0 rounded-lg bg-raised p-0.5" role="tablist">
      {pill ? <span className="absolute bottom-0.5 top-0.5 rounded-md bg-hover shadow-[0_0_0_1px_var(--line-strong)] transition-[left,width] duration-300 ease-out-soft" style={{ left: pill.left, width: pill.width }} /> : null}
      {options.map((o) => (
        <button
          type="button"
          key={o.value}
          ref={(el) => {
            refs.current[o.value] = el;
          }}
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={`tap relative z-10 shrink-0 rounded-md ${pad} ${o.value === value ? "text-fg" : "text-muted hover:text-fg"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Text tabs with an optional count and an underline that slides to the selected one. */
export function Tabs<T extends string>({ options, value, onChange }: { options: { value: T; label: string; count?: number }[]; value: T; onChange: (value: T) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  const key = options.map((o) => `${o.label}${o.count ?? ""}`).join("|");

  useLayoutEffect(() => {
    const el = refs.current[value];
    if (el) setBar({ left: el.offsetLeft, width: el.offsetWidth });
  }, [value, key]);

  // Tabs that run past the edge fade out there instead of being cut mid-word, and the fade goes
  // once the row has been scrolled to its end.
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const check = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    check();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [key]);

  return (
    <div ref={row} className="scroll-x relative flex min-w-0 items-stretch gap-4" role="tablist" style={more ? { maskImage: "linear-gradient(90deg, #000 calc(100% - 36px), transparent)" } : undefined}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            type="button"
            key={o.value}
            ref={(el) => {
              refs.current[o.value] = el;
            }}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={`tap flex h-9 shrink-0 items-center gap-1.5 text-[12.5px] ${active ? "font-medium text-fg" : "text-muted hover:text-fg"}`}
          >
            {o.label}
            {o.count !== undefined ? <span className={`num text-[11px] transition-colors duration-200 ${active ? "text-muted" : "text-faint"}`}>{o.count}</span> : null}
          </button>
        );
      })}
      {bar ? <span className="absolute bottom-0 h-[1.5px] rounded-full bg-fg transition-[left,width] duration-300 ease-out-soft" style={{ left: bar.left, width: bar.width }} /> : null}
    </div>
  );
}
