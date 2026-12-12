"use client";

import { useEffect, useRef } from "react";

/** The 8×8 Bayer matrix: thresholds that spread "on" pixels evenly as a tone gets lighter. */
const BAYER = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
].map((row) => row.map((v) => (v + 0.5) / 64));

/** Smooth 1D value noise from hashed integer points, so a price line wanders without repeating. */
function hash(n: number) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
}
/**
 * A price path: a slow trend, swings on top, and fast jagged moves (sharpened so they read as
 * spikes and drops rather than waves), the way a chart looks up close.
 */
function price(x: number) {
  const sharp = (v: number) => Math.sign(v) * Math.abs(v) ** 0.6;
  return (
    0.5 +
    (noise(x) - 0.5) * 0.7 +
    (noise(x * 2.7 + 17) - 0.5) * 0.45 +
    sharp(noise(x * 7.3 + 41) - 0.5) * 0.32 +
    sharp(noise(x * 19 + 83) - 0.5) * 0.16
  );
}

/** Colours from dark to bright: a dim violet, the app's accent, and a near-white lilac. */
const PALETTE: [number, number, number, number][] = [
  [0, 0, 0, 0],
  [52, 42, 118, 255],
  [124, 106, 236, 255],
  [228, 224, 255, 255],
];

/** The width of a volume bar in canvas pixels; its last column is the gap. */
const BAR = 3;

const smooth = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v));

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
    let w = 0;
    let h = 0;
    let img: ImageData | null = null;
    let lines = 0;
    let ridges: Float32Array[] = [];
    // How thick each line is at each column, in canvas pixels: it swells and thins along the line.
    let girths: Float32Array[] = [];
    // How lit each line is at each column, from dim to full: the aurora's patches.
    let light: Float32Array[] = [];
    let zoom = new Float32Array(0);
    let drift = new Float32Array(0);
    let edgeAt = new Float32Array(0);
    let volume = new Float32Array(0);
    let glow = new Float32Array(0);
    // Falloffs by whole rows of distance, worked out once per size rather than per pixel.
    let core = new Float32Array(0);
    let haze = new Float32Array(0);
    let under = new Float32Array(0);
    const sp = spacing / pixel;
    const sw = swing / pixel;
    const r = reach / pixel;
    const fadeLen = fadeTop / pixel;

    const size = () => {
      w = Math.max(1, Math.ceil(canvas.clientWidth / pixel));
      h = Math.max(1, Math.ceil(canvas.clientHeight / pixel));
      canvas.width = w;
      canvas.height = h;
      img = ctx.createImageData(w, h);
      // Enough lines to reach the bottom from the highest point of the edge.
      lines = Math.ceil((h - Math.min(left, right) / pixel) / sp) + 2;
      ridges = Array.from({ length: lines }, () => new Float32Array(w));
      girths = Array.from({ length: lines }, () => new Float32Array(w));
      light = Array.from({ length: lines }, () => new Float32Array(w));
      zoom = new Float32Array(lines);
      drift = new Float32Array(lines);
      edgeAt = new Float32Array(w);
      volume = new Float32Array(w);
      glow = new Float32Array(w);
      const span = Math.ceil(h + sp * 2);
      core = new Float32Array(span);
      haze = new Float32Array(span);
      under = new Float32Array(span);
      for (let d = 0; d < span; d++) {
        core[d] = Math.exp(-d / 2.2) * 0.95;
        haze[d] = Math.exp(-d / r) * 0.1;
        under[d] = 0.24 * Math.exp(-d / (30 / pixel));
      }
    };

    const draw = (t: number) => {
      if (!img) return;
      const data = img.data;
      data.fill(0);
      const a = left / pixel;
      const b = right / pixel;
      // Like a chart's view re-fitting as new prices come in, each line slowly zooms in and out and
      // drifts up and down as a whole. Its shape never bends; only the view of it changes.
      for (let k = 0; k < lines; k++) {
        zoom[k] = 0.7 + 0.5 * noise(t * 0.07 + k * 11);
        drift[k] = (noise(t * 0.05 + k * 23) - 0.5) * sw * 0.9;
      }
      for (let x = 0; x < w; x++) {
        const edge = a + (b - a) * (x / w);
        // The top edge wobbles and drifts, so it never reads as a straight line.
        edgeAt[x] = edge + (noise(x / 20 - t * 0.12) - 0.5) * 40 / pixel + (noise(x / 6 - t * 0.35) - 0.5) * 14 / pixel;
        // Volume as bars, as under a chart: each has its own height and travels with the market,
        // with a thin gap between bars.
        const bx = x - t * 6;
        const bar = Math.floor(bx / BAR);
        const swell = noise(bar / 8.7) ** 2;
        const flick = 0.6 * hash(bar * 1.37) + 0.4 * noise(bar * 0.3 + t * 0.3);
        volume[x] = bx - bar * BAR >= BAR - 1 ? r * 0.04 : r * (0.12 + 0.6 * swell + 0.3 * flick);
        glow[x] = 0.55 + 0.45 * noise(x / 40 - t * 0.5);
        for (let k = 0; k < lines; k++) {
          // Each line is its own market: its own speed, smoothness and path, sliding smoothly.
          const speed = 6 - k * 0.8;
          const scale = 60 + k * 9;
          const flow = x - t * Math.max(2, speed);
          ridges[k]![x] = edge + sp * (k + 0.55) + (price(flow / scale + k * 173) - 0.5) * 2 * sw * zoom[k]! + drift[k]!;
          // The aurora is in the light, not the shape: bright patches form where two slow patterns
          // moving opposite ways overlap, swell and fade away. The line is thickest, and its volume
          // tallest, where it is brightest.
          const bright = Math.min(1, 2.4 * noise(x / 70 + t * 0.3 + k * 17) * noise(x / 45 - t * 0.42 + k * 5));
          light[k]![x] = 0.35 + 0.65 * bright;
          girths[k]![x] = 0.4 + 4.6 * noise(flow / 38 + k * 59) ** 2.4 * (0.4 + 0.9 * bright);
        }
      }
      for (let y = 0; y < h; y++) {
        const bayer = BAYER[y & 7]!;
        // The sides fade over an uneven width that drifts slowly, with smaller ripples on top.
        const side = w * (sides + sides * 0.47 * noise(y / 14 + t * 0.15) + sides * 0.18 * noise(y / 3.5 - t * 0.5));
        // Changes a few times a second, so the scattered dots at the edges shimmer rather than sit still.
        const tick = Math.floor(t * 3) * 0.37;
        // The bottom ends softly, and the bottom-right corner fades out wider.
        const bottom = smooth((h - 1 - y) / (fadeBottom / pixel));
        for (let x = 0; x < w; x++) {
          const top = edgeAt[x]!;
          if (y < top) continue;
          // Which lines are near: the one this row sits above, and its neighbours.
          const kb = Math.floor((y - top) / sp);
          let tone = 0;
          for (let k = Math.max(0, kb - 1); k <= Math.min(lines - 1, kb + 1); k++) {
            const above = ridges[k]![x]! - y;
            const strength = (k === 0 ? 1 : Math.max(0.55, 0.9 - k * 0.06)) * light[k]![x]!;
            const girth = girths[k]![x]!;
            let tk: number;
            if (above >= -girth && above <= girth) tk = strength * glow[x]! * 0.95;
            else if (above >= 0) {
              const d = (above - girth) | 0;
              const v = volume[x]! * (k === 0 ? 1 : 0.8) * (0.45 + 0.75 * light[k]![x]!);
              const rest = 1 - above / v;
              const curtain = rest > 0 ? rest * Math.sqrt(rest) * 0.5 : 0;
              tk = strength * glow[x]! * Math.max(core[d]!, curtain + haze[d]!);
            } else tk = strength * under[(-above - girth) | 0]!;
            if (tk > tone) tone = tk;
          }
          let fadeIn = (y - top) / fadeLen;
          let edge = Math.min(x, w - 1 - x) / side;
          // Near the top and the sides the light breaks up into scattered dots instead of a smooth
          // gradient: each pixel's fade is nudged up or down a little at random.
          if (fadeIn < 1.25 || edge < 1.25) {
            const grain = (hash(x * 0.731 + y * 1.917 + tick) - 0.5) * 0.45;
            fadeIn += grain;
            edge += grain;
          }
          fadeIn = smooth(fadeIn);
          edge = smooth(edge);
          const corner = smooth(Math.hypot((w - 1 - x) / (w * 0.22), (h - 1 - y) / (h * 0.3)));
          tone *= fadeIn * edge * bottom * corner;
          const level = Math.min(3, Math.max(0, Math.floor(tone * 3 + bayer[x & 7]!)));
          if (level === 0) continue;
          const c = PALETTE[level]!;
          const i = (y * w + x) * 4;
          data[i] = c[0];
          data[i + 1] = c[1];
          data[i + 2] = c[2];
          data[i + 3] = c[3];
        }
      }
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
