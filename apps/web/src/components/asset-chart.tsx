"use client";

import { CandlestickSeries, createChart, type IChartApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { dateTime, pct, price, tone } from "@/lib/format";
import { openCall } from "./home/feed-row";
import { useModule } from "./home/use-module";
import { Segmented } from "./segmented";
import { Avatar } from "./ui";

export interface ChartLevel {
  price: number;
  label: string;
  kind: "entry" | "target" | "stop";
}

interface ChartData {
  id: string;
  symbol: string;
  name: string;
  price: number | null;
  change24h: number | null;
  points: { time: number; open: number; high: number; low: number; close: number }[];
  calls: ChartCall[];
}

interface ChartCall {
  id: string;
  sourceId: string;
  time: number;
  direction: "long" | "short";
  who: string;
  avatar: string | null;
}

/** One or more calls drawn at a candle: the face of whoever made it, under the bar for a long, over it for a short. */
interface Pin {
  key: string;
  x: number;
  /** The first and last call the pin stands for, in pixels. */
  left: number;
  right: number;
  y: number;
  direction: "long" | "short";
  calls: ChartCall[];
  focused: boolean;
}

/** Calls closer together than a face and its count badge share one pin, so pins never overlap. */
const PIN_GAP = 32;

function CallPin({ pin, width }: { pin: Pin; width: number }) {
  const long = pin.direction === "long";
  const face = pin.calls[0]!;
  const size = pin.focused ? 24 : 18;
  const color = long ? "var(--up)" : "var(--down)";
  // The card opens toward the middle of the chart so it never leaves the plot.
  const side = pin.x > width * 0.62 ? "right-0" : pin.x < width * 0.38 ? "left-0" : "left-1/2 -translate-x-1/2";
  return (
    <div className={`call-pin group absolute ${pin.focused ? "z-20" : "z-10 hover:z-30"}`} style={{ left: pin.x, top: pin.y, transform: `translate(-50%, ${long ? "5px" : "calc(-100% - 5px)"})` }}>
      <button
        type="button"
        onClick={() => openCall(face.id, face.sourceId)}
        aria-label={`${face.who}, ${pin.direction}${pin.calls.length > 1 ? `, and ${pin.calls.length - 1} more` : ""}`}
        className={`pointer-events-auto flex cursor-pointer items-center gap-[3px] transition-transform duration-300 ease-out-soft hover:scale-[1.14] ${long ? "flex-col" : "flex-col-reverse"}`}
      >
        <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden className={long ? "" : "rotate-180"}>
          <path d="M4 0.4L7.4 4.6H0.6L4 0.4z" fill={color} />
        </svg>
        <span className="relative block rounded-full" style={{ boxShadow: `0 0 0 1.5px ${color}${pin.focused ? `, 0 0 0 5px color-mix(in srgb, ${color} 22%, transparent)` : ""}` }}>
          <span className="block rounded-full ring-[1.5px] ring-surface">
            <Avatar src={face.avatar} name={face.who} size={size} />
          </span>
          {pin.calls.length > 1 ? (
            <span className="num absolute -right-2 -top-1.5 grid h-[13px] min-w-[13px] place-items-center rounded-full bg-fg px-[3px] text-[8.5px] font-semibold leading-none text-bg">{pin.calls.length}</span>
          ) : null}
        </span>
      </button>
      <div className={`pointer-events-none absolute ${side} ${long ? "bottom-full mb-1.5" : "top-full mt-1.5"} w-max max-w-[220px] translate-y-1 rounded-xl border border-line-strong bg-surface/95 px-2.5 py-2 opacity-0 shadow-xl shadow-black/40 backdrop-blur-xl transition-[opacity,translate] duration-200 ease-out-soft group-hover:translate-y-0 group-hover:opacity-100`}>
        {pin.calls.slice(0, 5).map((c) => (
          <div key={c.id} className="flex items-center gap-2 py-[3px]">
            <Avatar src={c.avatar} name={c.who} size={16} />
            <span className="truncate text-[11.5px] font-medium">{c.who}</span>
            <span className={`text-[10.5px] font-medium ${long ? "text-up" : "text-down"}`}>{long ? "Long" : "Short"}</span>
            <span className="num ml-auto pl-2 text-[10px] text-faint">{dateTime(new Date(c.time * 1000).toISOString())}</span>
          </div>
        ))}
        {pin.calls.length > 5 ? <p className="pt-0.5 text-[10.5px] text-faint">and {pin.calls.length - 5} more</p> : null}
      </div>
    </div>
  );
}

const RANGES = [
  { value: "1", label: "1D" },
  { value: "7", label: "7D" },
  { value: "30", label: "1M" },
  { value: "90", label: "3M" },
  { value: "365", label: "1Y" },
];

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * Candlestick chart for one asset with every call from the feed marked on it. `asset` is an asset
 * id or a ticker. `focus` highlights one call and draws its stated levels.
 */
export function AssetChart({
  asset,
  initialDays = 30,
  levels = [],
  focusTime,
  header = true,
  showPrice = true,
  livePrice,
  fill = false,
  height = 320,
  footer = false,
  aside,
}: {
  asset: string;
  initialDays?: number;
  levels?: ChartLevel[];
  focusTime?: number;
  header?: boolean;
  /** Off where the page already shows the price beside the chart: the header then gives the period's change alone, and a candle's price while one is under the pointer. */
  showPrice?: boolean;
  /** The price the page already shows, so the chart's own tag reads the same to the dollar. */
  livePrice?: number | null;
  fill?: boolean;
  height?: number;
  footer?: boolean;
  aside?: ReactNode;
}) {
  const [days, setDays] = useState(String(initialDays));
  const { data, loading } = useModule<ChartData | null>("chart", { asset, days }, 30);
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ close: number; open: number } | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  const [width, setWidth] = useState(0);
  const levelKey = levels.map((l) => `${l.kind}${l.price}`).join(",");

  useEffect(() => {
    const el = ref.current;
    if (!el || !data || data.points.length === 0) return;
    const small = data.points[0]!.close < 1;
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: css("--faint"), fontFamily: "var(--font-geist-mono), monospace", fontSize: 10.5, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: css("--line") } },
      // Room above and below the candles for the faces of the people who called it.
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.2, bottom: 0.2 } },
      timeScale: { borderVisible: false, timeVisible: Number(days) <= 30, secondsVisible: false, rightOffset: 4 },
      crosshair: { vertLine: { color: css("--line-strong"), width: 1, style: 3, labelBackgroundColor: css("--raised") }, horzLine: { color: css("--line-strong"), width: 1, style: 3, labelBackgroundColor: css("--raised") } },
      handleScale: { mouseWheel: false, pinch: true },
      handleScroll: { vertTouchDrag: false },
    });
    // When the price is still at a call's entry, the entry's own tag says where it is: a second
    // tag for the latest price would sit against it.
    const latest = livePrice ?? data.price ?? data.points[data.points.length - 1]!.close;
    const atEntry = levels.some((l) => l.kind === "entry" && Math.abs(l.price / latest - 1) < 0.004);
    const series = chart.addSeries(CandlestickSeries, {
      lastValueVisible: !atEntry,
      upColor: css("--up"),
      downColor: css("--down"),
      borderVisible: false,
      wickUpColor: css("--up"),
      wickDownColor: css("--down"),
      priceLineColor: css("--line-strong"),
      // Prices on the axis read as they do everywhere else: "$100,000", "$22.25", never "100000.00".
      priceFormat: { type: "custom", formatter: (p: number) => price(p), minMove: small ? 0.00001 : 0.01 },
    });
    const seen = new Set<number>();
    const points = data.points.filter((p) => (seen.has(p.time) ? false : (seen.add(p.time), true))).sort((a, b) => a.time - b.time);
    // The last candle closes at the live price, so the tag on the scale agrees with the price shown
    // everywhere else instead of trailing it by however old the candle is.
    const end = points[points.length - 1];
    const live = livePrice ?? data.price;
    if (end && live !== null && live > 0) points[points.length - 1] = { ...end, close: live, high: Math.max(end.high, live), low: Math.min(end.low, live) };
    series.setData(points.map((p) => ({ ...p, time: p.time as UTCTimestamp })));

    // Each call sits on the candle it happened in. Calls that would overlap share one pin.
    const first = points[0]!.time;
    const byTime = new Map(points.map((p) => [p.time, p]));
    const snap = (t: number) => points.reduce((best, p) => (Math.abs(p.time - t) < Math.abs(best - t) ? p.time : best), first);
    const placed = data.calls.filter((c) => c.time >= first).map((c) => ({ call: c, time: snap(c.time), focused: focusTime !== undefined && Math.abs(c.time - focusTime) < 120 }));
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next: Pin[] = [];
        for (const direction of ["long", "short"] as const) {
          const side = placed
            .filter((m) => m.call.direction === direction)
            .map((m) => {
              const bar = byTime.get(m.time)!;
              return { ...m, x: chart.timeScale().timeToCoordinate(m.time as UTCTimestamp), y: series.priceToCoordinate(direction === "long" ? bar.low : bar.high) };
            })
            .filter((m): m is typeof m & { x: number; y: number } => m.x !== null && m.y !== null && m.x >= 0)
            .sort((a, b) => a.x - b.x);
          for (const m of side) {
            const last = next[next.length - 1];
            // Joined while they keep touching, up to three faces wide: past that a new pin starts,
            // so one pin never stands for a whole month.
            if (last && last.direction === direction && m.x - last.right < PIN_GAP && m.x - last.left < PIN_GAP * 3) {
              // The opened call is always the face of its pin.
              if (m.focused) last.calls.unshift(m.call);
              else last.calls.push(m.call);
              last.focused ||= m.focused;
              last.y = direction === "long" ? Math.max(last.y, m.y) : Math.min(last.y, m.y);
              // The pin sits in the middle of the calls it stands for.
              last.right = m.x;
              last.x = (last.left + last.right) / 2;
            } else next.push({ key: `${direction}${m.call.id}`, x: m.x, left: m.x, right: m.x, y: m.y, direction, calls: [m.call], focused: m.focused });
          }
        }
        setPins(next);
        setWidth(el.clientWidth);
      });
    };
    for (const level of levels) {
      series.createPriceLine({ price: level.price, title: level.label, color: css(level.kind === "target" ? "--up" : level.kind === "stop" ? "--down" : "--accent"), lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
    }
    chart.subscribeCrosshairMove((param) => {
      const bar = param.seriesData.get(series) as { open: number; close: number } | undefined;
      setHover(bar ? { open: bar.open, close: bar.close } : null);
    });
    // A little room either side of the candles, so the first and last date labels are not cut by
    // the edge of the plot or the price scale.
    chart.timeScale().setVisibleLogicalRange({ from: -Math.max(2, points.length * 0.03), to: points.length - 1 + Math.max(3, points.length * 0.04) });
    chart.timeScale().subscribeVisibleLogicalRangeChange(place);
    const resize = new ResizeObserver(place);
    resize.observe(el);
    place();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      setPins([]);
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, days, levelKey, focusTime, livePrice]);

  const shown = hover?.close ?? data?.price ?? null;
  const first = data?.points[0]?.open;
  const change = hover ? (hover.close / hover.open - 1) * 100 : shown && first ? (shown / first - 1) * 100 : null;
  return (
    <div className={`flex min-h-0 flex-col ${fill ? "h-full" : ""}`}>
      {header ? (
        <div className="flex items-center justify-between gap-3 px-4 pb-1 pt-3">
          <div className="flex items-baseline gap-2">
            {showPrice || hover ? <span className="num text-[18px] leading-none">{price(shown)}</span> : null}
            <span className={`num ${showPrice || hover ? "text-[11.5px]" : "text-[13.5px]"} ${tone(change)}`}>{pct(change)}</span>
            {showPrice || hover ? null : <span className="text-[12.5px] text-faint">over {RANGES.find((r) => r.value === days)?.label ?? ""}</span>}
          </div>
          <Segmented size="sm" options={RANGES} value={days} onChange={setDays} />
        </div>
      ) : null}
      <div className={`relative ${fill ? "min-h-0 flex-1" : ""}`} style={fill ? undefined : { height }}>
        <div ref={ref} className={`absolute inset-0 transition-opacity duration-300 ${loading ? "opacity-0" : "opacity-100"}`} />
        {/* Clipped to the plot, so a pin scrolled past the price scale disappears with its candle. */}
        <div className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden" style={{ right: 58 }}>
          {loading ? null : pins.map((pin) => <CallPin key={pin.key} pin={pin} width={width} />)}
        </div>
        {loading ? <div className="skeleton absolute inset-3" /> : null}
        {!loading && (!data || data.points.length === 0) ? <div className="absolute inset-0 grid place-items-center text-[12px] text-muted">No price history for this asset.</div> : null}
      </div>
      {footer ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
          <div className="-ml-3 flex items-center gap-0.5" role="group" aria-label="Chart range">
            {RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                onClick={() => setDays(r.value)}
                aria-pressed={days === r.value}
                className={`tap num h-7 rounded-full px-3 text-[12.5px] font-medium transition-colors duration-200 ${days === r.value ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}
              >
                {r.label}
              </button>
            ))}
          </div>
          {aside ? <div className="ml-auto flex items-center gap-4">{aside}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
