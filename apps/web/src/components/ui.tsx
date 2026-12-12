import type { CSSProperties, ReactNode } from "react";

/** Page title row. Titles are one word; nothing decorative sits above them. */
export function PageHeader({ title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-[20px] font-semibold tracking-[-0.02em]">{title}</h1>
      {children}
    </header>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="label mb-1 truncate">{label}</p>
      <p className={`num truncate text-[22px] leading-none tracking-[-0.02em] ${tone ?? ""}`}>{value}</p>
      {sub ? <p className="mt-1.5 truncate text-[12.5px] text-muted">{sub}</p> : null}
    </div>
  );
}

export function StatStrip({ children }: { children: ReactNode }) {
  return <div className="panel mb-4 grid grid-cols-2 divide-x divide-y divide-line overflow-hidden md:grid-flow-col md:auto-cols-fr md:grid-cols-none md:divide-y-0">{children}</div>;
}

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "up" | "down" | "accent" | "neutral" | "warn" }) {
  const styles = {
    up: "bg-up-soft text-up",
    down: "bg-down-soft text-down",
    accent: "bg-accent-soft text-accent",
    warn: "bg-raised text-warn",
    neutral: "bg-raised text-muted",
  }[tone];
  return <span className={`inline-flex h-[18px] items-center rounded-[5px] px-1.5 text-[11px] font-medium ${styles}`}>{children}</span>;
}

/** A stable, pleasant colour pair for anyone without a picture, derived from their name. */
function gradient(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return `linear-gradient(135deg, hsl(${hue} 62% 46%), hsl(${(hue + 48) % 360} 68% 30%))`;
}

export function Avatar({ src, name, size = 28, ring }: { src?: string | null; name: string; size?: number; ring?: "up" | "down" | null }) {
  const style: CSSProperties = { width: size, height: size };
  const border = ring === "up" ? "ring-1 ring-up/60" : ring === "down" ? "ring-1 ring-down/60" : "";
  if (src) {
    // X serves a 48px picture by default; ask for the sharper one.
    const sharp = src.replace("_normal.", "_200x200.");
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={sharp} alt="" style={style} className={`shrink-0 rounded-full bg-raised object-cover ${border}`} loading="lazy" referrerPolicy="no-referrer" />;
  }
  const initials = name.replace(/[^a-zA-Z0-9 ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  return (
    <span style={{ ...style, background: gradient(name), fontSize: Math.round(size * 0.38) }} className={`grid shrink-0 place-items-center rounded-full font-semibold tracking-tight text-white/95 ${border}`}>
      {initials}
    </span>
  );
}

export function AssetIcon({ src, symbol, size = 16 }: { src?: string | null; symbol: string; size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  if (src) return <img src={src} alt="" width={size} height={size} className="shrink-0 rounded-full bg-raised" loading="lazy" />;
  // No logo (an index, a stock or a commodity nobody lists): the ticker's own initials on a tint
  // picked from its name, so it reads as that asset's mark and not as a picture that failed to load.
  let hash = 0;
  for (const ch of symbol) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const letters = symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, size >= 18 ? 2 : 1).toUpperCase() || "?";
  return (
    <span
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * (letters.length > 1 ? 0.4 : 0.52)),
        background: `color-mix(in srgb, hsl(${hue} 70% 55%) 22%, var(--raised))`,
        color: `color-mix(in srgb, hsl(${hue} 80% 70%) 85%, var(--fg))`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, hsl(${hue} 70% 55%) 28%, transparent)`,
      }}
      className="grid shrink-0 place-items-center rounded-full font-semibold leading-none tracking-[-0.02em]"
    >
      {letters}
    </span>
  );
}

/** A small line chart with no axes. It draws itself in once. */
export function Sparkline({ data, width = 96, height = 28, positive, fill = false, color: fixed }: { data: number[]; width?: number; height?: number; positive?: boolean; fill?: boolean; color?: string }) {
  if (data.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const step = width / (data.length - 1);
  const pts = data.map((v, i) => [i * step, height - 2 - ((v - min) / span) * (height - 4)] as const);
  const points = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const up = positive ?? data[data.length - 1]! >= data[0]!;
  const color = fixed ?? (up ? "var(--up)" : "var(--down)");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="shrink-0 overflow-visible">
      {/* A soft wash under the line, fading to nothing at the bottom. */}
      {fill ? <polygon points={`0,${height} ${points} ${width},${height}`} fill={color} fillOpacity={0.12} className="fade-in" /> : null}
      <polyline pathLength={1} className="draw" points={points} fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/**
 * How a call has done since it was made: price from the entry to now, against a dashed line at
 * the entry. Green when the call is in profit for its direction, red when it is not.
 */
export function SinceCallChart({ data, entry, direction, width = 132, height = 40, fluid = false }: { data: number[]; entry: number; direction: "long" | "short" | "neutral"; width?: number; height?: number; fluid?: boolean }) {
  if (data.length < 2) return <svg width={width} height={height} aria-hidden />;
  // The scale always covers at least 3% either side of the entry, so a 0.5% move draws as a
  // small move and not as the same steep line as a 40% one.
  const floor = Math.abs(entry) * 0.03;
  const min = Math.min(entry - floor, ...data);
  const max = Math.max(entry + floor, ...data);
  const span = max - min || 1;
  const y = (v: number) => height - 3 - ((v - min) / span) * (height - 6);
  const step = width / (data.length - 1);
  const line = data.map((v, i) => `${(i * step).toFixed(1)},${y(v).toFixed(1)}`);
  const last = data[data.length - 1]!;
  // A take has no side, so it simply follows the price: green above where it started, red below.
  const winning = direction === "short" ? last <= entry : last >= entry;
  const color = winning ? "var(--up)" : "var(--down)";
  const id = `g${Math.round(entry * 1000) % 100000}${data.length}${winning ? "u" : "d"}`;
  const baseline = y(entry).toFixed(1);
  return (
    <svg width={fluid ? "100%" : width} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={fluid ? "none" : undefined} aria-hidden className="shrink-0 overflow-visible">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity={0.22} />
          <stop offset="1" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <polygon points={`0,${baseline} ${line.join(" ")} ${width},${baseline}`} fill={`url(#${id})`} />
      <line x1="0" x2={width} y1={baseline} y2={baseline} stroke="var(--line-strong)" strokeDasharray="2 3" />
      <polyline pathLength={1} className="draw" points={line.join(" ")} fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {fluid ? null : <circle cx={width} cy={y(last)} r="2.4" fill={color} />}
      {fluid ? null : <circle cx="0" cy={baseline} r="2" fill="var(--surface)" stroke="var(--muted)" strokeWidth="1" />}
    </svg>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid h-full min-h-[120px] place-items-center px-6 py-8 text-center">
      <div>
        <p className="text-[14px] font-medium">{title}</p>
        {children ? <p className="mx-auto mt-1 max-w-xs text-[12.5px] leading-relaxed text-muted">{children}</p> : null}
      </div>
    </div>
  );
}

export type SkeletonShape = "bars" | "people" | "list" | "table" | "chart" | "text" | "tiles";

/** A deterministic width for the nth placeholder line, so rows look like text of different lengths. */
const widthOf = (i: number, min: number, span: number) => `${min + ((i * 37) % span)}%`;

/** One block of the loading shimmer. */
export function Bone({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <span className={`skeleton block ${className}`} style={style} />;
}

/**
 * What stands in for content while it loads, shaped like what is coming so nothing jumps when it
 * arrives. `height` is one row's height, as the loaded rows have it.
 * - people: a picture, a name and a line under it, a figure on the right (feed rows, leaderboards).
 * - list: an icon, a label, a value on the right (watchlists, coin lists, tables in a module).
 * - table: a header and rows of columns.
 * - chart: a plot area with bars rising from its base.
 * - text: a headline and lines of copy.
 * - tiles: a grid of cards.
 * - bars: plain blocks, for anything else.
 */
export function Skeleton({ rows = 5, height = 44, shape = "bars", columns = 5 }: { rows?: number; height?: number; shape?: SkeletonShape; columns?: number }) {
  const list = Array.from({ length: rows }, (_, i) => i);
  if (shape === "people") {
    const face = Math.max(18, Math.min(44, Math.round(height * 0.5)));
    return (
      <div aria-hidden>
        {list.map((i) => (
          <div key={i} className="flex items-center gap-2.5 border-b border-line px-4 last:border-b-0" style={{ height }}>
            <Bone className="shrink-0 !rounded-full" style={{ width: face, height: face }} />
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              <Bone className="h-2.5" style={{ width: widthOf(i, 24, 22) }} />
              {height >= 52 ? <Bone className="h-2.5" style={{ width: widthOf(i + 3, 48, 36) }} /> : null}
            </span>
            <Bone className="h-2.5 w-10 shrink-0" />
          </div>
        ))}
      </div>
    );
  }
  if (shape === "list") {
    return (
      <div aria-hidden>
        {list.map((i) => (
          <div key={i} className="flex items-center gap-2.5 px-4" style={{ height }}>
            <Bone className="h-[18px] w-[18px] shrink-0 !rounded-full" />
            <Bone className="h-2.5" style={{ width: widthOf(i, 18, 26) }} />
            <span className="flex-1" />
            <Bone className="h-2.5 w-12 shrink-0" />
          </div>
        ))}
      </div>
    );
  }
  if (shape === "table") {
    return (
      <div aria-hidden>
        <div className="flex h-10 items-center gap-6 border-b border-line px-4">
          <Bone className="h-2 w-24" />
          <span className="flex flex-1 justify-end gap-10">
            {Array.from({ length: columns }, (_, c) => (
              <Bone key={c} className="hidden h-2 w-12 sm:block" />
            ))}
          </span>
        </div>
        {list.map((i) => (
          <div key={i} className="flex items-center gap-2.5 border-b border-line px-4 last:border-b-0" style={{ height }}>
            <Bone className="h-5 w-5 shrink-0 !rounded-full" />
            <Bone className="h-2.5" style={{ width: `${70 + ((i * 29) % 60)}px` }} />
            <span className="flex flex-1 justify-end gap-10">
              {Array.from({ length: columns }, (_, c) => (
                <Bone key={c} className={`h-2.5 w-12 ${c > 0 ? "hidden sm:block" : ""}`} />
              ))}
            </span>
          </div>
        ))}
      </div>
    );
  }
  if (shape === "chart") {
    return (
      <div className="flex flex-col gap-3 p-4" aria-hidden>
        {list.map((r) => (
          <div key={r} className="flex items-end gap-[3px] overflow-hidden rounded-lg" style={{ height }}>
            {Array.from({ length: 48 }, (_, i) => (
              <Bone key={i} className="min-w-0 flex-1 !rounded-[2px]" style={{ height: `${28 + ((i * 53 + r * 17) % 61)}%` }} />
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (shape === "text") {
    return (
      <div className="flex flex-col gap-3 p-4" aria-hidden>
        <Bone className="h-4 w-[82%]" />
        <Bone className="h-4 w-[58%]" />
        <span className="h-1" />
        {list.map((i) => (
          <Bone key={i} className="h-2.5" style={{ width: widthOf(i, 62, 34) }} />
        ))}
      </div>
    );
  }
  if (shape === "tiles") {
    return (
      <div className="grid grid-cols-2 gap-2 p-3 @[420px]:grid-cols-3" aria-hidden>
        {list.map((i) => (
          <Bone key={i} className="!rounded-xl" style={{ height }} />
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 p-3" aria-hidden>
      {list.map((i) => (
        <div key={i} className="skeleton" style={{ height }} />
      ))}
    </div>
  );
}

/**
 * A whole view that is loading, framed like the loaded one: an optional header (a picture, a name,
 * a figure), a chart card, optionally two cards side by side, then a table or a list of people.
 */
export function PageSkeleton({ header = false, chart = 280, pair = false, rows = 10, list = "table" }: { header?: boolean; chart?: number; pair?: boolean; rows?: number; list?: "table" | "people" | null }) {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      {header ? (
        <div className="flex items-center gap-3 pb-1">
          <Bone className="h-11 w-11 shrink-0 !rounded-full" />
          <span className="flex flex-1 flex-col gap-2">
            <Bone className="h-4 w-40" />
            <Bone className="h-2.5 w-24" />
          </span>
          <Bone className="h-7 w-28" />
        </div>
      ) : null}
      {chart > 0 ? (
        <section className="panel overflow-hidden">
          <div className="flex h-11 items-center px-4">
            <Bone className="h-3 w-36" />
          </div>
          <Skeleton rows={1} height={chart} shape="chart" />
        </section>
      ) : null}
      {pair ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {[0, 1].map((k) => (
            <section key={k} className="panel overflow-hidden">
              <div className="flex h-11 items-center px-4">
                <Bone className="h-3 w-32" />
              </div>
              <Skeleton rows={6} height={36} shape="list" />
            </section>
          ))}
        </div>
      ) : null}
      {list ? (
        <section className="panel overflow-hidden">{list === "table" ? <Skeleton rows={rows} height={44} shape="table" /> : <Skeleton rows={rows} height={96} shape="people" />}</section>
      ) : null}
    </div>
  );
}

export function Meter({ value, max, tone = "accent" }: { value: number; max: number; tone?: "accent" | "warn" | "down" }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  const color = tone === "down" ? "var(--down)" : tone === "warn" ? "var(--warn)" : "var(--accent)";
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-raised">
      <div className="h-full rounded-full transition-[width] duration-700 ease-out-soft" style={{ width: `${ratio * 100}%`, background: color }} />
    </div>
  );
}
