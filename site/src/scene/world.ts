/*
 * The valley, in ground units (x to the right, y away from the viewer at the hero and up the screen
 * when the camera looks straight down, z up). Camps and roads are fixed here so the shader, the overlay
 * and the DOM hit targets agree. Positions are a drawing, not data: only the facts in src/lib/facts.ts
 * carry meaning.
 *
 * The geography is the scenario's reachability (facts.ts `channels`), drawn: Alice is only on the upper
 * road (town), Dave only on the lower one (pod), so Dave's camp sits across a ravine and the only way to
 * him is a narrow bridge. No road runs between Alice and Dave, and nothing is drawn there.
 *
 * The camp ids (alice, bob, carol, dave) are internal keys. Through the capabilities the valley stands for any
 * team, so no camp's name is ever drawn as text outside beats/example.ts (draw.ts NAMES).
 */
import { channels, team } from "@/lib/facts";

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

/** A pose on the ground: a point and a heading (radians, ground space). */
export type Pose = { x: number; y: number; ang: number };

export const CAMPS: Record<CampId, { x: number; y: number }> = {
  alice: { x: -5.0, y: 12.0 },
  bob: { x: -1.6, y: 7.6 },
  carol: { x: 1.8, y: 9.4 },
  dave: { x: 5.6, y: 2.2 },
};

export const CAMP_ORDER: readonly CampId[] = ["alice", "bob", "carol", "dave"];

const P = (id: CampId): Vec2 => [CAMPS[id].x, CAMPS[id].y];

/** Where the upper road from Alice splits for Bob and Carol. */
export const JUNCTION: Vec2 = [-2.6, 9.0];
/** The middle of the narrow bridge that carries the lower road over the ravine to Dave. */
export const BRIDGE: Vec2 = [3.9, 4.9];
/** The bridge's two ends, on either bank (the plank drawing spans them). */
export const BRIDGE_SPAN: readonly [Vec2, Vec2] = [
  [3.35, 5.75],
  [4.45, 4.05],
];

/**
 * The ravine between {Bob, Carol} and Dave: a polyline and its half-width. The ground shader carves it
 * as a dark trough (worldShader.ts reads these same points, written into its source).
 */
export const RAVINE: readonly Vec2[] = [
  [-2.5, -4.5],
  [1.2, 0.4],
  [3.9, 4.9],
  [6.4, 7.6],
  [10.5, 9.8],
];
export const RAVINE_WIDTH = 1.1;

/** Where the rover parks beside Alice's tent when it joins the team. */
export const PARK_ALICE: Vec2 = [-4.1, 12.6];
/** Where the road forks: the marker stone, the point the run went back to. */
export const FORK_POINT: Vec2 = [-6.6, 7.4];

/* The channel roads as their pieces, each drawn once. */
const TOWN_ALICE = spline([P("alice"), [-3.9, 10.7], JUNCTION]);
const TOWN_BOB = spline([JUNCTION, [-2.0, 8.2], P("bob")]);
const TOWN_CAROL = spline([JUNCTION, [-0.6, 9.9], P("carol")]);
const POD_BOB_CAROL = spline([P("bob"), [0.1, 7.4], P("carol")]);
const POD_CAROL_BRIDGE = spline([P("carol"), [3.0, 7.2], BRIDGE_SPAN[0], BRIDGE]);
const POD_BRIDGE_DAVE = spline([BRIDGE, BRIDGE_SPAN[1], [5.0, 3.2], P("dave")]);

/** Where the record beat leaves the car and the study's route starts: the seat camp's parking place. */
export const STUDY_FROM: Vec2 = PARK_ALICE;

/** branch-1's way, from the fork: shared by the road and the rover's tracks. */
const BRANCH1: Vec2[] = [FORK_POINT, [-5.9, 5.5], [-4.3, 4.1], [-2.0, 3.7], [0.4, 4.3], [2.0, 4.85], [2.85, 5.45]];

export const ROADS = {
  /** The upper road (town: Alice, Bob, Carol), as the pieces to draw. */
  town: [TOWN_ALICE, TOWN_BOB, TOWN_CAROL] as readonly Path[],
  /** The lower road (pod: Bob, Carol, Dave), as the pieces to draw. The last piece crosses the bridge. */
  pod: [POD_BOB_CAROL, POD_CAROL_BRIDGE, POD_BRIDGE_DAVE] as readonly Path[],
  /** The rover's way in: switchbacks from the far ridge down to Alice's camp. */
  approach: spline([
    [0, 26],
    [2.4, 23.4],
    [-1.6, 21.2],
    [1.2, 18.6],
    [-2.6, 16.6],
    [-1.6, 14.4],
    PARK_ALICE,
  ]),
  /** Shared history: from Alice's camp down the open left side to revision 17. */
  trunk: spline([PARK_ALICE, [-5.2, 11.0], [-6.3, 9.3], FORK_POINT]),
  /** branch-0 (a ticket number): left, faded, rolled back. */
  branch0: spline([FORK_POINT, [-7.7, 5.6], [-8.3, 3.4], [-8.1, 1.0]]),
  /**
   * branch-1: right, bright, completed. It turns back in under the team, below Bob, and runs on to the foot of the
   * bridge, so the new road ends at the way over to the far camp as the change reaches it. It never crosses a road.
   */
  branch1: spline(BRANCH1),
} as const;

/**
 * The approach's last bend above Alice's camp: the rover beat's framing keeps it in view with the camps, so
 * the car's last switchback is seen and the team never shrinks into a corner.
 */
export const APPROACH_BEND: Vec2 = [-1.6, 14.4];

/** The rover's tracks after the rewind: the trunk, then branch-1. The record beat drives back up them. */
export const TRACKS: Path = spline([PARK_ALICE, [-5.2, 11.0], [-6.3, 9.3], ...BRANCH1]);
/** Length along TRACKS where the marker stone stands. */
export const TRACKS_FORK_L = nearest(TRACKS, FORK_POINT[0], FORK_POINT[1]);

/** The seat Rover takes in the join: the car stands inside the seat camp's tent (bec8c6f SEAT_ALICE). */
export const SEAT_POSE: Pose = { x: CAMPS.alice.x, y: CAMPS.alice.y, ang: Math.PI / 2 };

/** Step in: on the upper road between the seat camp and the junction, headlights down the road toward the others. */
export const GATE_UPPER: Pose = (() => {
  const q = at(TOWN_ALICE, TOWN_ALICE.total * 0.55);
  return { x: q.x, y: q.y, ang: q.ang };
})();

/**
 * Step in: where the car stands, beside the upper road a little way down from the seat camp, its beams thrown
 * across the road at GATE_UPPER, so every word the seat camp sends to the team passes through them.
 */
export const STAND: Pose = (() => {
  const n = GATE_UPPER.ang + Math.PI / 2;
  const d = 1.75;
  return { x: GATE_UPPER.x + Math.cos(n) * d, y: GATE_UPPER.y + Math.sin(n) * d, ang: n + Math.PI };
})();

/**
 * Each camp's tool: a small mast about 0.9 ground units from the tent, on the side away from its roads. Only
 * the step-in beat draws one (beside bob), but every camp has a place so the mark is generic.
 */
export const TOOLS: Record<CampId, Vec2> = {
  alice: [-5.85, 12.45],
  bob: [-2.35, 7.05],
  carol: [2.5, 10.0],
  dave: [6.3, 1.7],
};

/**
 * The study: twelve more valleys like this one across the plain, as offsets of this valley's camps. With the
 * home valley at [0, 0] that makes 13, one per experiment of the study the copy names (facts.ts study).
 *
 * They are laid out for the study's camera (camera.ts STUDY: 60 high, about 34 degrees below the horizon), so
 * the field fills the whole frame in perspective: three near valleys along the foot of the frame, larger, a
 * middle band, and the far ones high up toward the horizon, smaller and fading into the fog. The home valley
 * sits in the middle band, right of centre, where the camera's rise leaves it. A desktop frame is wide and a
 * phone's tall, so each has its own layout of the same thirteen (the phone's fills the room under the copy);
 * study.ts plans its route through whichever the viewport uses. No two closer than 18 ground units, and on desktop none
 * under the copy column.
 */
export const VALLEY_OFFSETS: readonly Vec2[] = [
  [-59, -20],
  [-30, -18],
  [16, -20],
  [-20, 5],
  [27, 7],
  [-75, -6],
  [-9, 37],
  [27, 44],
  [-48, 136],
  [67, 76],
  [-32, 85],
  [19, 110],
];
/** The same thirteen on a phone: a tall field under the copy, two or three across. */
export const VALLEY_OFFSETS_PHONE: readonly Vec2[] = [
  [-24, -21],
  [-6, -22],
  [-25, 0],
  [-34, 29],
  [-12, 27],
  [10, 33],
  [-25, 61],
  [3, 65],
  [-48, 101],
  [-12, 107],
  [22, 113],
  [-36, 164],
];

/** Every valley of the study: home first, then the offsets in order (study.ts plans the route through them). */
export const VALLEYS: readonly Vec2[] = [[0, 0], ...VALLEY_OFFSETS];
export const VALLEYS_PHONE: readonly Vec2[] = [[0, 0], ...VALLEY_OFFSETS_PHONE];

export type Channel = keyof typeof channels;

/**
 * The road a message from `from` to `to` travels on `channel`, or null when the two do not share it.
 * Bob and Carol share both roads, so the caller says which. Alice and Dave share none.
 */
export function route(from: CampId, to: CampId, channel: Channel): Path | null {
  const members: readonly string[] = channels[channel];
  if (from === to || !members.includes(from) || !members.includes(to)) return null;
  const key = `${channel}:${from}>${to}`;
  let path = routeCache.get(key);
  if (!path) {
    const fwd = ROUTE_POINTS[`${channel}:${from}>${to}`];
    const back = ROUTE_POINTS[`${channel}:${to}>${from}`];
    const pts = fwd ?? (back ? back.slice().reverse() : null);
    if (!pts) return null;
    path = spline(pts);
    routeCache.set(key, path);
  }
  return path;
}

const routeCache = new Map<string, Path>();
const pts = (p: Path) => p.p.filter((_, i) => i % 4 === 0 || i === p.p.length - 1);
const join = (...paths: Path[]) => paths.flatMap((p, i) => (i ? pts(p).slice(1) : pts(p)));
const rev = (p: Path) => pts(p).slice().reverse();
const ROUTE_POINTS: Record<string, Vec2[]> = {
  "town:alice>bob": join(TOWN_ALICE, TOWN_BOB),
  "town:alice>carol": join(TOWN_ALICE, TOWN_CAROL),
  "town:bob>carol": [...rev(TOWN_BOB), ...pts(TOWN_CAROL).slice(1)],
  "pod:bob>carol": pts(POD_BOB_CAROL),
  "pod:carol>dave": join(POD_CAROL_BRIDGE, POD_BRIDGE_DAVE),
  "pod:bob>dave": join(POD_BOB_CAROL, POD_CAROL_BRIDGE, POD_BRIDGE_DAVE),
};
