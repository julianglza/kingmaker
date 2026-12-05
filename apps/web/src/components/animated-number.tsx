"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A number that glides to its new value instead of jumping. `intro` also counts it up the first
 * time it appears, for a headline figure; in a list it would only be noise. `flash` tints it green
 * or red for a moment when a live update moves it. `format` turns the in-between value into text.
 */
export function AnimatedNumber({ value, format, className, duration = 650, intro = true, flash = false }: { value: number | null | undefined; format: (n: number) => string; className?: string; duration?: number; intro?: boolean; flash?: boolean }) {
  const [shown, setShown] = useState<number | null>(() => (!intro && value !== null && value !== undefined && Number.isFinite(value) ? value : null));
  const from = useRef<number | null>(shown);
  const [pulse, setPulse] = useState<{ dir: "up" | "down"; n: number } | null>(null);

  useEffect(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      setShown(null);
      from.current = null;
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(value);
      from.current = value;
      return;
    }
    const start = from.current ?? (intro ? value * 0.92 : value);
    if (flash && from.current !== null && Math.abs(value - from.current) > Math.abs(from.current) * 1e-6) setPulse((p) => ({ dir: value > from.current! ? "up" : "down", n: (p?.n ?? 0) + 1 }));
    if (start === value) {
      setShown(value);
      from.current = value;
      return;
    }
    const began = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / duration);
      // Ease out: quick at first, settling gently.
      const eased = 1 - Math.pow(1 - t, 4);
      const current = start + (value - start) * eased;
      setShown(current);
      from.current = current;
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration]);

  return (
    <span key={pulse?.n ?? 0} className={`${className ?? ""} ${pulse ? `rounded-[4px] ${pulse.dir === "up" ? "flash-up" : "flash-down"}` : ""}`}>
      {shown === null ? "–" : format(shown)}
    </span>
  );
}
