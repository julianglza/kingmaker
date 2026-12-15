"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A modal sheet: slides up from the bottom on phones, settles in the middle on larger screens.
 * Escape and the backdrop close it when it is dismissable. The page behind does not scroll while it
 * is open, and focus returns to where it was when it closes.
 */
export function Sheet({ open, onClose, label, dismissable = true, children, width = 400 }: { open: boolean; onClose: () => void; label: string; dismissable?: boolean; children: React.ReactNode; width?: number }) {
  const [shown, setShown] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);

  useEffect(() => {
    if (open) {
      // Only on the way in: once shown, focus has already moved inside the sheet.
      if (!shown) before.current = document.activeElement;
      setShown(true);
      setLeaving(false);
      return;
    }
    if (!shown) return;
    setLeaving(true);
    const t = setTimeout(() => {
      setShown(false);
      setLeaving(false);
      (before.current as HTMLElement | null)?.focus?.();
    }, 260);
    return () => clearTimeout(t);
  }, [open, shown]);

  useEffect(() => {
    if (!shown) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) onClose();
      if (e.key === "Tab" && card.current) {
        // Keep Tab inside the sheet.
        const items = card.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]):not([tabindex='-1']), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])");
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [shown, dismissable, onClose]);

  useLayoutEffect(() => {
    // Desktop keyboards land on the first field; phones keep the keyboard down until asked.
    if (shown && !leaving && window.matchMedia("(min-width: 768px)").matches) {
      card.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
  }, [shown, leaving]);

  if (!shown) return null;
  return createPortal(
    <div className={`fixed inset-0 z-[100] flex items-end justify-center md:items-center md:p-6 ${leaving ? "sheet-leaving" : ""}`} role="presentation">
      <div className="sheet-backdrop absolute inset-0 bg-black/55 backdrop-blur-[6px]" onClick={dismissable ? onClose : undefined} aria-hidden />
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        style={{ maxWidth: width }}
        className="sheet-card relative max-h-[92dvh] w-full overflow-y-auto rounded-t-[22px] border border-line-strong bg-surface pb-[env(safe-area-inset-bottom)] shadow-[0_30px_80px_-20px_rgb(0_0_0/0.7)] md:rounded-[20px] md:pb-0"
      >
        <span className="mx-auto mt-2 block h-1 w-9 rounded-full bg-line-strong md:hidden" aria-hidden />
        {dismissable ? (
          <button onClick={onClose} aria-label="Close" className="tap absolute right-3 top-3 z-10 grid h-8 w-8 place-items-center rounded-full text-faint hover:bg-raised hover:text-fg">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        ) : null}
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Grows and shrinks smoothly to fit its content, so changing steps inside a sheet does not jump. */
export function AutoHeight({ children }: { children: React.ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    setHeight(el.offsetHeight);
    return () => ro.disconnect();
  }, []);
  return (
    <div style={{ height, transition: "height 0.42s var(--ease)" }} className="overflow-hidden">
      <div ref={inner}>{children}</div>
    </div>
  );
}
