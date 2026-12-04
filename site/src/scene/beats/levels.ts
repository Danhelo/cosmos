/*
 * Unit "rumour": the levels beat, three places the auditor rides, each one gesture of the rover, each
 * timed to its own line in the list (LEVEL_SPANS, which LevelsList reads for aria-current too).
 * - L0, in a seat: the rover drives off the approach road into Alice's camp and stops on her tent.
 *   Her name dims: the seat is taken, the rover speaks for her.
 * - L1, beside the run: it backs out of her camp and parks just off the road, nose up the valley, its
 *   light across the team, held to the run by a dashed hairline. Her name comes back.
 * - L2, above the runs: the map dims and this run's valley shrinks into one small sheet of its own
 *   contours, the other runs open around it as copies of the same sheet (four tents each, no links),
 *   and the rover rises over the middle of them. The sheets keep to the right of the copy column.
 * At the end of the beat the sheets fade after the copy and the rover comes down beside the run
 * (world.ts SEAT_L1), where the record beat picks it up. No labels.
 */
import { ink } from "../draw";
import { ground } from "../fallbackGround";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById } from "../story";
import { at, CAMP_ORDER, CAMPS, ROADS, SEAT_L1, type Vec2 } from "../world";
import { nameBox } from "./rumour";

const beat = beatById("levels");

/**
 * Story time of each level's line and gesture. L2 gets the longest span and is complete by the beat's
 * rest (4.3), so an anchor and reduced motion land on the whole picture.
 */
export const LEVEL_SPANS = {
  L0: [beat.from, 3.72],
  L1: [3.72, 4.02],
  L2: [4.02, beat.to],
} as const;

export function levelAt(s: number): keyof typeof LEVEL_SPANS | null {
  for (const id of ["L0", "L1", "L2"] as const) {
    const [a, b] = LEVEL_SPANS[id];
    if (s >= a && s < b) return id;
  }
  return null;
}

type Bezier = readonly [Vec2, Vec2, Vec2, Vec2];
/** Point and heading on a cubic Bezier at t. */
function bez(b: Bezier, t: number) {
  const m = 1 - t;
  const [p0, p1, p2, p3] = b;
  const x = m * m * m * p0[0] + 3 * m * m * t * p1[0] + 3 * m * t * t * p2[0] + t * t * t * p3[0];
  const y = m * m * m * p0[1] + 3 * m * m * t * p1[1] + 3 * m * t * t * p2[1] + t * t * t * p3[1];
  const dx = 3 * m * m * (p1[0] - p0[0]) + 6 * m * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]);
  const dy = 3 * m * m * (p1[1] - p0[1]) + 6 * m * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]);
  return { x, y, ang: Math.atan2(dy, dx) };
}

const START = at(ROADS.approach, ROADS.approach.total);
const ALICE: Vec2 = [CAMPS.alice.x, CAMPS.alice.y];
/** Where the team is, seen from Alice's camp: the middle of Bob, Carol and Dave. */
const TEAM: Vec2 = [(CAMPS.bob.x + CAMPS.carol.x + CAMPS.dave.x) / 3, (CAMPS.bob.y + CAMPS.carol.y + CAMPS.dave.y) / 3];
const faceA = (() => {
  const d = Math.hypot(TEAM[0] - ALICE[0], TEAM[1] - ALICE[1]);
  return [(TEAM[0] - ALICE[0]) / d, (TEAM[1] - ALICE[1]) / d] as const;
})();
/** The lay-by L1 parks in: just off the road to the east, level with the road's first stretch. */
const LAYBY: Vec2 = [1.45, 1.35];
/** Where it stops backing out of Alice's camp before it pulls forward to the lay-by. */
const BACKED: Vec2 = [-0.55, -1.0];

/** L0: up off the road's end, a swing left, and nose first into Alice's camp, facing the team. */
const INTO_SEAT: Bezier = [
  [START.x, START.y],
  [START.x, START.y + 0.45],
  [ALICE[0] - faceA[0] * 0.7, ALICE[1] - faceA[1] * 0.7],
  ALICE,
];
/** L1, first: backing straight out of the camp. */
const BACK_OUT: Bezier = [ALICE, [ALICE[0] - faceA[0] * 0.6, ALICE[1] - faceA[1] * 0.6], [BACKED[0] - 0.3, BACKED[1] + 0.4], BACKED];
/** L1, then: forward across the road's end into the lay-by, facing up the valley. */
const TO_LAYBY: Bezier = [BACKED, [BACKED[0] + 0.9, BACKED[1] - 0.35], [LAYBY[0], LAYBY[1] - 1.5], LAYBY];

/* Each gesture's story time. */
const [L0a] = LEVEL_SPANS.L0;
const [L1a] = LEVEL_SPANS.L1;
const [L2a] = LEVEL_SPANS.L2;
const DRIVE_IN = [L0a + 0.03, L0a + 0.24] as const;
const SEAT_TAKEN = [L0a + 0.16, L0a + 0.26] as const;
const BACKING = [L1a + 0.02, L1a + 0.1] as const;
const PULL_IN = [L1a + 0.1, L1a + 0.24] as const;
/** L2: the map dims, this run's sheet shrinks into place, the others open, the rover rises. */
const VEIL = [L2a, L2a + 0.14] as const;
const SHRINK = [L2a + 0.02, L2a + 0.2] as const;
const OPEN = L2a + 0.1;
const RISE = [L2a + 0.02, L2a + 0.22] as const;
/** After the copy has mostly gone: the sheets fade and the rover comes down beside the run. */
const OUT = [beat.to - 0.11, beat.to - 0.01] as const;
const LIFT = 5;

/* ---- The sheets: this valley's contours, traced once from the shader's own ground. ---- */

/** The patch of ground a sheet shows, in ground units: the four camps with a margin. */
const SHEET = { x0: -7.5, x1: 7.5, y0: -2, y1: 18 } as const;
const SHEET_W = SHEET.x1 - SHEET.x0;
const SHEET_H = SHEET.y1 - SHEET.y0;

/** Contour segments (x0, y0, x1, y1 in ground units) where ground * 26 crosses a whole number. */
let traced: { minor: Path2D; major: Path2D } | null = null;
function contours() {
  if (traced) return traced;
  const STEP = 0.12;
  const nx = Math.round(SHEET_W / STEP) + 1;
  const ny = Math.round(SHEET_H / STEP) + 1;
  const v = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[j * nx + i] = ground(SHEET.x0 + i * STEP, SHEET.y0 + j * STEP) * 26;
  const minor = new Path2D();
  const major = new Path2D();
  const X = (i: number) => SHEET.x0 + i * STEP;
  const Y = (j: number) => SHEET.y0 + j * STEP;
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = v[j * nx + i]!;
      const b = v[j * nx + i + 1]!;
      const c = v[(j + 1) * nx + i + 1]!;
      const d = v[(j + 1) * nx + i]!;
      const lo = Math.ceil(Math.min(a, b, c, d));
      const hi = Math.floor(Math.max(a, b, c, d));
      for (let n = lo; n <= hi; n++) {
        // The crossings on the cell's four edges, then joined in pairs (a saddle takes the first pairing).
        const pts: number[] = [];
        const edge = (p: number, q: number, x0: number, y0: number, x1: number, y1: number) => {
          if ((p > n) === (q > n)) return;
          const t = (n - p) / (q - p);
          pts.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
        };
        edge(a, b, X(i), Y(j), X(i + 1), Y(j));
        edge(b, c, X(i + 1), Y(j), X(i + 1), Y(j + 1));
        edge(d, c, X(i), Y(j + 1), X(i + 1), Y(j + 1));
        edge(a, d, X(i), Y(j), X(i), Y(j + 1));
        const path = Math.abs(n % 5) === 0 ? major : minor;
        for (let k = 0; k + 3 < pts.length; k += 4) {
          path.moveTo(pts[k]!, pts[k + 1]!);
          path.lineTo(pts[k + 2]!, pts[k + 3]!);
        }
      }
    }
  }
  traced = { minor, major };
  return traced;
}

type Rect = { x: number; y: number; w: number; h: number };

/** Draws a sheet's contours and its four tents into `r` (screen px), at `alpha`. */
function drawSheet(ctx: CanvasRenderingContext2D, r: Rect, alpha: number) {
  const { minor, major } = contours();
  const sx = r.w / SHEET_W;
  const sy = r.h / SHEET_H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.translate(r.x - SHEET.x0 * sx, r.y + SHEET.y1 * sy);
  ctx.scale(sx, -sy);
  ctx.lineWidth = 1 / sx;
  ctx.lineCap = "round";
  ctx.strokeStyle = ink("accent", 0.17 * alpha);
  ctx.stroke(minor);
  ctx.strokeStyle = ink("accent", 0.32 * alpha);
  ctx.stroke(major);
  ctx.restore();
  // Four tents, the base layer's mark reduced to an A-frame and its ridge pole.
  const t = clamp(r.w * 0.026, 2.6, 6);
  ctx.beginPath();
  for (const id of CAMP_ORDER) {
    const x = r.x + (CAMPS[id].x - SHEET.x0) * sx;
    const y = r.y + (SHEET.y1 - CAMPS[id].y) * sy;
    ctx.moveTo(x - t, y + t * 0.55);
    ctx.lineTo(x - t * 0.2, y - t);
    ctx.lineTo(x + t * 0.55, y + t * 0.55);
    ctx.moveTo(x - t * 0.2, y - t);
    ctx.lineTo(x + t * 0.6, y - t * 1.25);
    ctx.lineTo(x + t * 1.3, y + t * 0.3);
  }
  ctx.strokeStyle = ink("fg", 0.85 * alpha);
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.stroke();
}

/* A sheet at its slot size, rendered once per size so the other runs cost one image each. */
let cache: { key: string; canvas: HTMLCanvasElement } | null = null;
function sheetImage(w: number, h: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const key = `${Math.round(w)}x${Math.round(h)}@${dpr}`;
  if (cache?.key === key) return cache.canvas;
  const canvas = cache?.canvas ?? document.createElement("canvas");
  canvas.width = Math.ceil(w * dpr);
  canvas.height = Math.ceil(h * dpr);
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  drawSheet(c, { x: 0, y: 0, w, h }, 1);
  cache = { key, canvas };
  return canvas;
}

/** The grid of runs: four by three, right of the copy column on a desktop, under it on a phone. */
function layout(f: Frame) {
  const { width: W, height: H, phone, quiet: q } = f.viewport;
  const cols = 4;
  const rows = 3;
  const gap = phone ? 10 : 18;
  const region = phone
    ? { x0: 20, x1: W - 20, y0: q.h > 0 ? q.y + q.h + 28 : H * 0.45, y1: H - 28 }
    : { x0: q.w > 0 ? q.x + q.w + 64 : W * 0.45, x1: W - 56, y0: 80, y1: H - 80 };
  const aspect = SHEET_W / SHEET_H;
  const w = Math.max(
    40,
    Math.min((region.x1 - region.x0 - gap * (cols - 1)) / cols, ((region.y1 - region.y0 - gap * (rows - 1)) / rows) * aspect),
  );
  const h = w / aspect;
  const gw = cols * w + (cols - 1) * gap;
  const gh = rows * h + (rows - 1) * gap;
  const ox = (region.x0 + region.x1 - gw) / 2;
  const oy = (region.y0 + region.y1 - gh) / 2;
  const slots: Rect[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) slots.push({ x: ox + i * (w + gap), y: oy + j * (h + gap), w, h });
  return { slots, centre: { x: ox + gw / 2, y: oy + gh / 2 } };
}

/** This run's valley on screen now: the sheet's patch of ground through the camera. */
function valleyRect(f: Frame): Rect | null {
  const a = f.project(SHEET.x0, SHEET.y1);
  const b = f.project(SHEET.x1, SHEET.y0);
  if (!a || !b) return null;
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}

/** The ground point at height z that the camera shows at screen (x, y); the camera looks straight down here. */
function groundAt(f: Frame, x: number, y: number, z: number): Vec2 | null {
  const o = f.project(0, 0, z);
  const ex = f.project(1, 0, z);
  const ey = f.project(0, 1, z);
  if (!o || !ex || !ey) return null;
  const ax = ex.x - o.x;
  const ay = ex.y - o.y;
  const bx = ey.x - o.x;
  const by = ey.y - o.y;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-6) return null;
  const dx = x - o.x;
  const dy = y - o.y;
  return [(dx * by - dy * bx) / det, (ax * dy - ay * dx) / det];
}

const lerpRect = (a: Rect, b: Rect, t: number): Rect => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
  w: lerp(a.w, b.w, t),
  h: lerp(a.h, b.h, t),
});

export const levelsLayer: Layer = {
  id: "levels",
  span: [beat.from, beat.to],
  update(f) {
    const s = f.s;
    let pose = { x: START.x, y: START.y, ang: START.ang };
    let reverse = false;
    const t0 = smooth(DRIVE_IN[0], DRIVE_IN[1], s);
    if (t0 > 0) pose = bez(INTO_SEAT, t0);
    const tb = smooth(BACKING[0], BACKING[1], s);
    if (tb > 0) {
      const q = bez(BACK_OUT, tb);
      // Backing out: it still faces the way it came in.
      pose = { x: q.x, y: q.y, ang: q.ang + Math.PI };
      reverse = tb < 1;
    }
    const tl = smooth(PULL_IN[0], PULL_IN[1], s);
    if (tl > 0) pose = bez(TO_LAYBY, tl);

    let lift = 0;
    let alpha = 1;
    // Above the runs: the rover rises over the middle of the sheets, then comes down beside the run.
    const rise = smooth(RISE[0], RISE[1], s);
    const down = smooth(OUT[0], OUT[1], s);
    if (rise > 0 && down < 0.5) {
      const c = layout(f).centre;
      const hover = groundAt(f, c.x, c.y, LIFT * rise);
      if (hover) pose = { x: lerp(pose.x, hover[0], rise), y: lerp(pose.y, hover[1], rise), ang: lerp(pose.ang, Math.PI / 2, rise) };
      lift = LIFT * rise;
      // It fades as it leaves the sheets and comes back in beside the run, so it never sweeps the map.
      alpha = 1 - 2 * down;
    } else if (down >= 0.5) {
      pose = { x: SEAT_L1[0], y: SEAT_L1[1], ang: Math.PI / 2 };
      alpha = 2 * down - 1;
    }
    f.rover = { path: null, l: 0, x: pose.x, y: pose.y, ang: pose.ang, lift, alpha, live: true, reverse };
    // In a seat the auditor is one of the team: Alice's camp carries no claim of its own here.
    f.reached.alice = 0;
    f.warmth.alice = 0;
  },
  draw(ctx, f) {
    if (f.land < 0.01) return;
    const s = f.s;

    // L0: Alice's name dims while the rover holds her seat.
    const taken = smooth(SEAT_TAKEN[0], SEAT_TAKEN[1], s) * (1 - smooth(BACKING[0], BACKING[0] + 0.06, s));
    if (taken > 0.01) {
      const box = nameBox(ctx, f, "alice");
      if (box) {
        ctx.save();
        ctx.textBaseline = "middle";
        ctx.textAlign = box.side < 0 ? "right" : "left";
        ctx.fillStyle = ink("bg", 0.68 * taken * f.land);
        ctx.fillText(box.text, box.tx, box.ty);
        ctx.restore();
      }
    }

    // L1: a dashed hairline from the parked rover back to the road's end: beside the run, held to it.
    const tether = smooth(PULL_IN[1] - 0.04, PULL_IN[1] + 0.04, s) * (1 - smooth(VEIL[0], VEIL[0] + 0.08, s));
    if (tether > 0.01) {
      const a = f.project(LAYBY[0] - 0.22, LAYBY[1] - 0.05);
      const b = f.project(START.x + 0.12, START.y + 0.3);
      if (a && b) {
        ctx.save();
        ctx.setLineDash([3, 5]);
        ctx.lineCap = "round";
        ctx.strokeStyle = ink("accent", 0.55 * tether * f.land);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // L2: the map dims, this run shrinks into its sheet among the others.
    const out = 1 - smooth(OUT[0], OUT[1], s);
    const veil = smooth(VEIL[0], VEIL[1], s) * out;
    if (veil < 0.01) return;
    const { width: W, height: H } = f.viewport;
    ctx.save();
    ctx.fillStyle = ink("bg", 0.97 * veil);
    ctx.fillRect(0, 0, W, H);
    const { slots } = layout(f);
    const from = valleyRect(f);
    // This run's slot: the one nearest where its valley is on screen, so it travels least.
    const cx = from ? from.x + from.w / 2 : W * 0.7;
    const cy = from ? from.y + from.h / 2 : H / 2;
    const dist = (r: Rect) => Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy);
    const order = slots.map((r, i) => ({ r, i, d: dist(r) })).sort((a, b) => a.d - b.d);
    const own = order[0]!.r;
    const shrink = smooth(SHRINK[0], SHRINK[1], s);
    const img = sheetImage(own.w, own.h);
    order.forEach(({ r }, rank) => {
      if (rank === 0) return;
      const a = smooth(OPEN + rank * 0.01, OPEN + 0.07 + rank * 0.01, s) * out;
      if (a < 0.01) return;
      // The other runs a step quieter than this one, which the reader watched arrive.
      ctx.globalAlpha = 0.62 * a;
      // Each opens from its centre a little, as if set down on the table.
      const k = lerp(0.94, 1, a);
      const rr = { x: r.x + (r.w * (1 - k)) / 2, y: r.y + (r.h * (1 - k)) / 2, w: r.w * k, h: r.h * k };
      if (img) ctx.drawImage(img, rr.x, rr.y, rr.w, rr.h);
      else drawSheet(ctx, rr, 1);
    });
    ctx.globalAlpha = out * smooth(VEIL[0], VEIL[0] + 0.05, s);
    if (shrink >= 1 && img) ctx.drawImage(img, own.x, own.y, own.w, own.h);
    else drawSheet(ctx, from ? lerpRect(from, own, shrink) : own, 1);
    ctx.restore();
  },
};
