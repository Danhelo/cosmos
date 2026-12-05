/*
 * The study layer: "Or hand it the whole question." Five movements, each its own picture (MOMENTS.study):
 *
 * (a) The question lifts (rise, sheet). The camera rises straight up off the fork (camera.ts). The home
 *     valley's tents and roads give way to a small sheet of its own contours (7f1141a levels.ts contours(),
 *     traced from the shader's ground), with its camps as small A-frames, while f.plain quiets the shaded
 *     ground to a dark plain under it.
 * (b) Design (valleys, route). Twelve more valleys open across the plain at world.ts VALLEY_OFFSETS, each a
 *     copy of the team's roads and four camps on its own sheet: thirteen, one per experiment in the copy.
 *     The nearest open first. Then a dashed route is drawn through them (bec8c6f ways.ts ROUTE, DASH):
 *     the plan before the drive.
 * (c) Run (drive, the rest 7.9). The car drives the route with its beams on. Each dash goes solid behind it,
 *     and each valley lights its camps in schedule order as the car arrives (bec8c6f CAMP_STEP).
 * (d) Analyse (analyse). The sheets and the route go, each valley's roads fade to faint ink and its camps
 *     are left as points of uneven light (7f1141a sky.ts shine). The car's light lifts off the ground and
 *     goes out (7f1141a sky.ts update).
 * (e) The many become the sky (lift, with darken and sky in Stage). Each valley's points are picked up where
 *     they lie and carried into the sky as a small constellation (7f1141a sky.ts: anchored to the ground under
 *     the camera, then eased to its place). The home valley lands exactly on constellation.ts skyRect, drawn
 *     as drawFigure draws it in the HANDOFF state, and from MOMENTS.study.lift[1] the example draws it. The
 *     other twelve stay dimmer behind the example, and further off fainter runs rise (bec8c6f cosmos.ts
 *     OTHERS) until the night is full; all of them sink into the stars over MOMENTS.night.fold.
 *
 * The route visits the valleys home first, then in the shortest open path from there (nearest neighbour
 * improved by 2-opt), so it never doubles back across the field.
 *
 * No labels and no numbers anywhere: the count is the picture. Under reduced motion the study's still is
 * its rest (c); the example's still stands in for (e).
 */
import { type Camera, project } from "../camera";
import {
  type FigureOpts,
  FLAT,
  HANDOFF,
  HOME,
  LINE_ALPHA,
  STAR_PX,
  drawFigure,
  skyRect,
  toScreen,
} from "../constellation";
import { ink } from "../draw";
import { ground } from "../fallbackGround";
import type { Box, Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { MOMENTS, STORY_END, STUDY_FROM } from "../story";
import { at, CAMP_ORDER, type Path, RAVINE, RAVINE_WIDTH, spline, TRACKS, VALLEYS, type Vec2 } from "../world";

const M = MOMENTS.study;
const NIGHT = MOMENTS.night.fold;
const EX = MOMENTS.example;

/** The lift lands a little before its span ends, so the last frames before the hand-off are the hand-off. */
const LANDED = M.lift[1] - 0.03;

/* ---------- ground and sky ---------- */

/** FLAT's inverse: unit sky space back to the home valley's ground. FLAT is affine, so three points fix it. */
const UNFLAT = (() => {
  const o = FLAT(0, 0);
  const ex = FLAT(1, 0);
  const ey = FLAT(0, 1);
  const a = ex[0] - o[0];
  const b = ey[0] - o[0];
  const c = ex[1] - o[1];
  const d = ey[1] - o[1];
  const det = a * d - b * c;
  return (p: Vec2): Vec2 => {
    const u = p[0] - o[0];
    const v = p[1] - o[1];
    return [(d * u - b * v) / det, (-c * u + a * v) / det];
  };
})();

type Pt = { x: number; y: number };
type ScreenMap = (p: Vec2) => Pt | null;

/** Every valley's figure in sky space (the home valley's, copied): its road pieces and its four camps. */
const PIECES: readonly (readonly Vec2[])[] = [...HOME.town, HOME.pod];
const BRIDGE: readonly Vec2[] = HOME.bridge;
const CAMPS_SKY: readonly Vec2[] = CAMP_ORDER.map((id) => HOME.camps[id]);

/** Deterministic, so the night is the same on every visit. */
function seeded(seed: number) {
  let state = seed % 2147483647 || 1;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

/* ---------- the route ---------- */

/** A valley's middle, in the home valley's ground (the sheet's centre, and each valley's turn is about it). */
const MID: Vec2 = [0.3, 7.1];
/**
 * Where the route meets valley `i`: home, where the record beat left the car; every other valley at its middle,
 * where the car sets the experiment going and moves on. It never parks at a camp: Rover does not sit in these runs.
 */
const stopOf = (i: number): Vec2 =>
  i === 0 ? STUDY_FROM : [MID[0] + VALLEYS[i]![0], MID[1] + VALLEYS[i]![1]];

/** Home first, then the shortest open path through the rest: nearest neighbour, then 2-opt until no swap helps. */
const ORDER: readonly number[] = (() => {
  const n = VALLEYS.length;
  const d = (i: number, j: number) => Math.hypot(VALLEYS[i]![0] - VALLEYS[j]![0], VALLEYS[i]![1] - VALLEYS[j]![1]);
  const order = [0];
  const left = new Set(Array.from({ length: n - 1 }, (_, i) => i + 1));
  while (left.size) {
    const last = order[order.length - 1]!;
    let best = -1;
    for (const j of left) if (best < 0 || d(last, j) < d(last, best)) best = j;
    order.push(best);
    left.delete(best);
  }
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 1; i < n - 1; i++) {
      for (let k = i + 1; k < n; k++) {
        const a = order[i - 1]!;
        const b = order[i]!;
        const c = order[k]!;
        const e = order[k + 1];
        const before = d(a, b) + (e === undefined ? 0 : d(c, e));
        const after = d(a, c) + (e === undefined ? 0 : d(b, e));
        if (after < before - 1e-6) {
          order.splice(i, k - i + 1, ...order.slice(i, k + 1).reverse());
          improved = true;
        }
      }
    }
  }
  return order;
})();

const ROUTE: Path = spline(ORDER.map(stopOf), 0.1);
/** Length along ROUTE where the car reaches each valley (by valley index). */
const ARRIVE: readonly number[] = (() => {
  const out = new Array<number>(VALLEYS.length).fill(0);
  let l = 0;
  ORDER.forEach((v, k) => {
    if (k === 0) return;
    const [x, y] = stopOf(v);
    // The first sample past the last stop that comes within a step of this one.
    let best = Infinity;
    for (let i = 0; i < ROUTE.p.length; i++) {
      if (ROUTE.len[i]! < l) continue;
      const q = ROUTE.p[i]!;
      const dd = Math.hypot(q[0] - x, q[1] - y);
      if (dd < best) {
        best = dd;
        out[v] = ROUTE.len[i]!;
      }
    }
    l = out[v]!;
  });
  return out;
})();
/** Route length between one camp lighting and the next in a valley (the schedule's order). */
const CAMP_STEP = 1.6;
/** The route as dashes ahead of the car (CSS px). */
const DASH = [3, 6];

/** Where the record beat leaves the car: STUDY_FROM, facing down its tracks (tracks.ts RECORD_END). */
const PARKED = at(TRACKS, 0).ang;
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** 0..1 how far along the drive at s, eased; the route length the car has reached. */
function roverL(s: number) {
  const u = ramp(M.drive[0], M.drive[1], s);
  return ROUTE.total * u * u * (3 - 2 * u);
}

/* ---------- the valleys ---------- */

type Valley = {
  i: number;
  /** Its ground offset from the home valley. */
  o: Vec2;
  /** 0..1 story time it opens over (the nearest first). */
  open: readonly [number, number];
  /** Per camp brightness once analysed: uneven, so a valley reads as stars rather than a pattern. */
  shine: readonly number[];
  /** Per camp: whether it lights as the car passes (each experiment comes out its own way). */
  found: readonly boolean[];
  /** Its own turn, mirror and size on the plain, about its middle, so thirteen read as thirteen experiments. */
  tf: { rot: number; flip: number; scale: number };
  /** Its place in the sky: centre (CSS px from the home figure's centre, as a share of the room), size, turn. */
  sky: { ring: number; slot: number; size: number; rot: number; glow: number };
  /** Twinkle phase. */
  ph: number;
  /** How bright its sheet and camps are on the plain: uneven, so the field reads as a landscape. */
  tone: number;
};

const VALLEY_LIST: readonly Valley[] = (() => {
  const rnd = seeded(90_217);
  const byDist = VALLEYS.map((o, i) => ({ i, d: Math.hypot(o[0], o[1]) })).sort((a, b) => a.d - b.d);
  const rank = new Map(byDist.map((v, k) => [v.i, k]));
  return VALLEYS.map((o, i) => {
    const k = rank.get(i)!;
    const t0 = M.valleys[0] + ((M.valleys[1] - M.valleys[0] - 0.1) * Math.max(0, k - 1)) / (VALLEYS.length - 2);
    return {
      i,
      o,
      open: i === 0 ? ([M.sheet[0], M.sheet[1]] as const) : ([t0, t0 + 0.1] as const),
      shine: CAMP_ORDER.map(() => (i === 0 ? 1 : 0.45 + 0.55 * rnd())),
      found: CAMP_ORDER.map((_, k) => i === 0 || k === 1 || rnd() < 0.62),
      tf: i === 0 ? { rot: 0, flip: 1, scale: 1 } : { rot: (rnd() - 0.5) * 2 * Math.PI, flip: rnd() < 0.5 ? -1 : 1, scale: 0.62 + 0.6 * rnd() },
      // The inner ring holds the six nearest valleys, the outer the six furthest (k 1..6 and 7..12).
      sky: { ring: k <= 6 ? 0 : 1, slot: 0, size: 0.82 + 0.3 * rnd(), rot: (rnd() - 0.5) * 0.7, glow: 0.7 + 0.3 * rnd() },
      ph: rnd() * 6.28,
      tone: i === 0 ? 1 : 0.5 + 0.5 * rnd(),
    };
  });
})();

/** A valley's ground point for a sky-space point of the figure. */
const groundOf = (v: Valley, p: Vec2): Vec2 => tfPoint(v, UNFLAT(p));

/** A point of the home valley's ground, set in valley `v`: its turn, mirror and size about MID, then its offset. */
function tfPoint(v: Valley, g: Vec2): Vec2 {
  const { rot, flip, scale } = v.tf;
  const dx = (g[0] - MID[0]) * flip * scale;
  const dy = (g[1] - MID[1]) * scale;
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  return [MID[0] + dx * c - dy * sn + v.o[0], MID[1] + dx * sn + dy * c + v.o[1]];
}

/* ---------- the contour sheet ---------- */

/** The patch of ground a sheet shows: the four camps with a margin, feathered to an ellipse. */
const SHEET = { x0: -8.4, x1: 9.0, y0: -2.6, y1: 16.8 } as const;
const SHEET_W = SHEET.x1 - SHEET.x0;
const SHEET_H = SHEET.y1 - SHEET.y0;

/** Contour segments in ground units where ground * 26 crosses a whole number; every fifth is an index line. */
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
        const pts: number[] = [];
        const edge = (p: number, q: number, x0: number, y0: number, x1: number, y1: number) => {
          if (p > n === q > n) return;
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

/**
 * The sheet as an image at a scale near the one it is shown at (device px per ground unit, in octaves), so
 * its lines are about one device pixel at every height of the rise. One image per octave, kept.
 */
const sheets = new Map<number, HTMLCanvasElement | null>();
function sheetImage(devicePerUnit: number) {
  const octave = clamp(Math.round(Math.log2(Math.max(1, devicePerUnit))), 2, 6);
  if (sheets.has(octave)) return sheets.get(octave)!;
  const k = 2 ** octave;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(SHEET_W * k);
  canvas.height = Math.ceil(SHEET_H * k);
  const c = canvas.getContext("2d");
  if (!c) {
    sheets.set(octave, null);
    return null;
  }
  const { minor, major } = contours();
  c.save();
  // Ground to image: x right, y up the image (as the map looks straight down).
  c.setTransform(k, 0, 0, -k, -SHEET.x0 * k, SHEET.y1 * k);
  c.lineCap = "round";
  c.lineWidth = 1 / k;
  c.strokeStyle = ink("accent", 0.2);
  c.stroke(minor);
  c.lineWidth = 1.15 / k;
  c.strokeStyle = ink("accent", 0.36);
  c.stroke(major);
  // The ravine's packed lines sink into shadow, as the shader sinks them (worldShader.ts trough), so the
  // trough reads as a dark cut and never as a bright smear.
  c.globalCompositeOperation = "destination-out";
  c.lineJoin = "round";
  c.strokeStyle = "rgba(0,0,0,0.3)";
  for (const w of [2.6, 1.9, 1.3, 0.8]) {
    c.lineWidth = w * RAVINE_WIDTH;
    c.beginPath();
    RAVINE.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.stroke();
  }
  c.restore();
  // Feathered to an ellipse round the camps, so a sheet is never a box and neighbours never meet at an edge.
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const r = Math.min(cx, cy);
  c.save();
  c.globalCompositeOperation = "destination-in";
  c.translate(cx, cy);
  c.scale(cx / r, cy / r);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(0.55, "rgba(0,0,0,0.9)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = g;
  c.fillRect(-r * 2, -r * 2, r * 4, r * 4);
  c.restore();
  sheets.set(octave, canvas);
  return canvas;
}

/* ---------- the sky ---------- */

/**
 * The room the sky's constellations keep to: right of the copy on desktop, under it on phone. The home figure
 * sits at skyRect; the inner ring of six round it, the outer ring of six further out.
 */
function skyPlaces(f: Frame) {
  const { width: W, height: H, phone, quiet: q } = f.viewport;
  const home = skyRect(f.viewport);
  const cx = home.x + home.w / 2;
  const cy = home.y + home.h / 2;
  const left = phone ? 12 : q.w > 1 ? q.x + q.w + 28 : 24;
  const top = phone ? Math.max(q.y + q.h + 12, H * 0.3) : 64;
  const right = W - (phone ? 12 : 24);
  const bottom = H - 16;
  // The ellipse radii: to the room's nearer edges, so both rings stay in the room.
  const rx = Math.min(cx - left, right - cx);
  const ry = Math.min(cy - top, bottom - cy);
  const rings = [
    { rx: rx * 0.62, ry: ry * 0.62 },
    { rx: rx * 0.93, ry: ry * 0.9 },
  ];
  return { home, cx, cy, rings };
}

/**
 * Each valley's slot on its ring: its direction from home as it lay on the plain, evened out so no two
 * share a place.
 */
const SLOT_ANGLE: readonly number[] = (() => {
  const out = new Array<number>(VALLEYS.length).fill(0);
  for (const ring of [0, 1]) {
    const members = VALLEY_LIST.filter((v) => v.i !== 0 && v.sky.ring === ring).map((v) => ({
      v,
      // Ground y is up the screen, so the screen angle has y flipped.
      a: Math.atan2(-v.o[1], v.o[0]),
    }));
    members.sort((a, b) => a.a - b.a);
    const step = (Math.PI * 2) / members.length;
    // The rotation of an even ring that moves the valleys least from their own directions.
    let sx = 0;
    let sy = 0;
    members.forEach((m, k) => {
      const d = m.a - k * step;
      sx += Math.cos(d);
      sy += Math.sin(d);
    });
    const base = Math.atan2(sy, sx);
    members.forEach((m, k) => (out[m.v.i] = base + k * step));
  }
  return out;
})();

/** A valley's figure in the sky as a screen map: a box of `h` at `c`, turned by `rot`. */
function skyMap(c: Pt, h: number, rot: number): ScreenMap {
  const box: Box = { x: c.x - h / 2, y: c.y - h / 2, w: h, h };
  const co = Math.cos(rot);
  const si = Math.sin(rot);
  return (p) => {
    const [x, y] = toScreen(box, p);
    const dx = x - c.x;
    const dy = y - c.y;
    return { x: c.x + dx * co - dy * si, y: c.y + dx * si + dy * co };
  };
}

/** The screen map of valley `v` on the ground under camera `cam`. */
function groundMap(cam: Camera, f: Frame, v: Valley): ScreenMap {
  const { width: W, height: H } = f.viewport;
  return (p) => {
    const [x, y] = groundOf(v, p);
    return project(cam, W, H, x, y);
  };
}

/** Two screen maps blended point by point. */
function blend(a: ScreenMap, b: ScreenMap, t: number): ScreenMap {
  if (t <= 0) return a;
  if (t >= 1) return b;
  return (p) => {
    const pa = a(p);
    const pb = b(p);
    if (!pa || !pb) return pb ?? pa;
    return { x: lerp(pa.x, pb.x, t), y: lerp(pa.y, pb.y, t) };
  };
}

/* ---------- drawing ---------- */

function polyline(ctx: CanvasRenderingContext2D, map: ScreenMap, pts: readonly Vec2[], dy = 0) {
  ctx.beginPath();
  let pen = false;
  for (const p of pts) {
    const q = map(p);
    if (!q) {
      pen = false;
      continue;
    }
    if (pen) ctx.lineTo(q.x, q.y + dy);
    else ctx.moveTo(q.x, q.y + dy);
    pen = true;
  }
  ctx.stroke();
}

/** A star as constellation.ts drawFigure draws one: a soft glow of five radii and its core. */
function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number) {
  if (a <= 0.005) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
  g.addColorStop(0, ink("fg", 0.32 * a));
  g.addColorStop(1, ink("fg", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink("fg", a);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** A small camp seen from high above: an A-frame in a few strokes (bec8c6f ways.ts miniCamp). */
function aFrame(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number) {
  if (alpha <= 0.01) return;
  ctx.beginPath();
  ctx.moveTo(x - r, y + 0.6 * r);
  ctx.lineTo(x, y - r);
  ctx.lineTo(x + r, y + 0.6 * r);
  ctx.strokeStyle = ink("fg", alpha);
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
}

type Look = {
  alpha: number;
  /** The road lines' ink alpha and width (the bridge is twice as wide, as drawFigure draws it). */
  roads: number;
  width: number;
  /** 0..1 the A-frames. */
  tents: number;
  /** Per camp 0..1 lit. */
  lit: readonly number[];
  /** Per camp star brightness once lit (shine). */
  shine: readonly number[];
  /** The core radius of a lit camp, CSS px. */
  r: number;
  /** The violet ring on the seat camp (home only). */
  ring: number;
  dy?: number;
};

/** One valley's figure through a screen map: roads, then each camp's tent and its light. */
function drawValley(ctx: CanvasRenderingContext2D, map: ScreenMap, look: Look) {
  const a = look.alpha;
  if (a <= 0.005) return;
  const dy = look.dy ?? 0;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (look.roads * a > 0.004) {
    ctx.strokeStyle = ink("fg", look.roads * a);
    ctx.lineWidth = look.width;
    for (const piece of PIECES) polyline(ctx, map, piece, dy);
    ctx.lineWidth = look.width * 2;
    polyline(ctx, map, BRIDGE, dy);
  }
  CAMPS_SKY.forEach((p, k) => {
    const q = map(p);
    if (!q) return;
    const y = q.y + dy;
    const lit = look.lit[k]!;
    aFrame(ctx, q.x, y - look.r * 1.6, look.r * 1.9, (0.4 + 0.35 * lit) * look.tents * a);
    // Unlit: a hollow point. Lit: a star of its own brightness.
    if (lit < 0.99) {
      ctx.beginPath();
      ctx.arc(q.x, y, look.r * 0.8, 0, Math.PI * 2);
      ctx.strokeStyle = ink("fg", 0.45 * (1 - lit) * a);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    star(ctx, q.x, y, look.r, lit * look.shine[k]! * a);
    if (k === 0 && look.ring > 0.01) {
      ctx.strokeStyle = ink("violet", a * look.ring);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(q.x, y, look.r * 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
}

/**
 * A soft mask for marks that would cross the copy column on desktop (on phone the scrim covers it): 1 out
 * in the open, easing to 0 inside the column's box (bec8c6f ways.ts quietFade).
 */
function quietFade(f: Frame) {
  const q = f.viewport.quiet;
  if (f.viewport.phone || q.w < 2) return () => 1;
  const pad = 56;
  return (x: number, y: number) => {
    const dx = Math.max(q.x - x, x - (q.x + q.w), 0);
    const dy = Math.max(q.y - y, y - (q.y + q.h), 0);
    return x < q.x + q.w + pad && y > q.y - pad && y < q.y + q.h + pad ? smooth(0, pad, Math.max(dx, dy)) : 1;
  };
}

/* ---------- the far runs (bec8c6f cosmos.ts OTHERS), in screen space ---------- */

type Far = { x: number; y: number; pts: Vec2[]; segs: [number, number][]; t0: number; glow: number; ph: number };

/** A field of small faint figures in viewport shares, each its own shape, nearest the home figure rising first. */
const FAR: readonly Far[] = (() => {
  const rnd = seeded(424_242);
  const out: Far[] = [];
  const COLS = 7;
  const ROWS = 6;
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) {
      const x = (i + 0.5 + (rnd() - 0.5) * 0.8) / COLS;
      const y = (j + 0.5 + (rnd() - 0.5) * 0.8) / ROWS;
      const n = 3 + Math.floor(rnd() * 3);
      const size = 0.018 + 0.02 * rnd();
      let px = 0;
      let py = 0;
      let heading = rnd() * Math.PI * 2;
      const pts: Vec2[] = [];
      const segs: [number, number][] = [];
      for (let k = 0; k < n; k++) {
        pts.push([px, py]);
        if (k) segs.push([k - 1, k]);
        heading += (rnd() - 0.5) * 1.5;
        px += Math.cos(heading) * size;
        py += Math.sin(heading) * size;
      }
      if (rnd() < 0.5) {
        const base = pts.length - 1;
        const a = heading + (rnd() < 0.5 ? 0.7 : -0.7);
        pts.push([pts[base]![0] + Math.cos(a) * size, pts[base]![1] + Math.sin(a) * size]);
        segs.push([base, pts.length - 1]);
      }
      const t0 = M.lift[0] + 0.12 + 0.22 * clamp(Math.hypot(x - 0.65, y - 0.45) * 1.1 + 0.25 * rnd());
      out.push({ x, y, pts, segs, t0, glow: 0.5 + 0.5 * rnd() * rnd(), ph: rnd() * 6.28 });
    }
  }
  return out;
})();
const FAR_RISE = 0.14;

/* ---------- the layer ---------- */

export const studyLayer: Layer = {
  id: "study",
  span: [6.3, STORY_END],
  update(f) {
    const s = f.s;
    // (a) The ground quiets to a dark plain under the sheets, and stays so.
    // During the pitch it lets the land's own lines back a little, so the plain is seen to tilt away.
    f.plain = smooth(M.sheet[0], M.sheet[1] + 0.05, s) * (1 - 0.55 * smooth(M.analyse[0], M.pitch[0] + 0.16, s));

    // The home valley's tents and roads give way to its sheet (the base layer draws them from these).
    const go = smooth(M.sheet[0], M.sheet[1] - 0.05, s);
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      c.shown *= 1 - go;
      c.lantern *= 1 - go;
      c.rim *= 1 - go;
    }
    f.roads.town *= 1 - go;
    f.roads.pod *= 1 - go;
    f.roads.bridge *= 1 - go;

    // The car: parked where the record beat left it, then the route, then its light lifts and goes out.
    const r = f.rover;
    const drive = ramp(M.drive[0], M.drive[1], s);
    const l = roverL(s);
    const q = at(ROUTE, l);
    let ang = q.ang;
    // It turns from where it stood onto the route over the drive's first stretch.
    ang += turn(ang, PARKED) * (1 - smooth(0, 0.035, drive));
    const out = smooth(M.analyse[0], M.analyse[1], s);
    r.path = ROUTE;
    r.l = l;
    r.x = q.x;
    r.y = q.y;
    r.ang = ang;
    r.lift = 3 * smooth(M.analyse[0], M.analyse[1], s);
    r.alpha = 1 - smooth(M.analyse[0], M.analyse[1] - 0.02, s);
    r.live = true;
    r.reverse = false;
    r.beam = lerp(0.5, 0.85, smooth(M.drive[0] - 0.05, M.drive[0] + 0.05, s)) * (1 - out);
    // Seen from high above it shrinks with the world, so it never stands larger than a valley's camps.
    r.px = lerp(1, f.viewport.phone ? 0.55 : 0.5, smooth(M.rise[0], M.valleys[1], s));
  },
  draw(ctx, f) {
    const s = f.s;
    const { width: W, height: H, phone } = f.viewport;
    const quiet = quietFade(f);
    const sheet = smooth(M.sheet[0], M.sheet[1], s);
    if (sheet <= 0.002) return;
    const analyse = smooth(M.analyse[0], M.analyse[1], s);
    const lift = f.reduced ? (s >= M.lift[1] ? 1 : 0) : smooth(M.lift[0], LANDED, s);
    const night = smooth(NIGHT[0], NIGHT[1], s);
    const behind = 1 - 0.55 * smooth(EX.forward[0], EX.forward[1], s);
    const route = roverL(s);
    const tw = (ph: number) => (f.reduced ? 1 : 0.86 + 0.14 * Math.sin(f.t * 1.3 + ph));

    // The ground under the camera as it is: while it pitches up the valleys tilt away with the plain.
    const anchor = f.cam;
    const places = skyPlaces(f);
    const starR = phone ? STAR_PX.phone : STAR_PX.desktop;

    // (a, b) The sheets. Each is laid on the ground through its own three projected corners (an affine fit, close
    // to the true perspective at a sheet's size), so as the camera pitches up they tilt away with the plain under a
    // rising horizon; they go as the valleys' points are carried up.
    const sheetsShown = 1 - smooth(M.lift[0] + 0.04, M.lift[0] + 0.22, s);
    if (sheetsShown > 0.005) {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      for (const v of VALLEY_LIST) {
        const open = v.i === 0 ? sheet : smooth(v.open[0], v.open[1], s);
        const k = lerp(0.92, 1, open);
        // Each opens from its centre a little, as if set down on the table.
        const corner = (x: number, y: number) => {
          const g = tfPoint(v, [MID[0] + (x - MID[0]) * k, MID[1] + (y - MID[1]) * k]);
          return f.project(g[0], g[1]);
        };
        const A = corner(SHEET.x0, SHEET.y1);
        const B = corner(SHEET.x1, SHEET.y1);
        const C = corner(SHEET.x0, SHEET.y0);
        const c = f.project(v.o[0] + MID[0], v.o[1] + MID[1]);
        if (!A || !B || !C || !c) continue;
        const a = open * sheetsShown * quiet(c.x, c.y) * v.tone;
        if (a <= 0.005) continue;
        const img = sheetImage((Math.hypot(B.x - A.x, B.y - A.y) / (SHEET_W * k)) * dpr);
        if (!img) continue;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.transform(
          (B.x - A.x) / img.width,
          (B.y - A.y) / img.width,
          (C.x - A.x) / img.height,
          (C.y - A.y) / img.height,
          A.x,
          A.y,
        );
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      }
    }

    // (b) The route: drawn first as dashes, then solid behind the car; it goes as the valleys are analysed.
    const routeShown = (1 - smooth(M.analyse[0], M.analyse[0] + 0.08, s)) * smooth(M.valleys[0], M.valleys[1], s);
    if (routeShown > 0.005) {
      const drawn = ROUTE.total * smooth(M.route[0], M.route[1], s);
      strokeRoute(ctx, f, route, drawn, ink("fg", 0.42 * routeShown), quiet, DASH);
      strokeRoute(ctx, f, 0, Math.min(route, drawn), ink("fg", 0.66 * routeShown), quiet);
    }

    // (c, d) What each experiment found runs back along the route to where the question started, and that
    // point brightens: the write-up. It goes with the lift, as the home valley rises to be the brightest figure.
    drawGather(ctx, f, quiet, 1 - smooth(M.lift[0], M.lift[0] + 0.14, s));

    // (c, d, e) Each valley: on the plain, then carried into the sky.
    for (const v of VALLEY_LIST) {
      const home = v.i === 0;
      const open = home ? sheet : smooth(v.open[0], v.open[1], s);
      if (open <= 0.005) continue;
      // Landed, the home valley is drawn by drawFigure below (and from the hand-off on, by the example).
      if (home && s >= LANDED) continue;

      const onGround = groundMap(anchor, f, v);
      let sky: ScreenMap;
      let h: number;
      if (home) {
        sky = (p) => {
          const [x, y] = toScreen(places.home, p);
          return { x, y };
        };
        h = places.home.h;
      } else {
        const ring = places.rings[v.sky.ring]!;
        const a = SLOT_ANGLE[v.i]!;
        h = places.home.h * (v.sky.ring ? 0.36 : 0.46) * v.sky.size;
        sky = skyMap({ x: places.cx + Math.cos(a) * ring.rx, y: places.cy + Math.sin(a) * ring.ry }, h, v.sky.rot);
      }
      const map = blend(onGround, sky, lift * lift * (3 - 2 * lift));

      // Desktop: a valley under the copy column stays quiet there until it has lifted clear of it.
      const c0 = map(CAMPS_SKY[1]!);
      const q = c0 ? lerp(quiet(c0.x, c0.y), 1, lift) : 1;
      const lit = CAMPS_SKY.map((_, k) =>
        home ? 1 : smooth(ARRIVE[v.i]! + k * CAMP_STEP, ARRIVE[v.i]! + k * CAMP_STEP + 1.2, route),
      );
      // Lit by the drive, or (passed under reduced motion, or past the drive) lit regardless.
      const after = smooth(M.drive[1], M.drive[1] + 0.02, s);
      const litNow = lit.map((x, k) => (v.found[k] ? Math.max(x, after) : 0));
      const groundR = phone ? 1.6 : 1.9;
      const r = lerp(groundR, home ? starR : clamp(starR * (h / places.home.h) * 1.5, 1, starR * 0.8), lift);
      // On the plain each valley has its own brightness; in the sky they come up bright, the night's payoff.
      const fade = (home ? 1 : lerp(lerp(0.65, 1, v.tone), v.sky.glow * 0.92, lift) * behind * tw(v.ph)) * (1 - night);
      drawValley(ctx, map, {
        alpha: open * q * fade,
        // The home figure's lines are always its constellation's (LINE_ALPHA); the others' fade to faint ink.
        roads: home ? LINE_ALPHA : lerp(0.34, 0.16, analyse),
        width: 1,
        tents: 1 - analyse,
        lit: litNow,
        shine: v.shine,
        r,
        ring: 0,
        dy: night * 46,
      });
    }

    // The home figure, landed: exactly as the example takes it (constellation.ts HANDOFF at skyRect).
    if (s >= LANDED && s < M.lift[1]) {
      const opts: FigureOpts = { alpha: 1, roads: 1, tones: HANDOFF.tones, ring: null, phone };
      drawFigure(ctx, places.home, opts);
    }

    // The far runs rise as faint figures until the night is full, and sink with the rest.
    if (s > M.lift[0] && night < 0.999) {
      const room = { x0: phone ? 0 : f.viewport.quiet.x + f.viewport.quiet.w, y0: phone ? places.home.y - places.home.h : 0 };
      ctx.lineCap = "round";
      for (const o of FAR) {
        const rr = smooth(o.t0, o.t0 + FAR_RISE, s);
        if (rr <= 0.002) continue;
        const x = lerp(room.x0, W, o.x);
        const y = lerp(room.y0, H, o.y) + (1 - rr) * 24 + night * 46;
        // Clear of the home figure.
        const hb = places.home;
        if (x > hb.x - 20 && x < hb.x + hb.w + 20 && y > hb.y - 20 && y < hb.y + hb.h + 20) continue;
        const a = rr * o.glow * 0.7 * behind * (1 - night) * tw(o.ph) * quiet(x, y);
        if (a <= 0.01) continue;
        const sc = Math.min(W, H) * lerp(0.9, 1, rr);
        const pts = o.pts.map((p) => [x + p[0] * sc, y + p[1] * sc] as const);
        ctx.strokeStyle = ink("fg", 0.22 * a);
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (const [i, j] of o.segs) {
          ctx.moveTo(pts[i]![0], pts[i]![1]);
          ctx.lineTo(pts[j]![0], pts[j]![1]);
        }
        ctx.stroke();
        ctx.fillStyle = ink("fg", 0.6 * a);
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};

/** Strokes the route from a to b in short pieces, each faded by the quiet mask at its middle. */
function strokeRoute(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  a: number,
  b: number,
  style: string,
  quiet: (x: number, y: number) => number,
  dash?: number[],
) {
  if (b <= a) return;
  // Pieces on a fixed grid along the route, so the dashes never crawl as the car moves on.
  const piece = 2.4;
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = 1.1;
  ctx.lineCap = "round";
  ctx.setLineDash(dash ?? []);
  for (let g = Math.floor(a / piece) * piece; g < b; g += piece) {
    const l = Math.max(a, g);
    const e = Math.min(b, g + piece);
    if (e <= l) continue;
    const m = at(ROUTE, (l + e) / 2);
    const pm = f.project(m.x, m.y);
    if (!pm) continue;
    const k = quiet(pm.x, pm.y);
    if (k < 0.01) continue;
    ctx.globalAlpha = k;
    ctx.beginPath();
    let pen = false;
    for (let u = l; u <= e + 1e-6; u += 0.3) {
      const q = at(ROUTE, Math.min(u, e));
      const p = f.project(q.x, q.y);
      if (!p) continue;
      if (pen) ctx.lineTo(p.x, p.y);
      else ctx.moveTo(p.x, p.y);
      pen = true;
    }
    ctx.lineDashOffset = -l * pm.k;
    ctx.stroke();
  }
  ctx.restore();
}

/** Each valley's result, carried back along the route to its start over MOMENTS.study.gather, and the start's glow. */
function drawGather(ctx: CanvasRenderingContext2D, f: Frame, quiet: (x: number, y: number) => number, alpha: number) {
  const s = f.s;
  const [g0, g1] = M.gather;
  if (s < g0 || alpha <= 0.005) return;
  const phone = f.viewport.phone;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  let home = 0;
  ORDER.forEach((v, k) => {
    if (v === 0) return;
    // The furthest set off first; all of them are home by the gather's end.
    const t0 = g0 + 0.05 * (1 - k / ORDER.length);
    const u = ramp(t0, g1 - 0.03, s);
    const e = u * u * (3 - 2 * u);
    home += e / (ORDER.length - 1);
    if (u <= 0 || u >= 1) return;
    const lHere = ARRIVE[v]! * (1 - e);
    const q = at(ROUTE, lHere);
    const p = f.project(q.x, q.y);
    if (!p) return;
    const a = alpha * quiet(p.x, p.y) * smooth(0, 0.1, u) * (1 - smooth(0.9, 1, u));
    const rad = phone ? 3 : 3.6;
    // A comet's tail back along the way it came, so each result is seen running home along the route.
    for (let t = 1; t <= 8; t++) {
      const tq = at(ROUTE, Math.min(ARRIVE[v]!, lHere + t * 0.55));
      const tp = f.project(tq.x, tq.y);
      if (!tp) continue;
      ctx.fillStyle = ink("fg", a * 0.5 * (1 - t / 9));
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, rad * (1 - t / 12), 0, Math.PI * 2);
      ctx.fill();
    }
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad * 5);
    g.addColorStop(0, ink("fg", 0.55 * a));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad * 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink("fg", a);
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
  });
  // The start brightens as each result reaches it.
  const p = f.project(STUDY_FROM[0], STUDY_FROM[1]);
  if (p && home > 0.01) {
    const a = alpha * home;
    const rad = (phone ? 30 : 44) * (0.6 + 0.4 * home);
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
    g.addColorStop(0, ink("fg", 0.55 * a));
    g.addColorStop(0.25, ink("fg", 0.18 * a));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink("fg", Math.min(1, 1.2 * a));
    ctx.beginPath();
    ctx.arc(p.x, p.y, phone ? 2.6 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
