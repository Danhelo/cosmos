/*
 * The home valley as a constellation: the seam between the study and the example. The study (beats/study.ts)
 * carries the home valley's camps and roads into the sky and lands them on skyRect by MOMENTS.study.lift[1];
 * the example (beats/example.ts) takes the figure from there at MOMENTS.example.forward[0] and scales it up to
 * exampleRect. Both draw it with drawFigure from the same HOME points and the same HANDOFF state, so the
 * hand-off is pixel-identical.
 *
 * Contract (frozen after the foundation).
 */
import { ink, type TokenName } from "./draw";
import type { Box, Viewport } from "./frame";
import { clamp } from "./math";
import { BRIDGE_SPAN, CAMP_ORDER, type CampId, CAMPS, type Path, ROADS, type Vec2 } from "./world";

/**
 * Ground to unit sky space (7f1141a sky.ts FLAT): one affine map, height 1, centred on the camps, y up (a
 * larger ground y, further away, is higher in the sky: a smaller screen y once placed by toScreen).
 */
export const FLAT = (() => {
  const ys = CAMP_ORDER.map((id) => CAMPS[id].y);
  const xs = CAMP_ORDER.map((id) => CAMPS[id].x);
  const y0 = Math.min(...ys);
  const span = Math.max(...ys) - y0;
  const my = y0 + span / 2;
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
  return (x: number, y: number): Vec2 => [(x - mx) / span, (y - my) / span];
})();

/** `n` points evenly along `path`, ends included, flattened to sky space. */
function sample(path: Path, n: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const d = (path.total * i) / (n - 1);
    let k = 0;
    while (k < path.len.length - 1 && path.len[k + 1]! < d) k++;
    const a = path.p[k]!;
    const b = path.p[Math.min(k + 1, path.p.length - 1)]!;
    const seg = (path.len[k + 1] ?? path.len[k]!) - path.len[k]! || 1;
    const t = clamp((d - path.len[k]!) / seg);
    out.push(FLAT(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t));
  }
  return out;
}

/** A path's pieces joined into one polyline of about `n` points, in sky space. */
function road(pieces: readonly Path[], n: number): Vec2[] {
  const total = pieces.reduce((sum, p) => sum + p.total, 0);
  return pieces.flatMap((p, i) => {
    const pts = sample(p, Math.max(3, Math.round((n * p.total) / total)));
    return i ? pts.slice(1) : pts;
  });
}

/**
 * The home valley in sky space: the four camps, the upper and lower roads (each about 24 points, as the
 * pieces world.ts draws: the upper road is a Y through the junction, so it is kept as its three pieces), and
 * the bridge's plank.
 */
export const HOME = {
  camps: Object.fromEntries(CAMP_ORDER.map((id) => [id, FLAT(CAMPS[id].x, CAMPS[id].y)])) as Record<CampId, Vec2>,
  /** The upper road, as its pieces (seat to junction, junction to each of the two others). */
  town: ROADS.town.map((p) => sample(p, 10)) as readonly Vec2[][],
  /** The lower road, one polyline from one end over the bridge to the far camp. */
  pod: road(ROADS.pod, 24),
  bridge: [FLAT(...BRIDGE_SPAN[0]), FLAT(...BRIDGE_SPAN[1])] as const,
} as const;

/** The home figure's extent in sky space, for placing it in a box. */
const EXTENT = (() => {
  const pts = [...Object.values(HOME.camps), ...HOME.town.flat(), ...HOME.pod];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
})();

/** The box a figure of height `h` (CSS px) centred at (cx, cy) fills. */
function boxAt(cx: number, cy: number, h: number): Box {
  const w = h * (EXTENT.x1 - EXTENT.x0);
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** The copy column's right edge on desktop, or 0. */
function copyRight(v: Viewport) {
  return v.phone ? 0 : v.quiet.x + v.quiet.w;
}

/**
 * Where the home figure sits in the sky as the lift lands. Desktop: right of the copy column, about 22% of the height
 * tall, a little above the middle. Phone: in the lower two thirds, about 26% of the width tall.
 * The study's lift must land the figure exactly here (by MOMENTS.study.lift[1]).
 */
export function skyRect(v: Viewport): Box {
  if (v.phone) {
    const h = 0.26 * v.width;
    const top = Math.max(v.quiet.y + v.quiet.h, v.height / 3);
    return boxAt(v.width / 2, top + (v.height - top) * 0.45, h);
  }
  const h = 0.22 * v.height;
  const left = copyRight(v);
  return boxAt(left + (v.width - left) * 0.55, v.height * 0.44, h);
}

/** Padding round the example figure for its names (13px or more) and the rings of points, CSS px. */
const PAD = { desktop: 72, phone: 44 } as const;

/**
 * Where the example scales the figure up to. Desktop: it fills the room right of the copy, padded for the
 * names. Phone: from the copy's foot (v.quiet) to 24px above the bottom.
 */
export function exampleRect(v: Viewport): Box {
  const aspect = EXTENT.x1 - EXTENT.x0;
  if (v.phone) {
    const top = v.quiet.y + v.quiet.h + PAD.phone * 0.6;
    const bottom = v.height - 24 - PAD.phone * 0.6;
    const h = Math.max(40, Math.min(bottom - top, (v.width - 2 * PAD.phone) / aspect));
    return boxAt(v.width / 2, (top + bottom) / 2, h);
  }
  // A little short of the room beside the copy, and a little left of its middle, so the far listener's ring of runs
  // keeps clear of the frame's right edge.
  const left = copyRight(v) + PAD.desktop;
  const right = v.width - PAD.desktop;
  const h = 0.92 * Math.max(60, Math.min(v.height - 2 * PAD.desktop - 40, (right - left) / aspect));
  return boxAt((left + right) / 2 - 0.03 * (right - left), v.height / 2, h);
}

/** A sky-space point to CSS px inside `rect` (the figure's height is the rect's height). */
export function toScreen(rect: Box, p: Vec2): Vec2 {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const mx = (EXTENT.x0 + EXTENT.x1) / 2;
  const my = (EXTENT.y0 + EXTENT.y1) / 2;
  return [cx + (p[0] - mx) * rect.h, cy - (p[1] - my) * rect.h];
}

/** A star's core radius, CSS px. */
export const STAR_PX = { desktop: 2.6, phone: 2.4 } as const;
/** The figure's road lines, as an ink alpha. */
export const LINE_ALPHA = 0.42;

export type StarTone = "fg" | "amber" | "muted";

export type FigureOpts = {
  /** 0..1 the whole figure. */
  alpha: number;
  /** 0..1 the road lines (the stars stay). */
  roads: number;
  /** Each camp's star colour. */
  tones: Record<CampId, StarTone>;
  /** A violet ring on this camp's star (Rover's seat), or null. */
  ring: CampId | null;
  /** 0..1 the ring's strength (1 by default). */
  ringAlpha?: number;
  phone: boolean;
};

const TONE_INK: Record<StarTone, TokenName> = { fg: "fg", amber: "amber", muted: "muted" };

function polyline(ctx: CanvasRenderingContext2D, rect: Box, pts: readonly Vec2[]) {
  ctx.beginPath();
  pts.forEach((p, i) => {
    const [x, y] = toScreen(rect, p);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  ctx.stroke();
}

/**
 * The home figure in `rect`: the roads as fine lines and the camps as points with a soft glow, each in its
 * tone, and a violet ring on Rover's seat.
 */
export function drawFigure(ctx: CanvasRenderingContext2D, rect: Box, opts: FigureOpts) {
  const a = clamp(opts.alpha);
  if (a < 0.005) return;
  const ra = a * clamp(opts.roads);
  if (ra > 0.005) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = ink("fg", LINE_ALPHA * ra);
    ctx.lineWidth = 1;
    for (const piece of HOME.town) polyline(ctx, rect, piece);
    polyline(ctx, rect, HOME.pod);
    ctx.lineWidth = 2;
    polyline(ctx, rect, HOME.bridge);
  }
  const r = opts.phone ? STAR_PX.phone : STAR_PX.desktop;
  for (const id of CAMP_ORDER) {
    const [x, y] = toScreen(rect, HOME.camps[id]);
    const tone = TONE_INK[opts.tones[id]];
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
    g.addColorStop(0, ink(tone, 0.32 * a));
    g.addColorStop(1, ink(tone, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink(tone, a);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (opts.ring === id) {
      ctx.strokeStyle = ink("violet", a * clamp(opts.ringAlpha ?? 1));
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

/** The figure's state at the hand-off: every star in fg; the violet ring on the seat comes in only with the example's names. */
export const HANDOFF = {
  tones: { alice: "fg", bob: "fg", carol: "fg", dave: "fg" } as Record<CampId, StarTone>,
  ring: "alice" as CampId,
} as const;
