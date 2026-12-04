/*
 * The cosmos layer (unit E). The camera rises straight up off the study (camera.ts), and the valley
 * becomes one figure in the night, the run the reader followed:
 *
 * - The ground falls away: the land darkens (camera.ts landAt) and the world's ground goes to alpha 0 as
 *   the sky goes to the page colour (Stage sets both from MOMENTS.cosmos.sky, the same value as
 *   skyState.fade); the cosmos star field comes in by that same value (Cosmos.tsx CosmosNight).
 * - The roads stay lit and thin into lines (the base layer keeps drawing them; here they are held lit
 *   while the tents fade), and the camps shrink to points, in the colours the rewind left them: Carol
 *   and Dave amber (the claim reached them on branch-1), Bob grey (the record says nothing), Alice with
 *   Rover's violet ring.
 * - The fork comes back into its shape: the trunk, branch-0 faded and dashed, branch-1 bright, one stone.
 * - Other runs rise in around it as their own small figures until the night is full. They are a picture
 *   of many runs, not data: no count, no labels, every one different, all in plain ink, so the reader's
 *   figure, the only one with colour, stays the brightest.
 * - From MOMENTS.cosmos.frame the figure opens into the cosmos frame (Cosmos.tsx CosmosFrame), which
 *   starts from the box published here as `boxes.cosmosFork`; the figure fades under it.
 */
import { fork } from "@/lib/facts";

import { ink, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS, STORY_END } from "../story";
import { CAMP_ORDER, type CampId, CAMPS, FORK_POINT, nearest, PARK_ALICE, ROADS, type Vec2 } from "../world";

const BEAT = beatById("cosmos");
const M = MOMENTS.cosmos;

/** The box key the cosmos frame opens from. */
export const FORK_BOX = "cosmosFork";

/** The camps' points take over from the tents as the land darkens. */
const POINTS: readonly [number, number] = [M.darken[0] + 0.05, M.darken[1]];
/** The rover goes with the ground. */
const ROVER_OUT: readonly [number, number] = [M.rise[0] - 0.05, M.rise[0] + 0.25];

/** Where the rewind left each camp: branch-1's end (facts.ts fork). */
const reachedOnBranch1: readonly string[] = fork.branches[1].reached;
const reachedOnBranch0: readonly string[] = fork.branches[0].reached;
type PointInk = "amber" | "muted" | "fg";
function pointInk(id: CampId): PointInk {
  if (reachedOnBranch1.includes(id)) return "amber";
  // Reached on the other road only: the record says nothing about it on this one.
  if (reachedOnBranch0.includes(id)) return "muted";
  return "fg";
}

/* The reader's figure, for its screen box: the camps, the trunk's start, the stone and both branches' ends. */
const B0_END = ROADS.branch0.p[ROADS.branch0.p.length - 1]!;
const B1_END = ROADS.branch1.p[ROADS.branch1.p.length - 1]!;
const FIGURE: readonly Vec2[] = [
  ...CAMP_ORDER.map((id) => [CAMPS[id].x, CAMPS[id].y] as const),
  PARK_ALICE,
  FORK_POINT,
  B0_END,
  B1_END,
];
const CENTRE: Vec2 = (() => {
  const xs = FIGURE.map((p) => p[0]);
  const ys = FIGURE.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
})();

/** The trunk is drawn from Alice's camp (it starts beside her tent, where the rover parked). */
const TRUNK_FROM = nearest(ROADS.trunk, CAMPS.alice.x, CAMPS.alice.y);

/* ---- Other runs: a deterministic field of small figures, each its own shape. ---- */

type Other = {
  /** Ground position of its centre. */
  x: number;
  y: number;
  /** Its points, relative to the centre, in ground units. */
  pts: Vec2[];
  /** Segments between points (indices), and which are faded and dashed (a rolled-back road). */
  segs: [number, number, boolean][];
  /** Story time it starts to rise, and its own brightness (0.5..1 of the others' ink). */
  t0: number;
  glow: number;
};

function lehmer(seed: number) {
  let state = seed % 2147483647 || 1;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

/** How long one run takes to rise, in story time. */
const RISE = 0.16;
/** Cell size of the jittered grid the others sit on, in ground units. */
const CELL = 21;
const COLS = 8;
const ROWS = 9;
/** No other run closer than this to the reader's figure. */
const CLEAR = 19;

const OTHERS: readonly Other[] = (() => {
  const rnd = lehmer(424_242);
  const out: Other[] = [];
  const far = Math.hypot(COLS * CELL, ROWS * CELL);
  for (let j = -ROWS; j <= ROWS; j++) {
    for (let i = -COLS; i <= COLS; i++) {
      const x = CENTRE[0] + (i + (rnd() - 0.5) * 0.8) * CELL * 1.15;
      const y = CENTRE[1] + (j + (rnd() - 0.5) * 0.8) * CELL;
      const d = Math.hypot(x - CENTRE[0], y - CENTRE[1]);
      if (d < CLEAR) {
        rnd();
        continue;
      }
      // A run: a trunk of points, sometimes a fork with one road faded, sometimes a few side points.
      const size = lerp(3.2, 6.4, rnd());
      const rot = rnd() * Math.PI * 2;
      const n = 3 + Math.floor(rnd() * 3);
      const pts: Vec2[] = [];
      const segs: [number, number, boolean][] = [];
      let px = 0;
      let py = 0;
      let heading = rot;
      for (let k = 0; k < n; k++) {
        pts.push([px, py]);
        if (k > 0) segs.push([k - 1, k, false]);
        heading += (rnd() - 0.5) * 1.4;
        const step = size * lerp(0.35, 0.6, rnd());
        px += Math.cos(heading) * step;
        py += Math.sin(heading) * step;
      }
      if (rnd() < 0.55) {
        // A fork from the last point: one road on, one rolled back.
        const base = pts.length - 1;
        for (const [turn, faded] of [
          [0.55, rnd() < 0.5],
          [-0.55, false],
        ] as const) {
          const a = heading + turn + (rnd() - 0.5) * 0.3;
          const step = size * lerp(0.4, 0.7, rnd());
          pts.push([pts[base]![0] + Math.cos(a) * step, pts[base]![1] + Math.sin(a) * step]);
          segs.push([base, pts.length - 1, faded]);
        }
      } else if (rnd() < 0.6) {
        const from = Math.floor(rnd() * pts.length);
        const a = rnd() * Math.PI * 2;
        const step = size * 0.45;
        pts.push([pts[from]![0] + Math.cos(a) * step, pts[from]![1] + Math.sin(a) * step]);
        segs.push([from, pts.length - 1, false]);
      }
      // Centre the figure on its own middle.
      const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const centred = pts.map((p) => [p[0] - mx, p[1] - my] as const);
      // The nearest rise first, so the night fills outward; a little jitter so no ring shows.
      const u = clamp((d - CLEAR) / (far * 0.55));
      const t0 = M.others[0] + (M.others[1] - M.others[0] - RISE) * clamp(u * 0.75 + rnd() * 0.25);
      out.push({ x, y, pts: centred, segs, t0, glow: lerp(0.5, 1, rnd() * rnd()) });
    }
  }
  return out;
})();

/** How deep below the ground a run starts its rise, as a share of the camera's height. */
const DEPTH = 0.55;
/** The copy column hushes the others under it, eased over this many px. */
const QUIET_FEATHER = 56;

/** 0 outside the copy's box, 1 well inside it. */
function hushAt(f: Frame, x: number, y: number) {
  const q = f.viewport.quiet;
  if (q.w <= 0 || q.h <= 0) return 0;
  const inside = Math.min(x - q.x, q.x + q.w - x, y - q.y, q.y + q.h - y) / QUIET_FEATHER + 1;
  return smooth(0, 1, inside);
}

function drawOthers(ctx: CanvasRenderingContext2D, f: Frame, open: number) {
  const { width: W, height: H } = f.viewport;
  const pad = 60;
  ctx.lineCap = "round";
  for (const o of OTHERS) {
    const r = smooth(o.t0, o.t0 + RISE, f.s);
    if (r <= 0.001) continue;
    // Rising from below the ground toward the camera: it grows and spreads out to its place.
    const z = -DEPTH * f.cam.z * (1 - r);
    const c = f.project(o.x, o.y, z);
    if (!c || c.x < -pad || c.x > W + pad || c.y < -pad || c.y > H + pad) continue;
    const a = r * o.glow * (1 - 0.75 * hushAt(f, c.x, c.y)) * (1 - 0.35 * open);
    if (a <= 0.01) continue;
    const pts = o.pts.map((p) => f.project(o.x + p[0], o.y + p[1], z));
    for (const [i, j, faded] of o.segs) {
      const p = pts[i];
      const q = pts[j];
      if (!p || !q) continue;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.strokeStyle = ink("fg", (faded ? 0.1 : 0.22) * a);
      ctx.lineWidth = 0.9;
      ctx.setLineDash(faded ? [2, 3] : []);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = ink("fg", 0.5 * a);
    for (const p of pts) {
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** A point with a soft light around it. */
function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, name: PointInk | "violet", a: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4.5);
  g.addColorStop(0, ink(name, 0.32 * a));
  g.addColorStop(1, ink(name, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink(name, a);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

export const cosmosLayer: Layer = {
  id: "cosmos",
  span: [BEAT.from, STORY_END],
  update(f) {
    const open = smooth(M.frame[0], M.frame[1], f.s);
    // The camps take back the colours the rewind left them (branch-1's end state) as the figure returns.
    const back = smooth(BEAT.from + 0.05, BEAT.from + 0.45, f.s);
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      const name = pointInk(id);
      c.tone = name === "amber" ? "amber" : name === "muted" ? "grey" : "white";
      c.toneMix = name === "fg" ? 0 : back;
      c.rim = id === "alice" ? back : 0;
      c.lock.shown = 0;
      c.stones.shown = 0;
    }
    // The roads stay lit as the land goes, and fade only as the figure opens into the frame. The bridge's
    // plank goes with the land: from up here the lower road is one line across the ravine.
    const lit = 1 - 0.85 * open;
    f.roads.town = lit;
    f.roads.pod = lit;
    f.roads.bridge = Math.min(f.roads.bridge, f.land);
    f.roadsDrawn = { town: 1, pod: 1, bridge: 1 };
    // The rover stands where the study left it, beside Alice's tent, and goes with the ground.
    f.rover = {
      path: null,
      l: 0,
      x: PARK_ALICE[0],
      y: PARK_ALICE[1],
      ang: -Math.PI / 2,
      lift: 0,
      alpha: 1 - smooth(ROVER_OUT[0], ROVER_OUT[1], f.s),
      live: true,
      reverse: false,
      beam: 0.35 * (1 - smooth(ROVER_OUT[0], ROVER_OUT[1], f.s)),
    };
  },
  draw(ctx, f) {
    const open = smooth(M.frame[0], M.frame[1], f.s);
    const fig = 1 - 0.85 * open;
    // The fork comes back as the study's valleys sink (ways.ts), so the reader's run is the figure that stays.
    const road = fig * smooth(BEAT.from + 0.05, BEAT.from + 0.45, f.s);

    drawOthers(ctx, f, open);

    // The fork: the trunk from Alice's camp to the stone, branch-0 faded and dashed, branch-1 bright.
    strokePath(ctx, f, ROADS.trunk, TRUNK_FROM, ROADS.trunk.total, ink("fg", 0.6 * road), 1.25);
    strokePath(ctx, f, ROADS.branch0, 0, ROADS.branch0.total, ink("fg", 0.28 * road), 1.1, [3, 4]);
    strokePath(ctx, f, ROADS.branch1, 0, ROADS.branch1.total, ink("fg", 0.72 * road), 1.35);

    // The stone, a point where the two roads part.
    const st = f.project(FORK_POINT[0], FORK_POINT[1]);
    if (st) {
      const r = clamp(st.k * 0.16, 2.4, 4.5);
      ctx.beginPath();
      ctx.arc(st.x, st.y, r, 0, Math.PI * 2);
      ctx.fillStyle = ink("bg", road);
      ctx.fill();
      ctx.strokeStyle = ink("fg", 0.85 * road);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // The camps as points, taking over from the tents as the land darkens.
    const pt = smooth(POINTS[0], POINTS[1], f.s) * fig;
    if (pt > 0.005) {
      for (const id of CAMP_ORDER) {
        const p = f.project(CAMPS[id].x, CAMPS[id].y);
        if (!p) continue;
        const r = clamp(p.k * 0.13, 1.8, 3.2);
        dot(ctx, p.x, p.y, r, pointInk(id), pt);
        if (id === "alice") {
          // Rover wrote as Alice: her thin violet ring.
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 2.2, 0, Math.PI * 2);
          ctx.strokeStyle = ink("violet", 0.9 * pt);
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    // The figure's box on screen, for the cosmos frame to open from.
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const [x, y] of FIGURE) {
      const p = f.project(x, y);
      if (!p) continue;
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    if (x1 > x0 && y1 > y0) f.boxes[FORK_BOX] = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  },
};
