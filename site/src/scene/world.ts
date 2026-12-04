/*
 * The valley, in ground units (x to the right, y away from the viewer at the hero, z up).
 * Camps and roads are fixed here so the shader, the overlay and the DOM hit targets agree.
 * Positions are a drawing, not data: only the facts in src/lib/facts.ts carry meaning.
 */
import { team } from "@/lib/facts";

export type Vec2 = readonly [number, number];
export type CampId = (typeof team)[number]["id"];

export type Path = {
  /** Sampled points, about every `step` ground units. */
  p: Vec2[];
  /** Cumulative length at each point. */
  len: number[];
  total: number;
};

export type PathPoint = { x: number; y: number; /** Heading in ground space, radians. */ ang: number };

/** A Catmull-Rom spline through `pts`, sampled by arc length. */
export function spline(pts: readonly Vec2[], step = 0.06): Path {
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(i - 1, 0)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(i + 2, pts.length - 1)]!;
    const seg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(seg / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]!);
  const len = [0];
  for (let i = 1; i < out.length; i++) {
    len.push(len[i - 1]! + Math.hypot(out[i]![0] - out[i - 1]![0], out[i]![1] - out[i - 1]![1]));
  }
  return { p: out, len, total: len[len.length - 1]! };
}

/** The point `l` units along `path` (clamped), with its heading. */
export function at(path: Path, l: number): PathPoint {
  const d = Math.max(0, Math.min(path.total, l));
  let lo = 0;
  let hi = path.len.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (path.len[m]! < d) lo = m;
    else hi = m;
  }
  const a = path.p[lo]!;
  const b = path.p[hi]!;
  const span = path.len[hi]! - path.len[lo]! || 1;
  const t = (d - path.len[lo]!) / span;
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, ang: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

/** Length along `path` of the sample nearest to (x, y). */
export function nearest(path: Path, x: number, y: number) {
  let best = Infinity;
  let bl = 0;
  path.p.forEach((q, i) => {
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (d < best) {
      best = d;
      bl = path.len[i]!;
    }
  });
  return bl;
}

/** The same path run backwards (for lettering that must read left to right). */
export function reversed(path: Path): Path {
  return spline(path.p.slice().reverse(), 0.06);
}

/** Where the road forks: the milepost of revision 17. */
export const FORK_POINT: Vec2 = [0, 6];

export const CAMPS: Record<CampId, { x: number; y: number; /** Label side: -1 left, 1 right. */ side: -1 | 1 }> = {
  alice: { x: -1.25, y: 0.3, side: -1 },
  bob: { x: -5.3, y: 10.4, side: -1 },
  carol: { x: 0, y: 15.7, side: 1 },
  dave: { x: 5.3, y: 10.4, side: 1 },
};

export const CAMP_ORDER: readonly CampId[] = ["alice", "bob", "carol", "dave"];

export const ROADS = {
  /** The road the rover arrives on, from far beyond the hero's horizon to Alice's camp. */
  approach: spline([
    [0, -60],
    [0.2, -34],
    [-0.4, -20],
    [0.5, -9],
    [-0.2, -3],
    [0, 0],
  ]),
  /** Shared history: from Alice's camp to revision 17. Never drawn as rolled back. */
  trunk: spline([[0, 0], [0.5, 2.4], [-0.2, 4.4], FORK_POINT]),
  /** branch-0: left, past Bob, ending just short of Carol. */
  branch0: spline([FORK_POINT, [-1.4, 7.4], [-3.5, 9.3], [-3.6, 11.8], [-2, 13.7], [-0.45, 15.05]]),
  /** branch-1: right, past Dave, ending just short of Carol. */
  branch1: spline([FORK_POINT, [1.4, 7.4], [3.5, 9.3], [3.6, 11.8], [2, 13.7], [0.45, 15.05]]),
} as const;

/** Length along each branch where the rover passes the camps that branch reached (facts.ts fork.reached). */
export const REACH = {
  branch0: { bob: nearest(ROADS.branch0, CAMPS.bob.x, CAMPS.bob.y), carol: ROADS.branch0.total },
  branch1: { dave: nearest(ROADS.branch1, CAMPS.dave.x, CAMPS.dave.y), carol: ROADS.branch1.total },
} as const;

/** Alice's seat for L0: the rover parks inside her camp. Beside the run for L1: on the trunk by her camp. */
export const SEAT_L0: Vec2 = [CAMPS.alice.x, CAMPS.alice.y];
export const SEAT_L1: Vec2 = [0.15, 0.6];
