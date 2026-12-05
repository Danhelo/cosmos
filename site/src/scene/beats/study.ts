/*
 * The study layer: "Or hand it the whole question." The page's climax, in five movements (MOMENTS.study):
 *
 * (a) The lift (rise, sheet, valleys). The camera lifts off the fork with weight (camera.ts: slow to start, a
 *     long settle) and tilts as it climbs, so the plain gains depth. The home valley's tents and roads give
 *     way to a sheet of its own contours (7f1141a levels.ts contours(), traced from the shader's ground), its
 *     camps as small A-frames, while f.plain quiets the shaded ground. As it shrinks, the other twelve valleys
 *     are already coming up round it (world.ts VALLEYS, laid out for the study's camera, desktop and phone each
 *     their own), each a sheet of the same land turned its own way, nearest first; thirteen fill the whole
 *     frame in perspective, the near ones large along its foot, the far ones small and fading toward the
 *     horizon. No frame is an empty plain.
 * (b) The plan (route). A fine dashed route is drawn through the valleys from where the record left the car.
 * (c) The run (drive, across the rest 7.9). Seen from this high the car is a point of violet light; it drives the
 *     route, each dash going solid behind it in a soft violet light, and each valley lights as the car reaches it
 *     and stays lit, against the dim ones still to come (where the question started keeps a violet ring): a glow, its
 *     land's own lines coming up in soft light in the ground shader (study-light.ts), its sheet brightening and
 *     its camps lighting in schedule order (bec8c6f CAMP_STEP), each experiment its own way.
 * (d) The write-up (gather, analyse). What each experiment found runs back along the route to where the
 *     question started, which brightens. The sheets and the route go, each valley's roads thin to faint ink,
 *     its camps left as points of uneven light (7f1141a sky.ts shine); the car's light lifts and goes out.
 * (e) The many become the sky (pitch, lift; darken and sky in Stage). The land falls away: the camera pitches
 *     up, the plain tilts away and darkens and the ground goes clear, while each valley's points ride the
 *     tilting plain and are carried, continuously, to their own place in the sky above where they lay (7f1141a
 *     sky.ts: anchored to the ground under the camera, then eased to its place), as the night's star field
 *     comes in round them. The home valley lands exactly on constellation.ts skyRect, drawn as drawFigure draws
 *     it in the HANDOFF state, and from MOMENTS.study.lift[1] the example draws it. The other twelve stay,
 *     dimmer, behind the example; further off fainter runs rise (bec8c6f cosmos.ts OTHERS) until the night is
 *     full; all of them sink into the stars over MOMENTS.night.fold.
 *
 * The route visits the valleys home first, then in the shortest open path from there (nearest neighbour
 * improved by 2-opt), so it never doubles back across the field.
 *
 * No labels and no numbers anywhere: the count is the picture. Under reduced motion the study's still is
 * its rest (c), the drive half done; the example's still stands in for (e).
 */
import { type Camera, cameraAt, horizonShare, project } from "../camera";
import {
  type FigureOpts,
  FLAT,
  HANDOFF,
  HOME,
  LINE_ALPHA,
  STAR_PX,
  drawFigure,
  exampleRect,
  skyRect,
  toScreen,
} from "../constellation";
import { ink } from "../draw";
import { ground } from "../fallbackGround";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById, MOMENTS, STORY_END, STUDY_FROM } from "../story";
import { at, CAMP_ORDER, type Path, RAVINE, RAVINE_WIDTH, spline, TRACKS, VALLEYS, VALLEYS_PHONE, type Vec2 } from "../world";
import { valleyLight, valleyLightAt } from "./study-light";

const M = MOMENTS.study;
/** The study's rest: where the sky places are measured from (the field as the reader last saw it whole). */
const REST = beatById("study").rest;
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

/* ---------- the route and the valleys ---------- */

/** A valley's middle, in the home valley's ground (the sheet's centre, and each valley's turn is about it). */
const MID: Vec2 = [0.3, 7.1];

/** Route length between one camp lighting and the next in a valley (the schedule's order). */
const CAMP_STEP = 1.6;
/** How far the way between two valleys bows to one side, as a share of the distance between them. */
const ROUTE_BOW = 0.09;
/** The route as dashes ahead of the car (CSS px). */
const DASH = [3, 6];

/** Where the record beat leaves the car: STUDY_FROM, facing down its tracks (tracks.ts RECORD_END). */
const PARKED = at(TRACKS, 0).ang;
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** 0..1 how far along the drive at s, eased; the route length the car has reached. */
function roverL(plan: Plan, s: number) {
  const u = ramp(M.drive[0], M.drive[1], s);
  return plan.route.total * u * u * (3 - 2 * u);
}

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
  /** Its constellation's brightness in the sky. */
  sky: { glow: number };
  /** Twinkle phase. */
  ph: number;
  /** How bright its sheet and camps are on the plain: uneven, so the field reads as a landscape. */
  tone: number;
};

/** One layout of the study (desktop or phone): its valleys, the route through them and where the car reaches each. */
type Plan = {
  valleys: readonly Vec2[];
  order: readonly number[];
  route: Path;
  /** Length along the route where the car reaches each valley (by valley index). */
  arrive: readonly number[];
  list: readonly Valley[];
};

function makePlan(valleys: readonly Vec2[]): Plan {
  const n = valleys.length;
  /*
   * Where the route meets valley `i`: home, where the record beat left the car; every other valley at its middle,
   * where the car sets the experiment going and moves on. It never parks at a camp: Rover does not sit in these runs.
   */
  const stopOf = (i: number): Vec2 => (i === 0 ? STUDY_FROM : [MID[0] + valleys[i]![0], MID[1] + valleys[i]![1]]);
  // Home first, then the shortest open path through the rest: nearest neighbour, then 2-opt until no swap helps.
  const d = (i: number, j: number) => Math.hypot(valleys[i]![0] - valleys[j]![0], valleys[i]![1] - valleys[j]![1]);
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
  // Between stops the way is guided by two points a third of the way in from each end, bowed a little to one
  // side and then the other, so it runs like a road over open land: never a ruled line, and never swinging out
  // of the frame the way a bare spline through far-apart stops would.
  const stops = order.map(stopOf);
  const guided: Vec2[] = [stops[0]!];
  for (let i = 1; i < stops.length; i++) {
    const [ax, ay] = stops[i - 1]!;
    const [bx, by] = stops[i]!;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const bow = (i % 2 ? 1 : -1) * ROUTE_BOW;
    const nx = (-(by - ay) / len) * len * bow;
    const ny = ((bx - ax) / len) * len * bow;
    guided.push(
      [lerp(ax, bx, 0.3) + nx, lerp(ay, by, 0.3) + ny],
      [lerp(ax, bx, 0.7) + nx * 0.6, lerp(ay, by, 0.7) + ny * 0.6],
      stops[i]!,
    );
  }
  const route = spline(guided, 0.1);
  const arrive = new Array<number>(n).fill(0);
  let l = 0;
  order.forEach((v, k) => {
    if (k === 0) return;
    const [x, y] = stopOf(v);
    // The first sample past the last stop that comes within a step of this one.
    let best = Infinity;
    for (let i = 0; i < route.p.length; i++) {
      if (route.len[i]! < l) continue;
      const q = route.p[i]!;
      const dd = Math.hypot(q[0] - x, q[1] - y);
      if (dd < best) {
        best = dd;
        arrive[v] = route.len[i]!;
      }
    }
    l = arrive[v]!;
  });

  const rnd = seeded(90_217);
  const byDist = valleys.map((o, i) => ({ i, d: Math.hypot(o[0], o[1]) })).sort((a, b) => a.d - b.d);
  const rank = new Map(byDist.map((v, k) => [v.i, k]));
  const list = valleys.map((o, i): Valley => {
    const k = rank.get(i)!;
    // The nearest come up first, as the camera clears the home valley; the furthest as it settles.
    const t0 = M.valleys[0] + ((M.valleys[1] - M.valleys[0] - 0.2) * Math.max(0, k - 1)) / (n - 2);
    return {
      i,
      o,
      open: i === 0 ? ([M.sheet[0], M.sheet[1]] as const) : ([t0, t0 + 0.2] as const),
      shine: CAMP_ORDER.map(() => (i === 0 ? 1 : 0.5 + 0.5 * rnd())),
      found: CAMP_ORDER.map((_, k) => i === 0 || k === 1 || rnd() < 0.62),
      tf:
        i === 0
          ? { rot: 0, flip: 1, scale: 1 }
          : { rot: (rnd() - 0.5) * 2 * Math.PI, flip: rnd() < 0.5 ? -1 : 1, scale: 0.86 + 0.34 * rnd() },
      sky: { glow: 0.7 + 0.3 * rnd() },
      ph: rnd() * 6.28,
      tone: i === 0 ? 1 : 0.6 + 0.4 * rnd(),
    };
  });
  return { valleys, order, route, arrive, list };
}

const PLANS = { desktop: makePlan(VALLEYS), phone: makePlan(VALLEYS_PHONE) } as const;
const planOf = (f: Frame) => (f.viewport.phone ? PLANS.phone : PLANS.desktop);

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
  for (const [w, a] of [
    [3.4, 0.35],
    [2.6, 0.6],
    [1.9, 1],
  ] as const) {
    c.strokeStyle = `rgba(0,0,0,${a})`;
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

/** How far above where it lay on the plain a valley's constellation settles, as a share of the height. */
const SKY_RISE = 0.16;
/** The sky band the constellations keep to, as shares of the height. */
const SKY_BAND = { desktop: [0.07, 0.86], phone: [0.1, 0.9] } as const;
/** The figure's height in ground units (FLAT's span): a sky figure of height h is this many units on the plain. */
const FIGURE_UNITS = (() => {
  const a = UNFLAT([0, 0]);
  const b = UNFLAT([0, 1]);
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
})();

/** How a figure is drawn in the sky against how it lay on the plain: a little smaller, its depth opened up a little. */
const SKY_SCALE = { x: 0.86, y: 1.12 } as const;

type SkyPlace = { map: ScreenMap; h: number };

/**
 * Each valley's place in the sky: the figure as it lay at the study's rest (camera.ts at REST, the field as last
 * seen whole), turned its own way and foreshortened as it was, lifted by SKY_RISE into the sky band and drawn a
 * little smaller, so the same points carry on upward and never swing round or across the frame. The home figure
 * goes to skyRect; the others are pushed clear of it.
 */
function skyPlaces(f: Frame, plan: Plan) {
  const { width: W, height: H, phone } = f.viewport;
  const home = skyRect(f.viewport);
  const hc: Pt = { x: home.x + home.w / 2, y: home.y + home.h / 2 };
  const cam = cameraAt(REST, phone, W / Math.max(1, H));
  const band = phone ? SKY_BAND.phone : SKY_BAND.desktop;
  const clear = home.h * 0.95;
  const out: SkyPlace[] = plan.list.map((v) => {
    if (v.i === 0) {
      return {
        map: (p) => {
          const [x, y] = toScreen(home, p);
          return { x, y };
        },
        h: home.h,
      };
    }
    const g = tfPoint(v, MID);
    const p = project(cam, W, H, g[0], g[1]);
    const rest = groundMap(cam, f, v);
    if (!p) return { map: rest, h: 0 };
    let x = p.x;
    let y = clamp(p.y - SKY_RISE * H, band[0] * H, band[1] * H);
    const dx = x - hc.x;
    const dy = (y - hc.y) * 1.15;
    const dd = Math.hypot(dx, dy);
    if (dd < clear) {
      const k = clear / Math.max(1, dd);
      x = hc.x + dx * k;
      y = hc.y + (dy / 1.15) * k;
    }
    const h = clamp(p.k * FIGURE_UNITS * v.tf.scale * SKY_SCALE.x, 18, home.h * 0.62);
    const map: ScreenMap = (q) => {
      const r = rest(q);
      return r ? { x: x + (r.x - p.x) * SKY_SCALE.x, y: y + (r.y - p.y) * SKY_SCALE.y } : null;
    };
    return { map, h };
  });
  return { home, out };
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
      ctx.strokeStyle = ink("fg", 0.6 * (1 - lit) * a);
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
  // Once the study's words have gone (and until the example's come), nothing need keep clear of the column.
  const open = smooth(M.copyOut[0], M.copyOut[1], f.s) * (1 - smooth(EX.forward[0], EX.forward[0] + 0.1, f.s));
  if (q.w < 2 || open >= 0.999) return () => 1;
  // On phone the copy spans the width above the field: marks keep a short way clear under its foot.
  const pad = f.viewport.phone ? 30 : 56;
  return (x: number, y: number) => {
    const dx = Math.max(q.x - x, x - (q.x + q.w), 0);
    const dy = Math.max(q.y - y, y - (q.y + q.h), 0);
    const k = x < q.x + q.w + pad && y > q.y - pad && y < q.y + q.h + pad ? smooth(0, pad, Math.max(dx, dy)) : 1;
    return lerp(k, 1, open);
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

/** How long a valley's arrival glow lasts, in route length. */
const GLOW_L = 4.5;

/** 0..1 the car has reached valley `v` (its middle) at route length `l`, and the glow of that arrival. */
function visit(plan: Plan, v: Valley, l: number) {
  if (v.i === 0) return { seen: 1, glow: 0 };
  const d = l - plan.arrive[v.i]!;
  return { seen: smooth(-0.6, 0.6, d), glow: d < -0.6 ? 0 : smooth(-0.6, 0.4, d) * Math.exp(-Math.max(0, d) / GLOW_L) };
}

export const studyLayer: Layer = {
  id: "study",
  span: [6.3, STORY_END],
  update(f) {
    const s = f.s;
    const plan = planOf(f);
    // (a) The ground quiets under the sheets, so the valleys read; the land's own lines stay faintly, so the plain
    // reads in perspective. As it falls away it lets them back a little, so it is seen to tilt.
    // The land's own lines keep their strength while the camera climbs, so the first frames are a landscape
    // resolving, not an empty plain; they quiet as the valleys come up.
    f.plain = smooth(M.rise[0], M.rise[0] + 0.34, s) * (0.86 - 0.4 * smooth(M.analyse[0], M.pitch[0] + 0.16, s));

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
    const l = roverL(plan, s);
    const q = at(plan.route, l);
    let ang = q.ang;
    // It turns from where it stood onto the route over the drive's first stretch.
    ang += turn(ang, PARKED) * (1 - smooth(0, 0.035, drive));
    const out = smooth(M.analyse[0], M.analyse[1], s);
    r.path = plan.route;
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
    r.px = lerp(1, f.viewport.phone ? 0.6 : 0.55, smooth(M.rise[0], M.rise[1], s));
    // From high above the car is a point of Rover's violet light (drawn by this layer), not a toy on the map.
    r.fade = 1 - smooth(M.rise[0] + 0.12, M.rise[0] + 0.42, s);

    // The visited valleys' land comes up in soft light (worldShader.ts u_valleys), and goes with the analysis.
    const keep = 1 - smooth(M.analyse[0], M.pitch[0] + 0.1, s);
    plan.list.forEach((v, i) => {
      const { seen, glow } = visit(plan, v, l);
      const c = tfPoint(v, MID);
      valleyLight[i * 3] = c[0];
      valleyLight[i * 3 + 1] = c[1];
      valleyLight[i * 3 + 2] = v.i === 0 ? 0.45 * smooth(M.drive[0], M.drive[0] + 0.1, s) * keep : (0.55 * seen + 0.6 * glow) * keep;
    });
    valleyLightAt.s = s;
  },
  draw(ctx, f) {
    const s = f.s;
    const plan = planOf(f);
    const { width: W, height: H, phone } = f.viewport;
    const quiet = quietFade(f);
    drawHaze(ctx, f);
    const sheet = smooth(M.sheet[0], M.sheet[1], s);
    if (sheet <= 0.002) return;
    const analyse = smooth(M.analyse[0], M.analyse[1], s);
    const lift = f.reduced ? (s >= M.lift[1] ? 1 : 0) : smooth(M.lift[0], LANDED, s);
    const night = smooth(NIGHT[0], NIGHT[1], s);
    const behind = 1 - 0.55 * smooth(EX.forward[0], EX.forward[1], s);
    const route = roverL(plan, s);
    const exr = exampleRect(f.viewport);
    const forward = smooth(EX.forward[0], EX.forward[1], s);
    const clearOfExample = (x: number, y: number) => {
      const m = phone ? 24 : 70;
      const inside = x > exr.x - m && x < exr.x + exr.w + m && y > exr.y - m && y < exr.y + exr.h + m;
      return inside ? 1 - forward : 1;
    };
    const tw = (ph: number) => (f.reduced ? 1 : 0.86 + 0.14 * Math.sin(f.t * 1.3 + ph));

    // The ground under the camera as it is: while it pitches up the valleys tilt away with the plain.
    const anchor = f.cam;
    // The valleys' points are lifted off the plain from exactly where they lie on it (the camera as it is), so
    // they leave the land rather than float above it; the sheets and the route go under them as they rise.
    const places = lift > 0 ? skyPlaces(f, plan) : null;
    const starR = phone ? STAR_PX.phone : STAR_PX.desktop;
    // Depth: a valley far out on the plain thins toward the horizon, as the land does into the fog.
    const depth = (g: Vec2) => {
      const t = Math.hypot(g[0] - anchor.x, g[1] - anchor.y, anchor.z);
      return lerp(0.3, 1, Math.exp(-Math.max(0, t - 90) / 130));
    };

    // (a, b) The sheets. Each is laid on the ground through its own three projected corners (an affine fit, close
    // to the true perspective at a sheet's size), so as the camera tilts they lie in the plain; a visited valley's
    // sheet is brighter. They go as the valleys' points are carried up.
    // They ride the plain as it tilts away (the camera pitching up carries them down and out of the frame's foot),
    // and thin over the whole of the pitch, so the land is seen to fall rather than switch off.
    const sheetsShown = 1 - smooth(M.pitch[0], M.pitch[1] - 0.02, s);
    if (sheetsShown > 0.005) {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      for (const v of plan.list) {
        const open = v.i === 0 ? sheet : smooth(v.open[0], v.open[1], s);
        const k = lerp(0.9, 1, open);
        // Each opens from its centre a little, as if the land under it were resolving.
        const corner = (x: number, y: number) => {
          const g = tfPoint(v, [MID[0] + (x - MID[0]) * k, MID[1] + (y - MID[1]) * k]);
          return f.project(g[0], g[1]);
        };
        const A = corner(SHEET.x0, SHEET.y1);
        const B = corner(SHEET.x1, SHEET.y1);
        const C = corner(SHEET.x0, SHEET.y0);
        const g = tfPoint(v, MID);
        const c = f.project(g[0], g[1]);
        if (!A || !B || !C || !c) continue;
        const { seen, glow } = visit(plan, v, route);
        const lit = v.i === 0 ? 1.1 : lerp(0.72, 1.2, seen) + 0.4 * glow;
        const a = open * sheetsShown * quiet(c.x, c.y) * v.tone * lit * depth(g);
        if (a <= 0.005) continue;
        const img = sheetImage((Math.hypot(B.x - A.x, B.y - A.y) / (SHEET_W * k)) * dpr);
        if (!img) continue;
        ctx.save();
        ctx.globalAlpha = Math.min(1, a);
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

    // (b, c) The route: drawn first as fine dashes, the plan; then solid behind the car, in a soft light.
    // It lies on the land, so it falls away with it.
    // It thins as the land starts to fall and is gone by the time the land has darkened, never ahead of it.
    const routeShown = (1 - smooth(M.pitch[0], M.pitch[1] - 0.02, s)) * smooth(M.route[0], M.route[0] + 0.06, s);
    if (routeShown > 0.005) {
      const drawn = plan.route.total * smooth(M.route[0], M.route[1], s);
      strokeRoute(ctx, f, plan.route, route, drawn, ink("fg", 0.5 * routeShown), quiet, 1, DASH);
      // Driven: solid, in a soft violet light, Rover's own way.
      strokeRoute(ctx, f, plan.route, 0, Math.min(route, drawn), ink("violet", 0.14 * routeShown), quiet, 6);
      strokeRoute(ctx, f, plan.route, 0, Math.min(route, drawn), ink("fg", 0.78 * routeShown), quiet, 1.2);
    }
    // The car seen from high above: a point of violet light at the head of the driven way.
    const point = (1 - (f.rover.fade ?? 1)) * (1 - analyse);
    if (point > 0.01) {
      const cq = at(plan.route, route);
      const cp = f.project(cq.x, cq.y);
      if (cp) {
        const a = point * quiet(cp.x, cp.y);
        const rad = phone ? 16 : 22;
        const g = ctx.createRadialGradient(cp.x, cp.y, 0, cp.x, cp.y, rad);
        g.addColorStop(0, ink("violet", 0.55 * a));
        g.addColorStop(0.3, ink("violet", 0.18 * a));
        g.addColorStop(1, ink("violet", 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = ink("violet", a);
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, phone ? 2.8 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = ink("fg", 0.9 * a);
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // (d) What each experiment found runs back along the route to where the question started, and that point
    // brightens: the write-up. It goes with the lift, as the home valley rises to be the brightest figure.
    drawGather(ctx, f, plan, quiet, 1 - smooth(M.pitch[0], M.pitch[1] - 0.04, s));

    // (c, d, e) Each valley: on the plain, then carried into the sky.
    ctx.save();
    for (const v of plan.list) {
      const home = v.i === 0;
      const open = home ? sheet : smooth(v.open[0], v.open[1], s);
      if (open <= 0.005) continue;
      // Landed, the home valley is drawn by drawFigure below (and from the hand-off on, by the example).
      if (home && s >= LANDED) continue;

      const onGround = groundMap(anchor, f, v);
      let map: ScreenMap = onGround;
      let h = 0;
      if (places) {
        const place = places.out[v.i]!;
        h = place.h;
        map = blend(onGround, place.map, lift * lift * (3 - 2 * lift));
      }
      const g = tfPoint(v, MID);
      const { seen, glow } = visit(plan, v, route);

      // Desktop: a valley under the copy column stays quiet there until it has lifted clear of it. A valley whose
      // stars would sit under the example's figure gives way as the figure comes forward.
      const c0 = map(CAMPS_SKY[1]!);
      const q = (c0 ? quiet(c0.x, c0.y) : 1) * (home || !c0 ? 1 : clearOfExample(c0.x, c0.y));
      const lit = CAMPS_SKY.map((_, k) =>
        home ? 1 : smooth(plan.arrive[v.i]! + k * CAMP_STEP, plan.arrive[v.i]! + k * CAMP_STEP + 1.2, route),
      );
      // Lit by the drive, or (passed under reduced motion, or past the drive) lit regardless.
      const after = smooth(M.drive[1], M.drive[1] + 0.02, s);
      // Before the car reaches it a valley's camps are already burning low: a field of small lights, not of empty
      // rings, so the plain is full from the moment it comes up; the car's visit brings them up to full.
      const ember = home ? 0 : 0.42 * (1 - lift);
      const litNow = lit.map((x, k) => Math.max(v.found[k] ? Math.max(x, after) : 0, ember));
      const groundR = phone ? 1.8 : 2.2;
      const r = lerp(groundR, home ? starR : clamp(starR * (h / Math.max(1, places?.home.h ?? 1)) * 1.6, 1.2, starR * 0.85), lift);
      // On the plain each valley has its own brightness and thins with depth; in the sky they come up bright.
      const plainA = lerp(lerp(0.62, 0.86, v.tone) * depth(g), 1, seen);
      const fade = (home ? 1 : lerp(plainA, v.sky.glow * 0.92, lift) * behind * tw(v.ph)) * (1 - night);

      // Each valley's own soft light as it comes up on the plain (the home valley's the brightest, so it is still the
      // one the eye holds as it recedes), and a brief brighter one as the car reaches it.
      if (lift < 1) {
        const pc = map(CAMPS_SKY[1]!);
        const pg = f.project(g[0], g[1]);
        if (pc && pg) {
          const rad = pg.k * (home ? 7 : 8) * v.tf.scale;
          const own = home ? 0.12 * (1 - 0.5 * smooth(M.route[0], M.drive[0], s)) : 0.06 * depth(g);
          const a = (glow * 0.22 + 0.06 * seen + own * open) * q * (1 - lift) * (1 - analyse);
          const gr = ctx.createRadialGradient(pg.x, pg.y, 0, pg.x, pg.y, rad);
          gr.addColorStop(0, ink("fg", a));
          gr.addColorStop(0.35, ink("fg", 0.35 * a));
          gr.addColorStop(1, ink("fg", 0));
          ctx.fillStyle = gr;
          ctx.beginPath();
          ctx.arc(pg.x, pg.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      drawValley(ctx, map, {
        alpha: open * q * fade,
        // The home figure's lines are always its constellation's (LINE_ALPHA); the others' thin to faint ink.
        roads: home ? LINE_ALPHA : lerp(lerp(0.2, 0.62, seen), 0.22, analyse),
        width: 1,
        tents: 1 - analyse,
        lit: litNow,
        shine: v.shine,
        r,
        // Where the question started keeps Rover's violet ring until it rises.
        ring: home ? smooth(M.route[0], M.route[1], s) * (1 - lift) : 0,
        dy: night * 46,
      });
    }
    ctx.restore();

    // The home figure, landed: exactly as the example takes it (constellation.ts HANDOFF at skyRect).
    if (s >= LANDED && s < M.lift[1]) {
      const opts: FigureOpts = { alpha: 1, roads: 1, tones: HANDOFF.tones, ring: null, phone };
      drawFigure(ctx, skyRect(f.viewport), opts);
    }

    // The far runs rise as faint figures until the night is full, and sink with the rest.
    if (s > M.lift[0] && night < 0.999) {
      const hb = skyRect(f.viewport);
      const room = { x0: 0, y0: phone ? hb.y - hb.h : 0 };
      ctx.lineCap = "round";
      for (const o of FAR) {
        const rr = smooth(o.t0, o.t0 + FAR_RISE, s);
        if (rr <= 0.002) continue;
        const x = lerp(room.x0, W, o.x);
        const y = lerp(room.y0, H, o.y) + (1 - rr) * 24 + night * 46;
        // Clear of the home figure.
        if (x > hb.x - 20 && x < hb.x + hb.w + 20 && y > hb.y - 20 && y < hb.y + hb.h + 20) continue;
        const a = rr * o.glow * 0.6 * behind * (1 - night) * tw(o.ph) * quiet(x, y) * clearOfExample(x, y);
        if (a <= 0.01) continue;
        const sc = Math.min(W, H) * lerp(0.9, 1, rr);
        const pts = o.pts.map((p) => [x + p[0] * sc, y + p[1] * sc] as const);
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

/**
 * The haze over the far plain: the hero's dusk seen from above. It hangs from the horizon (above the frame while the
 * camera looks down on the plain), so as the camera tilts up off the fork it comes in at the top of the frame, the far
 * valleys come up out of it, and as the land falls away the horizon comes down and its glow passes through the frame
 * before the night takes it. A soft gradient over the whole width, never an edge.
 */
function drawHaze(ctx: CanvasRenderingContext2D, f: Frame) {
  const s = f.s;
  // On a phone the horizon stands nearer the top of the tall frame: half as strong, so it never reads as a band.
  const a =
    (f.viewport.phone ? 0.5 : 1) * smooth(M.rise[0] + 0.1, M.rise[1] - 0.2, s) * (1 - smooth(M.sky[0] + 0.04, M.sky[1] + 0.03, s));
  if (a <= 0.004) return;
  const { width: W, height: H } = f.viewport;
  const hz = clamp(horizonShare(f.cam), -4, 4);
  const y0 = (1 - hz) * H;
  const reach = H * 1.1;
  // It fades in above the horizon line too, so wherever the horizon stands there is no edge.
  const top = y0 - H * 0.12;
  if (y0 + reach < 0) return;
  const span = reach + (y0 - top);
  const at0 = (y0 - top) / span;
  const g = ctx.createLinearGradient(0, top, 0, y0 + reach);
  g.addColorStop(0, ink("amber", 0));
  // A thin warm line where the land meets the sky, as the hero's dusk has it, over a cooler glow on the far plain.
  g.addColorStop(at0, ink("amber", 0.11 * a));
  g.addColorStop(at0 + 0.07 * (1 - at0), ink("violet", 0.06 * a));
  g.addColorStop(at0 + 0.4 * (1 - at0), ink("accent", 0.025 * a));
  g.addColorStop(1, ink("violet", 0));
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/** Strokes `route` from a to b in short pieces, each faded by the quiet mask at its middle. */
function strokeRoute(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  a: number,
  b: number,
  style: string,
  quiet: (x: number, y: number) => number,
  width: number,
  dash?: number[],
) {
  if (b <= a) return;
  // Pieces on a fixed grid along the route, so the dashes never crawl as the car moves on.
  const piece = 2.4;
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(dash ?? []);
  for (let g = Math.floor(a / piece) * piece; g < b; g += piece) {
    const l = Math.max(a, g);
    const e = Math.min(b, g + piece);
    if (e <= l) continue;
    const m = at(path, (l + e) / 2);
    const pm = f.project(m.x, m.y);
    if (!pm) continue;
    const k = quiet(pm.x, pm.y);
    if (k < 0.01) continue;
    ctx.globalAlpha = k;
    ctx.beginPath();
    let pen = false;
    for (let u = l; u <= e + 1e-6; u += 0.3) {
      const q = at(path, Math.min(u, e));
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
function drawGather(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  plan: Plan,
  quiet: (x: number, y: number) => number,
  alpha: number,
) {
  const s = f.s;
  const [g0, g1] = M.gather;
  if (s < g0 || alpha <= 0.005) return;
  const phone = f.viewport.phone;
  const { order, route, arrive } = plan;
  ctx.save();
  let home = 0;
  order.forEach((v, k) => {
    if (v === 0) return;
    // The furthest set off first, one after another, so they reach home one at a time; all by the gather's end.
    const t0 = g0 + 0.12 * (1 - k / order.length);
    const u = ramp(t0, t0 + (g1 - g0) - 0.12, s);
    const e = u * u * (3 - 2 * u);
    home += e / (order.length - 1);
    if (u <= 0 || u >= 1) return;
    const lHere = arrive[v]! * (1 - e);
    const q = at(route, lHere);
    const p = f.project(q.x, q.y);
    if (!p) return;
    const a = alpha * quiet(p.x, p.y) * smooth(0, 0.1, u) * (1 - smooth(0.9, 1, u));
    const rad = phone ? 2.6 : 3;
    // A comet's tail back along the way it came, so each result is seen running home along the route.
    for (let t = 1; t <= 8; t++) {
      const tq = at(route, Math.min(arrive[v]!, lHere + t * 0.7));
      const tp = f.project(tq.x, tq.y);
      if (!tp) continue;
      ctx.fillStyle = ink("fg", a * 0.3 * (1 - t / 9));
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, rad * (1 - t / 12), 0, Math.PI * 2);
      ctx.fill();
    }
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad * 5);
    g.addColorStop(0, ink("fg", 0.5 * a));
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
    const rad = (phone ? 30 : 40) * (0.6 + 0.4 * home);
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
    g.addColorStop(0, ink("fg", 0.5 * a));
    g.addColorStop(0.25, ink("fg", 0.16 * a));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink("fg", Math.min(1, 1.2 * a));
    ctx.beginPath();
    ctx.arc(p.x, p.y, phone ? 2.4 : 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
