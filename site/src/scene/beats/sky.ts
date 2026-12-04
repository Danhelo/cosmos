/*
 * Unit "sky": the L2 beat (story time 7.2 .. 8.6). The camera tilts up on its own (camera.ts).
 *
 * update: the rover leaves where the fork beat parked it (the end of branch-1) and its light lifts
 * off the ground and goes out, so the reader's eye goes up with it.
 *
 * draw: the run the reader just drove becomes the brightest constellation. From LIFT_FROM its roads,
 * camps and the revision 17 milepost are picked up exactly where they lie on the ground and carried,
 * curves and all, into the sky: the trunk in fg, branch-0 dashed where it was rolled back, branch-1
 * solid. Then the sky performs L2's loop, each step lit in L2Copy as its event shows (STEP_AT, in
 * facts.ts l2.steps order):
 * - hypothesise: the run is lifted off the map, the question it was about;
 * - design: other runs are laid out across the sky, each a faint dotted plan of its roads;
 * - run: each plan is driven from its start, its points brightening behind a small live light;
 * - analyse: each run's roads go back to faint sky, leaving the camps it ended at as its stars;
 * - review: a light retraces the reader's run, up the trunk and down branch-1;
 * - claims: the camps branch-1 reached (Carol and Dave, facts.ts fork) turn amber, once brightening.
 * The other runs are a picture of "many runs", not data: their shapes, places and sizes mean nothing,
 * no two are alike, and they fade with depth into the stars so no count is implied.
 *
 * The handoff to cosmos (past the rest, 8.47 .. 8.6): the other runs sink into the star field, the land
 * at the foot of the sky goes dark, and the reader's run folds flat onto one axis (the trunk, then the
 * two branches leaving it at 17), the shape the cosmos chart below draws in full.
 */
import { branchOf } from "@/lib/facts";

import { cameraAt, project } from "../camera";
import { ink } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById } from "../story";
import { at, CAMP_ORDER, type CampId, CAMPS, FORK_POINT, type Path, REACH, ROADS, type Vec2 } from "../world";

const beat = beatById("l2");

/**
 * Story time at which each of L2's six steps lights (facts.ts l2.steps order), each with the sky event
 * that shows it, so a word never lights ahead of what it names. The last lands before the rest (8.45).
 * Shared with L2Copy.
 */
export const STEP_AT = [7.44, 7.63, 7.82, 8.01, 8.2, 8.37] as const;
/** How long a step's change takes in story time. */
const STEP_EASE = 0.06;
/** The sentence arrives with the sky, as the camera's tilt gets under way. Shared with L2Copy. */
export const SENTENCE_IN = [7.26, 7.44] as const;

/** The number of steps lit at story time s (0..6). */
export function stepsLit(s: number) {
  return STEP_AT.filter((at) => s >= at).length;
}

/** The lift: picked up off the ground at LIFT_FROM (where the camera has only begun to tilt), settled by LIFT_TO. */
const LIFT_FROM = 7.3;
const LIFT_TO = 7.95;
/** The handoff to cosmos, after the rest. */
const END = [8.47, 8.6] as const;

/* Ground to sky: one affine map, height 1, centred on the camps and the fork, y up on screen. */
const FLAT = (() => {
  const ys = [...CAMP_ORDER.map((id) => CAMPS[id].y), FORK_POINT[1]];
  const y0 = Math.min(...ys);
  const span = Math.max(...ys) - y0;
  const my = y0 + span / 2;
  const xs = [...CAMP_ORDER.map((id) => CAMPS[id].x), FORK_POINT[0]];
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
  return (x: number, y: number): Vec2 => [(x - mx) / span, -(y - my) / span];
})();

type Kind = "trunk" | "branch0" | "branch1";
const ROAD_OF: Record<Kind, Path> = { trunk: ROADS.trunk, branch0: ROADS.branch0, branch1: ROADS.branch1 };
const SAMPLES: Record<Kind, number> = { trunk: 24, branch0: 40, branch1: 40 };

/** The camps branch-1 reached: the claim L2 checks. */
const COMPLETED: readonly CampId[] = branchOf("branch-1").reached;
/** Where each camp lies along the road the reader drove last (Bob only on branch-0). */
const CAMP_ON: Record<CampId, [Kind, number]> = {
  alice: ["trunk", 0],
  bob: ["branch0", REACH.branch0.bob],
  dave: ["branch1", REACH.branch1.dave],
  carol: ["branch1", REACH.branch1.carol],
};

/*
 * The folded form at the handoff, in the same unit space: the trunk along the axis up to 17, the two
 * branches leaving it there for their own rails, branch-0 above and branch-1 below, as in the cosmos
 * chart. FOLD_AT matches that chart's FORK_AT.
 */
const FOLD_W = 1.5;
const FOLD_AT = 0.42;
const FOLD_GAP = 0.15;
function folded(kind: Kind, u: number): Vec2 {
  const x0 = -FOLD_W / 2;
  const x17 = x0 + FOLD_W * FOLD_AT;
  if (kind === "trunk") return [lerp(x0, x17, u), 0];
  // Unit y grows down the screen: branch-0 takes the upper rail.
  const side = kind === "branch0" ? -1 : 1;
  return [lerp(x17, FOLD_W / 2, u), side * FOLD_GAP * smooth(0, 0.18, u)];
}

/*
 * Where a constellation sits: centre [x, y] as shares of the viewport, height as a share of its height,
 * a turn in radians, and how near it is (1 the reader's run; lower is further off: fainter and slower).
 */
type Place = readonly [x: number, y: number, h: number, rot: number, near: number];
const FIRST = { desktop: [0.69, 0.4, 0.4, 0.05, 1] as Place, phone: [0.52, 0.64, 0.23, 0.04, 1] as Place };
/** Where the fold settles: level, a little wider, low in the sky. */
const FOLD = { desktop: [0.7, 0.5, 0.38, 0, 1] as Place, phone: [0.5, 0.66, 0.27, 0, 1] as Place };

/*
 * The other runs. Each is the valley's roads bent into a shape of its own (seeded below): which
 * branches it took and how far, mirrored or not, stretched, and with its own wander. Placed by hand,
 * loosely and off any grid, around the reader's run and clear of the copy column.
 */
type Run = {
  place: Place;
  /** Its own delay in the loop, so the runs are not drawn in lockstep. */
  lag: number;
  roads: { kind: Kind; pts: Vec2[] }[];
  /** The camps at the ends of what it drove. */
  stars: Vec2[];
  /** Per point brightness, so a run reads as stars of uneven light rather than a dotted line. */
  shine: number[][];
};

/** Deterministic, so the sky is the same on every visit. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function makeRun(seed: number, place: Place): Run {
  const r = seeded(seed);
  r();
  const mirror = r() < 0.45 ? -1 : 1;
  const stretch = 0.75 + r() * 0.55;
  const lean = (r() - 0.5) * 0.5;
  const amp = 0.35 + r() * 0.9;
  const k1 = 0.25 + r() * 0.35;
  const k2 = 0.2 + r() * 0.4;
  const ph1 = r() * 6.28;
  const ph2 = r() * 6.28;
  // How far each road was driven: a run may never have been rolled back (no branch-0), or stop short.
  const reach: Record<Kind, number> = {
    trunk: 0.55 + r() * 0.45,
    branch0: r() < 0.4 ? 0 : 0.35 + r() * 0.65,
    branch1: 0.4 + r() * 0.6,
  };
  if (reach.branch0 > 0 || reach.branch1 > 0) reach.trunk = 1;
  const bend = (x: number, y: number): Vec2 => {
    const yy = y * stretch;
    const xx = mirror * x + lean * yy + amp * Math.sin(k1 * yy + ph1);
    return FLAT(xx, yy + amp * 0.6 * Math.sin(k2 * x + ph2) - (stretch - 1) * 7);
  };
  const roads: Run["roads"] = [];
  const stars: Vec2[] = [bend(0, 0)];
  const shine: number[][] = [];
  for (const kind of ["trunk", "branch0", "branch1"] as const) {
    if (reach[kind] <= 0) continue;
    const road = ROAD_OF[kind];
    const end = road.total * reach[kind];
    const n = Math.max(4, Math.round(end / 0.5));
    const pts: Vec2[] = [];
    const row: number[] = [];
    for (let i = 0; i <= n; i++) {
      const q = at(road, (end * i) / n);
      pts.push(bend(q.x, q.y));
      row.push(0.45 + r() * 0.55);
    }
    roads.push({ kind, pts });
    shine.push(row);
    if (kind !== "trunk") stars.push(pts[pts.length - 1]!);
  }
  return { place, lag: r() * 0.35, roads, stars, shine };
}

const RUNS = {
  desktop: (
    [
      [0.885, 0.19, 0.19, 0.42, 0.72],
      [0.955, 0.58, 0.13, -0.55, 0.5],
      [0.545, 0.11, 0.1, -0.3, 0.42],
      [0.81, 0.7, 0.1, 0.95, 0.46],
      [0.535, 0.6, 0.075, 2.6, 0.28],
      [0.73, 0.08, 0.065, 1.7, 0.3],
      [0.99, 0.33, 0.085, -1.25, 0.32],
    ] as Place[]
  ).map((p, i) => makeRun(7919 * (i + 3), p)),
  phone: (
    [
      [0.15, 0.55, 0.115, -0.42, 0.6],
      [0.87, 0.5, 0.1, 0.5, 0.5],
      [0.84, 0.76, 0.075, 2.2, 0.36],
      [0.19, 0.77, 0.06, 1.4, 0.3],
    ] as Place[]
  ).map((p, i) => makeRun(7919 * (i + 3), p)),
};

/** A constellation's placement in CSS px: a function from unit coordinates to the screen. */
function placer(f: Frame, p: Place, dy = 0) {
  const { width: W, height: H } = f.viewport;
  const cx = p[0] * W;
  const cy = p[1] * H + dy;
  const size = p[2] * H;
  const co = Math.cos(p[3]);
  const si = Math.sin(p[3]);
  return (u: Vec2): Vec2 => [cx + (u[0] * co - u[1] * si) * size, cy + (u[0] * si + u[1] * co) * size];
}

const mixPlace = (a: Place, b: Place, t: number): Place => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
  lerp(a[3], b[3], t),
  b[4],
];

/** Strokes a polyline. */
function line(ctx: CanvasRenderingContext2D, pts: readonly Vec2[], style: string, width: number, dash: number[] = []) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

function dot(ctx: CanvasRenderingContext2D, [x, y]: Vec2, r: number, style: string) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = style;
  ctx.fill();
}

type Time = { lift: number; design: number; drive: number; analyse: number; review: number; claims: number; pulse: number; end: number };

/**
 * The reader's run: lifted from where it lay on the ground into its place in the sky, keeping its
 * curves. While it lifts it keeps the ground's ink and its lines thin toward hairlines; at the end it
 * folds flat onto the axis the cosmos chart uses.
 */
function drawFirst(ctx: CanvasRenderingContext2D, f: Frame, t: Time) {
  const { width: W, height: H, phone } = f.viewport;
  // The ground under the camera now, so the run peels off the roads exactly where they are drawn;
  // where a point has gone behind the camera, where it was when the lift began.
  const then = cameraAt(LIFT_FROM, phone, W / H);
  // The anchor slides from the one to the other over the first half of the lift, so a point that
  // the tilting camera throws far off the screen never drags the settling stars after it.
  const hold = smooth(0, 0.55, t.lift);
  const ground = (x: number, y: number): Vec2 | null => {
    const a = project(then, W, H, x, y);
    const n = f.project(x, y) ?? a;
    if (!a || !n) return null;
    // Held within a few screens: a point just in front of the camera projects to thousands of px.
    return [lerp(clamp(n.x, -W, 2 * W), a.x, hold), lerp(clamp(n.y, -H, 3 * H), a.y, hold)];
  };
  const fold = t.end * t.end * (3 - 2 * t.end);
  const place = mixPlace(phone ? FIRST.phone : FIRST.desktop, phone ? FOLD.phone : FOLD.desktop, fold);
  const sky = placer(f, place);
  const e = t.lift * t.lift * (3 - 2 * t.lift);
  const mixed = (g: Vec2 | null, s: Vec2): Vec2 => (g ? [lerp(g[0], s[0], e), lerp(g[1], s[1], e)] : s);
  // Picked up over the first stretch, so it takes over from the ground's own drawing with no jump.
  const shown = smooth(0, 0.12, t.lift);
  const pointOf = (kind: Kind, l: number): Vec2 => {
    const road = ROAD_OF[kind];
    const q = at(road, l);
    const u = FLAT(q.x, q.y);
    const flat = folded(kind, l / road.total);
    return mixed(ground(q.x, q.y), sky([lerp(u[0], flat[0], fold), lerp(u[1], flat[1], fold)]));
  };

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Reviewing brightens the road it retraces (the trunk and branch-1), a little and for good.
  const checked = 0.85 + 0.15 * smooth(0.6, 1, t.review);
  for (const kind of ["branch0", "trunk", "branch1"] as const) {
    const road = ROAD_OF[kind];
    const n = SAMPLES[kind];
    const pts: Vec2[] = [];
    for (let i = 0; i <= n; i++) pts.push(pointOf(kind, (road.total * i) / n));
    if (kind === "trunk") line(ctx, pts, ink("fg", checked * shown), lerp(2, 1.25, e));
    else if (kind === "branch0") line(ctx, pts, ink("muted", shown), lerp(1.25, 1, e), [3, 5]);
    else {
      // branch-1 cools from the live amber of the drive to fg: in the sky it is a run that has finished.
      // Folded at the end, it is amber again, as the chart below draws it: the branch that completed.
      const warm = Math.max(1 - e, fold);
      if (warm > 0.01) line(ctx, pts, ink("amber", 0.95 * shown * warm), lerp(2.25, 1.25, e));
      line(ctx, pts, ink("fg", checked * shown * (1 - warm)), lerp(2.25, 1.25, e));
    }
  }

  // Revision 17, the auditor's hand: the milepost where the branches leave the trunk.
  dot(ctx, pointOf("trunk", ROADS.trunk.total), lerp(2, 2.2, e), ink("violet", shown));

  // The camps become its stars. At "claims", the camps branch-1 reached turn amber and brighten once.
  // Folded, the stars are no longer on the axis's rails, so they go out.
  const stars = shown * e * (1 - fold);
  if (stars > 0.01) {
    for (const id of CAMP_ORDER) {
      const [kind, l] = CAMP_ON[id];
      const p = pointOf(kind, l);
      const warm = COMPLETED.includes(id) ? t.claims : 0;
      const r = (phone ? 2 : 2.3) + warm * (0.4 + 1.2 * t.pulse);
      dot(ctx, p, r, ink("fg", stars * (1 - warm)));
      if (warm > 0.01) dot(ctx, p, r, ink("amber", stars * warm));
    }
  }

  // Review: a light runs back over the road the run completed on, up the trunk and down branch-1.
  if (t.review > 0 && t.review < 1) {
    const total = ROADS.trunk.total + ROADS.branch1.total;
    const d = t.review * total;
    const p = d < ROADS.trunk.total ? pointOf("trunk", d) : pointOf("branch1", d - ROADS.trunk.total);
    dot(ctx, p, phone ? 2 : 2.4, ink("fg", 1 - smooth(0.85, 1, t.review)));
  }
}

/**
 * Another run: laid out from the reader's run to its own place (design), driven point by point from
 * its start (run), then left as its end stars while its roads go back to faint sky (analyse).
 */
function drawRun(ctx: CanvasRenderingContext2D, f: Frame, run: Run, from: Place, t: Time) {
  const o = clamp(t.design * 1.3 - run.lag);
  if (o <= 0) return;
  const near = run.place[4];
  const H = f.viewport.height;
  // Parallax: further runs settle a little later as the camera tilts up, and drift as the sky turns.
  const dy = (1 - smooth(7.5, 8.25, f.s)) * -0.05 * H * (0.4 + near) + (f.s - 8.2) * 0.02 * H * (1 - near);
  const e = o * o * (3 - 2 * o);
  const P = placer(f, mixPlace(from, run.place, e), dy);
  const fade = smooth(0, 0.4, o) * (1 - 0.85 * t.end);
  const driven = clamp(t.drive * 1.25 - run.lag * 0.7);
  const left = 1 - 0.55 * t.analyse;
  const size = lerp(0.95, 1.6, near);

  run.roads.forEach((road, ri) => {
    const n = road.pts.length - 1;
    // Each road takes its share of the drive: the trunk first, then the branches together.
    const start = road.kind === "trunk" ? 0 : 0.45;
    const span = road.kind === "trunk" ? 0.45 : 0.55;
    const k = clamp((driven - start) / span);
    let front: Vec2 | null = null;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const p = P(road.pts[i]!);
      const lit = u <= k ? 1 : 0;
      if (lit) front = p;
      const sh = run.shine[ri]![i]!;
      const plan = (0.24 + 0.2 * near) * sh;
      const live = (0.55 + 0.4 * near) * sh * left;
      ctx.fillStyle = ink("accent", fade * (lit ? Math.max(plan, live) : plan));
      const r = size * (0.7 + 0.5 * sh);
      ctx.fillRect(p[0] - r / 2, p[1] - r / 2, r, r);
    }
    // The run's own light at the front of its drive, out once the road is driven.
    if (front && k > 0 && k < 1) dot(ctx, front, lerp(1.1, 1.7, near), ink("amber", 0.9 * fade));
  });

  // Its stars: the start, and the camps at the ends of what it drove, kept once it has been analysed.
  const kept = fade * (0.45 + 0.5 * near) * lerp(smooth(0.6, 1, driven), 1, t.analyse);
  if (kept > 0.01) for (const s of run.stars) dot(ctx, P(s), lerp(0.9, 1.7, near), ink("fg", kept));
}

export const skyLayer: Layer = {
  id: "l2",
  span: [beat.from, beat.to],
  update(f) {
    // Where the fork beat parked the rover; recomputed, since the fork layer stops posing it here.
    const road = ROADS.branch1;
    const end = at(road, road.total);
    f.rover = {
      path: road,
      l: road.total,
      x: end.x,
      y: end.y,
      ang: end.ang,
      lift: 3 * smooth(7.3, 8.0, f.s),
      alpha: 1 - smooth(7.6, 7.9, f.s),
      live: true,
      reverse: false,
    };
  },
  draw(ctx, f) {
    const s = f.s;
    const R = f.reduced;
    const lift = R ? 1 : ramp(LIFT_FROM, LIFT_TO, s);
    if (lift <= 0) return;
    const step = (i: number, len = STEP_EASE) => (R ? 1 : smooth(STEP_AT[i]!, STEP_AT[i]! + len, s));
    const claimAt = STEP_AT[5];
    const t: Time = {
      lift,
      design: step(1, 0.2),
      drive: R ? 1 : ramp(STEP_AT[2], STEP_AT[3] - 0.02, s),
      analyse: step(3, 0.12),
      review: R ? 1 : ramp(STEP_AT[4], STEP_AT[5] - 0.02, s),
      claims: step(5, 0.05),
      // One brightening as the claims are checked, scrubbed with the scroll, settled by the rest.
      pulse: R ? 0 : Math.sin(Math.PI * ramp(claimAt, claimAt + 0.07, s)),
      end: R ? 0 : ramp(END[0], END[1], s),
    };
    const { width: W, height: H, phone } = f.viewport;

    ctx.save();
    // Night comes down over the land at the foot of the sky, so the stage's last frame is plain sky
    // that meets the cosmos section's night as it scrolls away. A fall of shade, not a glow.
    if (t.end > 0) {
      const g = ctx.createLinearGradient(0, H * 0.55, 0, H);
      g.addColorStop(0, ink("bg", 0));
      g.addColorStop(0.45, ink("bg", 0.9 * t.end));
      g.addColorStop(1, ink("bg", t.end));
      ctx.fillStyle = g;
      ctx.fillRect(0, H * 0.55, W, H * 0.45);
    }
    if (t.design > 0) {
      // The runs live in the sky only: the ground's edge (the horizon) hides any part not yet sky.
      const far = f.project(0, f.cam.y + 4000, 0);
      const horizon = far ? far.y - 10 : H;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, horizon);
      ctx.clip();
      const first = phone ? FIRST.phone : FIRST.desktop;
      for (const run of phone ? RUNS.phone : RUNS.desktop) drawRun(ctx, f, run, first, t);
      ctx.restore();
    }
    drawFirst(ctx, f, t);
    ctx.restore();
  },
};
