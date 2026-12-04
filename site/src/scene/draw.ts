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

/** A token colour with alpha, for canvas fillStyle/strokeStyle. */
export function ink(name: TokenName, alpha = 1) {
  const [r, g, b] = channels(name);
  return `rgba(${r},${g},${b},${clamp(alpha).toFixed(3)})`;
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
function polyline(ctx: CanvasRenderingContext2D, pts: (Projected | null)[], close = false) {
  if (pts.some((v) => !v)) return false;
  ctx.beginPath();
  pts.forEach((v, i) => (i ? ctx.lineTo(v!.x, v!.y) : ctx.moveTo(v!.x, v!.y)));
  if (close) ctx.closePath();
  return true;
}

/**
 * The headlights: the only gradient on the page, a light rather than a halo. A fan of light on the
 * ground ahead, fading with distance (a radial falloff from the lamps) and toward its sides (four
 * nested wedges, each a quarter of the light), so it has no edge anywhere.
 */
function headlight(ctx: CanvasRenderingContext2D, P: (x: number, y: number, z: number) => Projected | null, alpha: number) {
  const tip = P(0.27, 0, 0.02);
  const reach = P(2.6, 0, 0.02);
  if (!tip || !reach) return;
  const radius = Math.hypot(reach.x - tip.x, reach.y - tip.y);
  if (radius < 2) return;
  const g = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, radius);
  g.addColorStop(0, ink("amber", 0.075 * alpha));
  g.addColorStop(0.35, ink("amber", 0.045 * alpha));
  g.addColorStop(0.7, ink("amber", 0.014 * alpha));
  g.addColorStop(1, ink("amber", 0));
  ctx.fillStyle = g;
  for (const spread of [0.16, 0.3, 0.46, 0.64]) {
    const a = P(0.27 + 2.8, -2.8 * spread, 0.02);
    const b = P(0.27 + 2.8, 2.8 * spread, 0.02);
    if (!polyline(ctx, [tip, a, b], true)) continue;
    ctx.fill();
  }
}

/**
 * The rover, a small field vehicle in 1.25 px line: a low hull with a cab at the front, four wheels
 * as short strokes outside it, and a mast at the back with a crossbar, so it reads as a vehicle from
 * above and from the side. Live: two amber headlamps and the light on the ground ahead. Not live
 * (the replay): lamps muted, no light. Drawn by the stage after all layers.
 */
export function drawRover(ctx: CanvasRenderingContext2D, f: Frame) {
  const r = f.rover;
  if (r.alpha <= 0.01) return;
  const c = Math.cos(r.ang);
  const s = Math.sin(r.ang);
  const P = (fx: number, fy: number, z: number) => f.project(r.x + c * fx - s * fy, r.y + s * fx + c * fy, z + r.lift);

  const lit = r.live && r.alpha > 0.5 && r.lift < 0.05;
  if (lit) headlight(ctx, P, r.alpha);

  // At low alpha (no auditor in the run) the rover is a grey outline: muted ink, no lamps.
  const ghost = r.alpha < 0.5;
  const line = ghost ? ink("muted") : ink("fg", 0.95);
  ctx.globalAlpha = ghost ? Math.min(1, r.alpha / 0.3) : r.alpha;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = line;
  ctx.lineWidth = 1.25;

  // Wheels first, so the hull's fill tucks their inner ends under it.
  const k = P(0, 0, 0)?.k ?? 20;
  for (const wx of [-0.17, 0.15]) {
    for (const wy of [-0.2, 0.2]) {
      if (!polyline(ctx, [P(wx - 0.075, wy, 0.03), P(wx + 0.075, wy, 0.03)])) continue;
      ctx.lineWidth = clamp(k * 0.05, 1.5, 2.6);
      ctx.stroke();
    }
  }
  ctx.lineWidth = 1.25;

  // The hull: sides from the foot to the deck, then the deck, then the cab on its front third.
  const hull: [number, number][] = [
    [0.27, -0.14],
    [0.27, 0.14],
    [-0.27, 0.14],
    [-0.27, -0.14],
  ];
  const foot = hull.map(([x, y]) => P(x, y, 0.05));
  const deck = hull.map(([x, y]) => P(x, y, 0.15));
  if (foot.some((v) => !v) || deck.some((v) => !v)) {
    ctx.globalAlpha = 1;
    return;
  }
  for (let i = 0; i < 4; i++) {
    if (!polyline(ctx, [foot[i]!, foot[(i + 1) % 4]!, deck[(i + 1) % 4]!, deck[i]!], true)) continue;
    ctx.fillStyle = ink("bg");
    ctx.fill();
    ctx.stroke();
  }
  if (polyline(ctx, deck, true)) {
    ctx.fillStyle = ink("bg");
    ctx.fill();
    ctx.stroke();
  }
  const cab: [number, number][] = [
    [0.25, -0.11],
    [0.25, 0.11],
    [0.06, 0.11],
    [0.06, -0.11],
  ];
  const cabLow = cab.map(([x, y]) => P(x, y, 0.15));
  const cabTop = cab.map(([x, y]) => P(x - 0.02, y * 0.9, 0.25));
  for (let i = 0; i < 4; i++) {
    if (!polyline(ctx, [cabLow[i]!, cabLow[(i + 1) % 4]!, cabTop[(i + 1) % 4]!, cabTop[i]!], true)) continue;
    ctx.fillStyle = ink("bg");
    ctx.fill();
    ctx.stroke();
  }
  if (polyline(ctx, cabTop, true)) {
    ctx.fillStyle = ink("bg");
    ctx.fill();
    ctx.stroke();
  }

  // The mast at the back, leaning a little aft, with a crossbar at its head.
  ctx.lineWidth = 1;
  if (polyline(ctx, [P(-0.17, 0.06, 0.15), P(-0.2, 0.06, 0.52)])) ctx.stroke();
  if (polyline(ctx, [P(-0.2, -0.02, 0.52), P(-0.2, 0.14, 0.52)])) ctx.stroke();

  // Two lamps on the cab's front.
  if (!ghost) {
    ctx.fillStyle = r.live ? ink("amber") : ink("muted");
    for (const ly of [-0.08, 0.08]) {
      const l = P(0.27, ly, 0.1);
      if (!l) continue;
      ctx.beginPath();
      ctx.arc(l.x, l.y, clamp(l.k * 0.022, 1, 1.8), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
