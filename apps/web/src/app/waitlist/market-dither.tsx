"use client";

import { useEffect, useRef } from "react";
import { marketField } from "@/lib/market-field";

/**
 * The waitlist page's moving market, drawn in ordered dither with four tones (square pixels, the
 * tones mixing where the light fades): everything below a diagonal edge, from low on the left (`left`,
 * CSS pixels from the top) to high on the right (`right`), down to the bottom of the box. Price
 * lines run parallel to that edge, one under another every `spacing` pixels, each with volume
 * flickering up above it, so the whole area moves the way one line does. The edge itself wobbles
 * and fades in softly, the sides and the bottom-right corner fade out, and the bottom ends softly.
 * Pauses off screen, and stays still for anyone who asks for less motion.
 */
export function MarketField({ left, right, fadeTop = 210, fadeBottom = 90, sides = 0.17, spacing = 120, swing = 70, reach = 130, pixel = 3, className = "" }: {
  left: number;
  right: number;
  /** How far below the top edge the field reaches full strength, in CSS pixels. */
  fadeTop?: number;
  /** How much of the width each side takes to fade out, as a share of it. */
  sides?: number;
  /** How far up from the bottom the field starts fading out, in CSS pixels. */
  fadeBottom?: number;
  spacing?: number;
  swing?: number;
  reach?: number;
  pixel?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let img: ImageData | null = null;
    let paint: ReturnType<typeof marketField> | null = null;

    const size = () => {
      const w = Math.max(1, Math.ceil(canvas.clientWidth / pixel));
      const h = Math.max(1, Math.ceil(canvas.clientHeight / pixel));
      canvas.width = w;
      canvas.height = h;
      img = ctx.createImageData(w, h);
      paint = marketField(w, h, { left, right, fadeTop, fadeBottom, sides, spacing, swing, reach, pixel });
    };

    const draw = (t: number) => {
      if (!img || !paint) return;
      paint(t, img.data);
      ctx.putImageData(img, 0, 0);
    };

    size();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let visible = true;
    let frame = 0;
    let last = 0;
    const start = performance.now();
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (!visible || now - last < 1000 / 30) return;
      last = now;
      draw((now - start) / 1000);
    };
    draw(0);
    // Shown once there is something to show, easing in.
    requestAnimationFrame(() => {
      canvas.style.opacity = "1";
    });
    if (!still) frame = requestAnimationFrame(loop);
    const resize = new ResizeObserver(() => {
      size();
      draw((performance.now() - start) / 1000);
    });
    resize.observe(canvas);
    const seen = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
    });
    seen.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
    };
  }, [left, right, fadeTop, fadeBottom, sides, spacing, swing, reach, pixel]);

  return (
    <div aria-hidden className={`pointer-events-none ${className}`}>
      <canvas ref={ref} className="absolute inset-0 h-full w-full" style={{ imageRendering: "pixelated", opacity: 0, transition: "opacity 1.4s cubic-bezier(0.22, 1, 0.36, 1)" }} />
    </div>
  );
}
