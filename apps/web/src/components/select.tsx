"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface SelectOption {
  value: string;
  label: string;
  /** Shown but not choosable, as a placeholder ("Choose"). */
  disabled?: boolean;
}

/**
 * The app's own dropdown, in place of the browser's: a button showing the choice, and a menu that
 * opens under it, filters as you type once the list is long, and works from the keyboard (arrows,
 * Enter, Escape). Used controlled (`value` and `onChange`) or inside a form (`name`, `form`,
 * `defaultValue`), where a hidden input carries the choice.
 */
export function Select({
  options,
  value,
  defaultValue,
  onChange,
  name,
  form,
  required,
  label,
  size = "md",
  className = "",
  align = "left",
}: {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  form?: string;
  required?: boolean;
  /** What is being chosen, for screen readers. */
  label: string;
  /** sm sits in a module's title bar; md matches the form fields. */
  size?: "sm" | "md";
  className?: string;
  /** Which edge of the button the menu lines up with. */
  align?: "left" | "right";
}) {
  const [own, setOwn] = useState(defaultValue ?? "");
  const current = value ?? own;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const searchable = options.length > 8;
  const term = q.trim().toLowerCase();
  const shown = term ? options.filter((o) => o.label.toLowerCase().includes(term)) : options;
  const chosen = options.find((o) => o.value === current);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // Opening starts on the current choice; typing starts again at the top of what matches.
  useEffect(() => {
    if (open) setActive(Math.max(0, shown.findIndex((o) => o.value === current)));
    else setQ("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => setActive(0), [q]);
  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const pick = (o: SelectOption | undefined) => {
    if (!o || o.disabled) return;
    setOwn(o.value);
    onChange?.(o.value);
    setOpen(false);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(shown.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(shown[active]);
    }
  };

  const button = size === "sm" ? "h-6 gap-1 rounded-md px-1.5 text-[12.5px]" : "h-8 gap-2 rounded-lg px-2.5 text-[12.5px]";
  return (
    <div ref={root} className={`relative ${className}`} onKeyDown={onKey}>
      {name ? <input type="hidden" name={name} form={form} value={current} required={required} /> : null}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        className={`tap flex w-full items-center justify-between border bg-raised outline-none hover:border-line-strong ${open ? "border-line-strong" : "border-line"} ${button}`}
      >
        <span className={`truncate ${chosen && !chosen.disabled ? "" : "text-faint"}`}>{chosen?.label ?? "Choose"}</span>
        <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden className={`shrink-0 text-faint transition-transform duration-200 ease-out-soft ${open ? "rotate-180" : ""}`}>
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className={`pop panel floating absolute top-full z-50 mt-1 min-w-full overflow-hidden p-1 shadow-[0_20px_60px_-12px_rgb(0_0_0/0.65)] ${align === "right" ? "right-0" : "left-0"}`} style={{ width: "max-content", maxWidth: 260 }}>
          {searchable ? (
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search"
              aria-label={`Search ${label.toLowerCase()}`}
              spellCheck={false}
              className="mb-1 h-7 w-full min-w-[150px] rounded-md bg-raised px-2 text-[12.5px] outline-none placeholder:text-faint"
            />
          ) : null}
          <ul ref={list} id={id} role="listbox" aria-label={label} className="scroll-thin max-h-[232px] overflow-y-auto">
            {shown.length === 0 ? <li className="px-2 py-1.5 text-[12.5px] text-faint">No match</li> : null}
            {shown.map((o, i) => (
              <li
                key={o.value}
                role="option"
                aria-selected={o.value === current}
                aria-disabled={o.disabled || undefined}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o)}
                className={`flex h-7 cursor-pointer items-center justify-between gap-3 rounded-md px-2 text-[12.5px] ${o.disabled ? "cursor-default text-faint" : i === active ? "bg-hover text-fg" : "text-fg/85"}`}
              >
                <span className="truncate">{o.label}</span>
                {o.value === current && !o.disabled ? (
                  <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-accent">
                    <path d="M2.5 6.5 5 9l4.5-5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
