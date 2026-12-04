/*
 * Unit "sky": the L2 beat (story time 7.2 .. 8.6). The camera tilts up on its own (camera.ts).
 *
 * update: the rover leaves where the fork beat parked it (the end of branch-1) and its light lifts
 * off the ground and goes out, so the reader's eye goes up with it.
 *
 * draw: the run the reader just drove becomes the first star. At LIFT_FROM its roads and camps are
 * picked up exactly where they lie on the ground, and as the camera tilts up they rise and straighten
 * into one constellation: the four camps as stars, joined only along the roads that were driven (the
 * trunk, branch-0 dashed where it was rolled back, branch-1 solid). Then, with the words of L2Copy
 * (STEP_AT, facts.ts l2.steps order):
 * - design: the run is copied outward into the sky, each copy a dashed plan of the same shape;
 * - run: a solid line drives each copy from Alice's star up the trunk and down both branches;
 * - claims: in the first run, the camps branch-1 reached (Carol and Dave, facts.ts fork) turn amber.
 * The copies are a picture of "many runs", not data: their places, sizes and turns mean nothing, and
 * they fade with distance into the stars so that no count is implied.
 */
import { branchOf } from "@/lib/facts";

import { cameraAt, project } from "../camera";
import { ink } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById } from "../story";
import { at, CAMP_ORDER, type CampId, CAMPS, FORK_POINT, type Path, REACH, ROADS, type Vec2 } from "../world";

const beat = beatById("l2");

/** Story time at which each of L2's six steps lights (facts.ts l2.steps order). Shared with L2Copy. */
export const STEP_AT = [0, 1, 2, 3, 4, 5].map((i) => 7.72 + i * 0.13);
/** How long a step's change takes in story time. */
const STEP_EASE = 0.12;
/** The sentence arrives with the sky, once the tilt is under way. Shared with L2Copy. */
export const SENTENCE_IN = [7.48, 7.72] as const;

/** The number of steps lit at story time s (0..6). */
export function stepsLit(s: number) {
  return STEP_AT.filter((at) => s >= at).length;
}

/** The lift: picked up off the ground at LIFT_FROM (where the camera has only begun to tilt), settled by LIFT_TO. */
const LIFT_FROM = 7.3;
const LIFT_TO = 7.95;

/* The constellation, in unit coordinates (height 1, centred, y up on screen): the camps as stars and
   the fork as the bend where the two branches leave the trunk. */
const SKY = (() => {
  const ys = [...CAMP_ORDER.map((id) => CAMPS[id].y), FORK_POINT[1]];
  const y0 = Math.min(...ys);
  const span = Math.max(...ys) - y0;
  const my = y0 + span / 2;
  const xs = [...CAMP_ORDER.map((id) => CAMPS[id].x), FORK_POINT[0]];
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const flat = (x: number, y: number): Vec2 => [(x - mx) / span, -(y - my) / span];
  const star = Object.fromEntries(CAMP_ORDER.map((id) => [id, flat(CAMPS[id].x, CAMPS[id].y)])) as Record<CampId, Vec2>;
  return { star, fork: flat(FORK_POINT[0], FORK_POINT[1]) };
})();

type Kind = "trunk" | "branch0" | "branch1";
/** One edge of the constellation, and the stretch of road it was on the ground. */
type Edge = { kind: Kind; road: Path; la: number; lb: number; a: Vec2; b: Vec2; /** Share of the drive at a and b. */ da: number; db: number };

const EDGES: readonly Edge[] = (() => {
  const { trunk, branch0, branch1 } = ROADS;
  const total = trunk.total + branch0.total + branch1.total;
  const d = (l: number) => l / total;
  const t0 = trunk.total;
  const b0 = t0 + branch0.total;
  return [
    { kind: "trunk", road: trunk, la: 0, lb: t0, a: SKY.star.alice, b: SKY.fork, da: 0, db: d(t0) },
    { kind: "branch0", road: branch0, la: 0, lb: REACH.branch0.bob, a: SKY.fork, b: SKY.star.bob, da: d(t0), db: d(t0 + REACH.branch0.bob) },
    { kind: "branch0", road: branch0, la: REACH.branch0.bob, lb: branch0.total, a: SKY.star.bob, b: SKY.star.carol, da: d(t0 + REACH.branch0.bob), db: d(b0) },
    { kind: "branch1", road: branch1, la: 0, lb: REACH.branch1.dave, a: SKY.fork, b: SKY.star.dave, da: d(b0), db: d(b0 + REACH.branch1.dave) },
    { kind: "branch1", road: branch1, la: REACH.branch1.dave, lb: branch1.total, a: SKY.star.dave, b: SKY.star.carol, da: d(b0 + REACH.branch1.dave), db: 1 },
  ];
})();
const SAMPLES = 28;

/** The camps the claim reached on the branch the run completed on. */
const COMPLETED: readonly CampId[] = branchOf("branch-1").reached;

/*
 * Where the constellations sit: centre [x, y] as shares of the viewport, height as a share of its
 * height, a small turn in radians, and how near it is (1 the first run, lower further off: thinner
 * and fainter). Placed by hand, loosely like a chart's field: the first run large and right of the
 * copy, the others smaller and turned, the farthest at the edge of what the eye can hold.
 */
type Place = readonly [x: number, y: number, h: number, rot: number, near: number];
const FIRST = { desktop: [0.665, 0.4, 0.34, 0.06, 1] as Place, phone: [0.5, 0.6, 0.21, 0.05, 1] as Place };
const COPIES: { desktop: readonly Place[]; phone: readonly Place[] } = {
  desktop: [
    [0.875, 0.21, 0.2, 0.24, 0.8],
    [0.905, 0.6, 0.15, -0.32, 0.62],
    [0.53, 0.15, 0.12, -0.18, 0.5],
    [0.55, 0.67, 0.095, 0.42, 0.38],
  ],
  phone: [
    [0.16, 0.52, 0.125, -0.22, 0.75],
    [0.85, 0.5, 0.115, 0.28, 0.62],
    [0.83, 0.735, 0.085, -0.36, 0.45],
    [0.17, 0.735, 0.07, 0.4, 0.36],
  ],
};
/** Per copy, a small lag in its own time, so the copies are not drawn in lockstep. Not data. */
const LAG = [0, 0.3, 0.55, 0.8];

/** A constellation's placement in CSS px: a function from unit coordinates to the screen. */
function placer(f: Frame, p: Place) {
  const { width: W, height: H } = f.viewport;
  const cx = p[0] * W;
  const cy = p[1] * H;
  const size = p[2] * H;
  const co = Math.cos(p[3]);
  const si = Math.sin(p[3]);
  return (u: Vec2): Vec2 => [cx + (u[0] * co - u[1] * si) * size, cy + (u[0] * si + u[1] * co) * size];
}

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

/**
 * The first run: the reader's own, lifting from where it lay on the ground at LIFT_FROM into its
 * place in the sky. While it lifts it keeps the ground's ink (the trunk in fg, branch-0 dashed and
 * muted, branch-1 still amber from being driven live) and its lines straighten and thin into hairlines.
 */
function drawFirst(ctx: CanvasRenderingContext2D, f: Frame, lift: number, claims: number) {
  const { width: W, height: H, phone } = f.viewport;
  // The ground under the camera now, so the run peels off the roads exactly where they are drawn;
  // where a point has gone behind the camera, where it was when the lift began.
  const then = cameraAt(LIFT_FROM, phone, W / H);
  // The anchor slides from the one to the other over the first half of the lift, so a point that
  // the tilting camera throws far off the screen never drags the settling stars after it.
  const hold = smooth(0, 0.55, lift);
  const ground = (x: number, y: number): Vec2 | null => {
    const a = project(then, W, H, x, y);
    const n = f.project(x, y) ?? a;
    if (!a || !n) return null;
    // Held within a few screens: a point just in front of the camera projects to thousands of px.
    return [lerp(clamp(n.x, -W, 2 * W), a.x, hold), lerp(clamp(n.y, -H, 3 * H), a.y, hold)];
  };
  const sky = placer(f, phone ? FIRST.phone : FIRST.desktop);
  const e = lift * lift * (3 - 2 * lift);
  const mixed = (g: Vec2 | null, s: Vec2): Vec2 => (g ? [lerp(g[0], s[0], e), lerp(g[1], s[1], e)] : s);
  // Picked up over the first stretch, so it takes over from the ground's own drawing with no jump.
  const shown = smooth(0, 0.12, lift);

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const edge of EDGES) {
    // Each point of the road goes to the same share of the edge's straight line in the sky.
    const placed: Vec2[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      const q = at(edge.road, lerp(edge.la, edge.lb, u));
      placed.push(mixed(ground(q.x, q.y), sky([lerp(edge.a[0], edge.b[0], u), lerp(edge.a[1], edge.b[1], u)])));
    }
    if (edge.kind === "trunk") line(ctx, placed, ink("fg", 0.85 * shown), lerp(2, 1.25, e));
    else if (edge.kind === "branch0") line(ctx, placed, ink("muted", shown), lerp(1.25, 1, e), [3, 5]);
    else {
      // branch-1 cools from the live amber of the drive to fg: in the sky it is a run that has finished.
      if (e < 1) line(ctx, placed, ink("amber", 0.95 * shown * (1 - e)), lerp(2.25, 1.25, e));
      line(ctx, placed, ink("fg", 0.85 * shown * e), lerp(2.25, 1.25, e));
    }
  }

  // The camps become its stars. At "claims", the camps branch-1 reached turn amber.
  for (const id of CAMP_ORDER) {
    const c = CAMPS[id];
    const p = mixed(ground(c.x, c.y), sky(SKY.star[id]));
    const warm = COMPLETED.includes(id) ? claims : 0;
    const r = lerp(2.4, phone ? 2 : 2.25, e) + warm * 0.4;
    dot(ctx, p, r, ink("fg", shown * e * (1 - warm)));
    if (warm > 0.01) dot(ctx, p, r, ink("amber", shown * warm));
  }
}

/**
 * One copy: born at the first run's place and moved out to its own while L2 designs it (`out`),
 * ruled in as a dashed plan, then driven solid (`drive`), all in accent, thinner and fainter the
 * further off it is.
 */
function drawCopy(ctx: CanvasRenderingContext2D, f: Frame, from: Place, to: Place, lag: number, out: number, drive: number) {
  const o = clamp(out * 1.35 - lag * 0.35);
  if (o <= 0) return;
  const e = o * o * (3 - 2 * o);
  const place: Place = [
    lerp(from[0], to[0], e),
    lerp(from[1], to[1], e),
    lerp(from[2], to[2], e),
    lerp(from[3], to[3], e),
    to[4],
  ];
  const P = placer(f, place);
  const near = to[4];
  const alpha = smooth(0, 0.35, o);
  const driven = clamp(drive * 1.3 - lag * 0.3);

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  let front: Vec2 | null = null;
  for (const edge of EDGES) {
    const plan: Vec2[] = [];
    const run: Vec2[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      const p = P([lerp(edge.a[0], edge.b[0], u), lerp(edge.a[1], edge.b[1], u)]);
      const d = lerp(edge.da, edge.db, u);
      if (d <= driven) {
        run.push(p);
        front = p;
      }
      if (d >= driven) plan.push(p);
    }
    // The plan: ruled in dashed as the copy moves out, still there wherever the run has not driven.
    line(ctx, plan, ink("accent", (0.28 + 0.2 * near) * alpha), 1, [2, 4]);
    line(ctx, run, ink("accent", (0.4 + 0.45 * near) * alpha), lerp(1, 1.25, near));
  }
  // The run's own light at the front of its drive, out once the run has finished.
  if (front && driven > 0 && driven < 1) dot(ctx, front, 1.6, ink("amber", 0.95 * alpha * (1 - smooth(0.9, 1, driven))));

  for (const id of CAMP_ORDER) dot(ctx, P(SKY.star[id]), lerp(1.2, 1.8, near), ink("fg", (0.45 + 0.45 * near) * alpha));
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
    const lift = f.reduced ? 1 : ramp(LIFT_FROM, LIFT_TO, s);
    if (lift <= 0) return;
    const step = (i: number) => (f.reduced ? 1 : smooth(STEP_AT[i]!, STEP_AT[i]! + STEP_EASE, s));
    // design moves the copies out; run drives them (over its own step and the two after); claims warms.
    const out = f.reduced ? 1 : smooth(STEP_AT[1]!, STEP_AT[2]! + 0.05, s);
    const drive = f.reduced ? 1 : ramp(STEP_AT[2]!, STEP_AT[4]!, s);
    const claims = step(5);

    ctx.save();
    if (out > 0) {
      // The copies live in the sky only: the ground's edge (the horizon) hides any part not yet sky.
      const far = f.project(0, f.cam.y + 4000, 0);
      const horizon = far ? far.y - 10 : f.viewport.height;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, f.viewport.width, horizon);
      ctx.clip();
      const first = f.viewport.phone ? FIRST.phone : FIRST.desktop;
      const copies = f.viewport.phone ? COPIES.phone : COPIES.desktop;
      copies.forEach((to, i) => drawCopy(ctx, f, first, to, LAG[i] ?? 0, out, drive));
      ctx.restore();
    }
    drawFirst(ctx, f, lift, claims);
    ctx.restore();
  },
};
