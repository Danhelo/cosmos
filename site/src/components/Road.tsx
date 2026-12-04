// The drawn trail of "Svg follow scroll" by reuno-ui, https://21st.dev/@reuno-ui/components/svg-follow-scroll (the trail here is uncovered by height, not by a dash).
import { motion, type MotionValue, useTransform } from "motion/react";
import { useId } from "react";

export type Point = { x: number; y: number };

export type RoadGeometry = {
  d: string;
  /** Length of the road in px, as the browser measures the path. */
  total: number;
  /** Samples along the road: ys[i] is the y at length ls[i]. ys never decreases. */
  ys: number[];
  ls: number[];
};

const STEPS = 48;
/** Px of road between two samples when the browser measures the path. */
const SAMPLE = 6;

function cubic(a: number, b: number, c: number, d: number, t: number) {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

/** The path's own length and heights, so a length here is the same length `offset-distance` uses. */
function sample(d: string): Pick<RoadGeometry, "total" | "ys" | "ls"> | null {
  if (typeof document === "undefined") return null;
  try {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    const total = path.getTotalLength();
    if (!Number.isFinite(total) || total <= 0) return null;
    const count = Math.max(2, Math.ceil(total / SAMPLE));
    const ys: number[] = [];
    const ls: number[] = [];
    let last = -Infinity;
    for (let i = 0; i <= count; i++) {
      const l = (i / count) * total;
      last = Math.max(last, path.getPointAtLength(l).y);
      ys.push(last);
      ls.push(l);
    }
    return { total, ys, ls };
  } catch {
    return null;
  }
}

/**
 * A road through the waypoints, top to bottom. Each leg leaves and arrives vertically, so the legs
 * join smoothly and the road never turns back up the page: one y, one place on the road.
 */
export function buildRoad(waypoints: Point[]): RoadGeometry {
  const points: Point[] = [];
  for (const p of waypoints) {
    const prev = points[points.length - 1];
    points.push({ x: p.x, y: prev ? Math.max(p.y, prev.y + 1) : p.y });
  }
  const r = (n: number) => Math.round(n * 10) / 10;
  let d = `M${r(points[0].x)} ${r(points[0].y)}`;
  const ys = [points[0].y];
  const ls = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    // Handles a third of the way in from each end: the leg uses its whole height to cross, so it never lies flat.
    const h1 = a.y + (b.y - a.y) * 0.35;
    const h2 = a.y + (b.y - a.y) * 0.65;
    d += `C${r(a.x)} ${r(h1)} ${r(b.x)} ${r(h2)} ${r(b.x)} ${r(b.y)}`;
    let px = a.x;
    let py = a.y;
    for (let s = 1; s <= STEPS; s++) {
      const t = s / STEPS;
      const x = cubic(a.x, a.x, b.x, b.x, t);
      const y = cubic(a.y, h1, h2, b.y, t);
      total += Math.hypot(x - px, y - py);
      ys.push(y);
      ls.push(total);
      px = x;
      py = y;
    }
  }
  // Our own chords are the fallback where the path cannot be measured.
  return { d, ...(sample(d) ?? { total, ys, ls }) };
}

function lookup(from: number[], to: number[], value: number) {
  const end = from.length - 1;
  if (value <= from[0]) return to[0];
  if (value >= from[end]) return to[end];
  let lo = 0;
  let hi = end;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (from[m] <= value) lo = m;
    else hi = m;
  }
  const span = from[hi] - from[lo];
  return span > 0 ? to[lo] + ((value - from[lo]) / span) * (to[hi] - to[lo]) : to[lo];
}

/** How far along the road the point at height y is. */
export function lengthAtY(road: RoadGeometry, y: number) {
  return lookup(road.ys, road.ls, y);
}

/** The height of the point that far along the road. */
export function yAtLength(road: RoadGeometry, length: number) {
  return lookup(road.ls, road.ys, length);
}

type RoadProps = {
  d: string;
  width: number;
  height: number;
  /** The height the rover has reached, in px: the road above it is the trail. */
  reach: MotionValue<number>;
  /** The trail's opacity: it leaves with the rover. */
  trail: MotionValue<number>;
  /** The road fades out between these two heights. */
  fade: [number, number];
  /** Draw the whole road as one plain line and leave the trail out. */
  still?: boolean;
  className?: string;
};

/** How far the road takes to come out of the horizon, in px. */
const RISE = 120;

/**
 * One hairline down the page. The part behind the rover is the same line in amber: it is drawn once and
 * uncovered by two opposite transforms, so a scroll frame paints nothing.
 */
export function Road({ d, width, height, reach, trail, fade, still, className }: RoadProps) {
  const id = useId().replace(/:/g, "");
  const cover = useTransform(reach, (y) => y - height);
  const hold = useTransform(reach, (y) => height - y);
  const at = (y: number) => Math.min(1, Math.max(0, y / height));
  const box = { width, height, viewBox: `0 0 ${width} ${height}`, fill: "none" } as const;
  return (
    <div aria-hidden="true" className={className} style={{ width, height }}>
      <svg {...box} className="absolute left-0 top-0">
        <defs>
          {/* The fades are in the strokes themselves, so no page-tall mask is composited. */}
          <linearGradient id={`${id}-road`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={height}>
            <stop offset="0" stopOpacity="0" style={{ stopColor: "var(--color-line-strong)" }} />
            <stop offset={at(RISE)} style={{ stopColor: "var(--color-line-strong)" }} />
            <stop offset={at(fade[0])} style={{ stopColor: "var(--color-line-strong)" }} />
            <stop offset={at(fade[1])} stopOpacity="0" style={{ stopColor: "var(--color-line-strong)" }} />
          </linearGradient>
          <linearGradient id={`${id}-trail`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={height}>
            <stop offset="0" stopOpacity="0" style={{ stopColor: "var(--color-amber)" }} />
            <stop offset={at(RISE)} stopOpacity="0.6" style={{ stopColor: "var(--color-amber)" }} />
            <stop offset="1" stopOpacity="0.6" style={{ stopColor: "var(--color-amber)" }} />
          </linearGradient>
        </defs>
        <path d={d} stroke={`url(#${id}-road)`} strokeWidth="1" />
      </svg>
      {!still && (
        <motion.div className="absolute inset-0 overflow-hidden will-change-transform" style={{ y: cover, opacity: trail }}>
          <motion.svg {...box} className="absolute left-0 top-0 will-change-transform" style={{ y: hold }}>
            <path d={d} stroke={`url(#${id}-trail)`} strokeWidth="1" />
          </motion.svg>
        </motion.div>
      )}
    </div>
  );
}
