/*
 * Overlay drawing primitives shared by the stage and the beats. Colours come from the page's
 * tokens (src/styles/index.css), read once at runtime; nothing here hardcodes a colour except the
 * fallbacks used before the stylesheet has loaded.
 */
import type { Projected } from "./camera";
import type { Frame } from "./frame";
import { clamp } from "./math";
import { at, type Path, reversed } from "./world";

type TokenName = "bg" | "fg" | "fg-2" | "muted" | "accent" | "amber" | "violet" | "line" | "line-strong";

const FALLBACK: Record<TokenName, string> = {
  bg: "#070a14",
  fg: "#eceffa",
  "fg-2": "#b7bfd9",
  muted: "#8d97b7",
  accent: "#afc3ff",
  amber: "#f5c66b",
  violet: "#c9a8ff",
  line: "#1e2742",
  "line-strong": "#313c63",
};

let cache: Record<TokenName, [number, number, number]> | null = null;

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The token as "r,g,b" channels. */
function channels(name: TokenName) {
  if (!cache) {
    const style = getComputedStyle(document.documentElement);
    const next = {} as Record<TokenName, [number, number, number]>;
    for (const key of Object.keys(FALLBACK) as TokenName[]) {
      next[key] = hexToRgb(style.getPropertyValue(`--color-${key}`)) ?? hexToRgb(FALLBACK[key])!;
    }
    // Before the stylesheet has loaded the tokens read empty: use the fallbacks this once and read
    // again next time, so the overlay never keeps colours from before the CSS.
    if (!style.getPropertyValue("--color-bg").trim()) return next[name];
    cache = next;
  }
  return cache[name];
}

const inkMemo = new Map<string, string>();

/** A token colour with alpha, for canvas fillStyle/strokeStyle. Memoised, alpha rounded to 1/256. */
export function ink(name: TokenName, alpha = 1) {
  const a = Math.round(clamp(alpha) * 256);
  const key = name + a;
  let out = cache ? inkMemo.get(key) : undefined;
  if (out === undefined) {
    const [r, g, b] = channels(name);
    out = `rgba(${r},${g},${b},${(a / 256).toFixed(4)})`;
    // Only once the tokens are read from the stylesheet, so a fallback colour is never kept.
    if (cache) inkMemo.set(key, out);
  }
  return out;
}

export const FONT = {
  mono: (px: number) => `${px}px "IBM Plex Mono", ui-monospace, monospace`,
  sans: (px: number) => `${px}px "Geist Variable", system-ui, sans-serif`,
  serifItalic: (px: number) => `italic ${px}px "Instrument Serif", Georgia, serif`,
};

/** Strokes `path` from length a to b, projected through the frame's camera. */
export function strokePath(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  a: number,
  b: number,
  style: string,
  width: number,
  dash?: number[],
) {
  if (b <= a) return;
  ctx.beginPath();
  let pen = false;
  const step = 0.12;
  for (let l = a; l <= b + 1e-6; l += step) {
    const q = at(path, Math.min(l, b));
    const p = f.project(q.x, q.y);
    if (!p) {
      pen = false;
      continue;
    }
    if (!pen) {
      ctx.moveTo(p.x, p.y);
      pen = true;
    } else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.setLineDash([]);
}

const reversedCache = new WeakMap<Path, Path>();

/**
 * Letters `text` along `path` from length `start`, offset to one side like a road name on a map.
 * If the road runs leftward on screen there, it letters from the other end so it reads left to right.
 */
export function textAlong(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  start: number,
  text: string,
  side: 1 | -1,
  style: string,
  px: number,
  flipped = false,
): void {
  ctx.font = FONT.mono(px);
  ctx.fillStyle = style;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const qa = at(path, start);
  const qb = at(path, start + 1.5);
  const pa = f.project(qa.x, qa.y);
  const pb = f.project(qb.x, qb.y);
  if (!pa || !pb) return;
  if (!flipped && pb.x < pa.x) {
    const width = ctx.measureText(text).width / pa.k;
    let rev = reversedCache.get(path);
    if (!rev) {
      rev = reversed(path);
      reversedCache.set(path, rev);
    }
    textAlong(ctx, f, rev, path.total - start - width, text, side === 1 ? -1 : 1, style, px, true);
    return;
  }
  let l = start;
  for (const ch of text) {
    const q = at(path, l);
    const nx = -Math.sin(q.ang) * side * 0.42;
    const ny = Math.cos(q.ang) * side * 0.42;
    const p = f.project(q.x + nx, q.y + ny);
    const p2 = f.project(q.x + nx + Math.cos(q.ang) * 0.1, q.y + ny + Math.sin(q.ang) * 0.1);
    if (!p || !p2) return;
    const angle = Math.atan2(p2.y - p.y, p2.x - p.x);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(angle);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    l += ctx.measureText(ch).width / p.k;
  }
}


/** Strokes a polyline of projected points; skips it if any point is behind the camera. */
function polyline(ctx: CanvasRenderingContext2D, pts: readonly (Projected | null)[], close = false) {
  if (pts.some((v) => !v)) return false;
  ctx.beginPath();
  pts.forEach((v, i) => (i ? ctx.lineTo(v!.x, v!.y) : ctx.moveTo(v!.x, v!.y)));
  if (close) ctx.closePath();
  return true;
}

type Lamp = (x: number, y: number, z: number) => Projected | null;

/**
 * The headlights: the only gradient on the page, a light rather than a halo. A fan of light on the
 * ground ahead, fading with distance (a radial falloff from the lamps) and toward its sides (four
 * nested wedges, each a quarter of the light), so it has no edge anywhere. `sweep` turns it a little
 * off the heading, `reach` scales its throw (the rover is drawn larger than life on the map).
 */
function headlight(ctx: CanvasRenderingContext2D, P: Lamp, alpha: number, nose: number, sweep: number) {
  const tip = P(nose, 0, 0.02);
  const c = Math.cos(sweep);
  const s = Math.sin(sweep);
  const G = (fx: number, fy: number) => P(nose + c * fx - s * fy, s * fx + c * fy, 0.02);
  const reach = G(2.6, 0);
  if (!tip || !reach) return;
  const radius = Math.hypot(reach.x - tip.x, reach.y - tip.y);
  if (radius < 2) return;
  const g = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, radius);
  g.addColorStop(0, ink("amber", 0.085 * alpha));
  g.addColorStop(0.35, ink("amber", 0.05 * alpha));
  g.addColorStop(0.7, ink("amber", 0.016 * alpha));
  g.addColorStop(1, ink("amber", 0));
  ctx.fillStyle = g;
  for (const spread of [0.16, 0.3, 0.46, 0.64]) {
    if (!polyline(ctx, [tip, G(2.8, -2.8 * spread), G(2.8, 2.8 * spread)], true)) continue;
    ctx.fill();
  }
}

/** A box in the rover's own frame: x forward, y left, z up. */
type Part = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };

/**
 * The rover's parts, in ground units before scaling: a long body, a cab block standing apart at the
 * front, four wheels standing clear of the body, then the mast at the back (drawn as a line and a dot).
 */
const BODY: Part = { x0: -0.3, x1: 0.12, y0: -0.135, y1: 0.135, z0: 0.07, z1: 0.17 };
const CAB: Part = { x0: 0.15, x1: 0.3, y0: -0.115, y1: 0.115, z0: 0.07, z1: 0.25 };
const WHEELS: readonly Part[] = [-0.19, 0.19].flatMap((x) => [
  { x0: x - 0.065, x1: x + 0.065, y0: 0.16, y1: 0.21, z0: 0, z1: 0.12 },
  { x0: x - 0.065, x1: x + 0.065, y0: -0.21, y1: -0.16, z0: 0, z1: 0.12 },
]);
const PARTS: readonly Part[] = [...WHEELS, BODY, CAB];
const MAST = { x: -0.24, y: 0.075, z0: 0.17, z1: 0.52, lean: -0.03 };

/** Screen length the rover's body keeps at least, CSS px (the map is drawn from high above). */
const ROVER_PX = { desktop: 30, phone: 24 } as const;
/** The height the rover's sides keep on screen as the camera looks straight down (a three-quarter plan). */
const OBLIQUE = 0.62;

/**
 * Draws one box with its faces in painter's order: the sides whose foot lies higher on screen (farther)
 * first, then the nearer sides, then the top. Each face is filled with the page colour and stroked, so
 * the nearer faces hide the farther ones as solid line drawing does.
 */
function box(ctx: CanvasRenderingContext2D, P: Lamp, b: Part) {
  const xy: [number, number][] = [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x1, b.y1],
    [b.x0, b.y1],
  ];
  const foot = xy.map(([x, y]) => P(x, y, b.z0));
  const top = xy.map(([x, y]) => P(x, y, b.z1));
  if (foot.some((v) => !v) || top.some((v) => !v)) return;
  const sides = [0, 1, 2, 3]
    .map((i) => ({ i, y: (foot[i]!.y + foot[(i + 1) % 4]!.y) / 2 }))
    .sort((a, c) => a.y - c.y);
  for (const { i } of sides) {
    const j = (i + 1) % 4;
    if (!polyline(ctx, [foot[i]!, foot[j]!, top[j]!, top[i]!], true)) continue;
    ctx.fill();
    ctx.stroke();
  }
  if (polyline(ctx, top, true)) {
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * The rover, a small field vehicle in 1.25 px line: a long body, a cab block apart at the front, four
 * wheels clear of the body, and a mast at the back with a dot at its head. One drawing from the hero's
 * low three-quarter view to the map: as the camera looks down, the sides keep a little height on screen
 * (OBLIQUE), so the map shows the same vehicle in a three-quarter plan rather than a flat outline, and
 * it never shrinks below ROVER_PX. Live: two amber lamps and the light on the ground ahead, which
 * breathes a little and sweeps slowly while the page rests. Not live (the replay): lamps muted, no
 * light. Drawn by the stage after all layers.
 */
export function drawRover(ctx: CanvasRenderingContext2D, f: Frame) {
  const r = f.rover;
  if (r.alpha <= 0.01) return;
  const c = Math.cos(r.ang);
  const s = Math.sin(r.ang);
  const centre = f.project(r.x, r.y, r.lift);
  if (!centre) return;
  const want = f.viewport.phone ? ROVER_PX.phone : ROVER_PX.desktop;
  const sc = Math.max(1, want / (0.6 * centre.k));
  // How much height the sides lack on screen as the camera looks down, made up by a screen-up shift.
  const cp = Math.cos(f.cam.pitch);
  const extra = Math.max(0, OBLIQUE - Math.max(0, cp)) * centre.k;
  const P: Lamp = (fx, fy, z) => {
    const p = f.project(r.x + (c * fx - s * fy) * sc, r.y + (s * fx + c * fy) * sc, (z * sc) + r.lift);
    if (!p) return null;
    return { x: p.x, y: p.y - z * sc * extra, k: p.k };
  };

  const lit = r.live && r.alpha > 0.5 && r.lift < 0.05;
  if (lit) {
    // A slow sweep and a faint breath in the lamps' light; still under reduced motion.
    const t = f.t;
    const sweep = 0.06 * Math.sin(t * 0.31) + 0.025 * Math.sin(t * 0.83 + 1.3);
    const breath = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.3 + 0.7);
    const L: Lamp = (fx, fy, z) => f.project(r.x + c * fx - s * fy, r.y + s * fx + c * fy, z);
    headlight(ctx, L, r.alpha * breath, CAB.x1 * sc, sweep);
  }

  // At low alpha (no auditor in the run) the rover is a grey outline: muted ink, no lamps.
  const ghost = r.alpha < 0.5;
  ctx.globalAlpha = ghost ? Math.min(1, r.alpha / 0.3) : r.alpha;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = ghost ? ink("muted") : ink("fg", 0.95);
  ctx.fillStyle = ink("bg");
  ctx.lineWidth = 1.25;

  // Parts far to near (by the screen height of each one's foot), then the mast over them.
  const order = PARTS.map((b) => ({ b, y: P((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 0)?.y ?? 0 })).sort((a, b) => a.y - b.y);
  for (const { b } of order) box(ctx, P, b);

  ctx.lineWidth = 1;
  const mastFoot = P(MAST.x, MAST.y, MAST.z0);
  const mastHead = P(MAST.x + MAST.lean, MAST.y, MAST.z1);
  if (polyline(ctx, [mastFoot, mastHead])) ctx.stroke();
  if (mastHead) {
    ctx.beginPath();
    ctx.arc(mastHead.x, mastHead.y, 1.6, 0, Math.PI * 2);
    ctx.fillStyle = ghost ? ink("muted") : ink("fg", 0.95);
    ctx.fill();
  }

  // Two lamps on the cab's front.
  if (!ghost) {
    ctx.fillStyle = r.live ? ink("amber") : ink("muted");
    for (const ly of [-0.07, 0.07]) {
      const l = P(CAB.x1, ly, 0.17);
      if (!l) continue;
      ctx.beginPath();
      ctx.arc(l.x, l.y, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
