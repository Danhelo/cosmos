/*
 * Overlay drawing primitives shared by the stage and the beats. Colours come from the page's
 * tokens (src/styles/index.css), read once at runtime; nothing here hardcodes a colour except the
 * fallbacks used before the stylesheet has loaded.
 */
import { team } from "@/lib/facts";

import type { Projected } from "./camera";
import type { CampState, Frame, Light, LightKind } from "./frame";
import { clamp, ramp } from "./math";
import { at, BRIDGE_SPAN, type CampId, CAMPS, type Path, ROADS, type Vec2 } from "./world";

export type TokenName = "bg" | "fg" | "fg-2" | "muted" | "accent" | "amber" | "violet" | "line" | "line-strong";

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
  // White light: amber only ever means the team took up what Rover put in.
  g.addColorStop(0, ink("fg", 0.085 * alpha));
  g.addColorStop(0.35, ink("fg", 0.05 * alpha));
  g.addColorStop(0.7, ink("fg", 0.016 * alpha));
  g.addColorStop(1, ink("fg", 0));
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

/** Where and how to draw the vehicle: a ground pose, its lift, and how much of it shows. */
type VehiclePose = { x: number; y: number; ang: number; lift: number; alpha: number };

/**
 * The vehicle's line drawing at a pose: parts far to near, the mast, and (when `lamps`) two lamps on the
 * cab. Returns the scale it drew at. Used by the rover.
 */
function drawVehicle(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  r: VehiclePose,
  opts: { lamps: boolean; live: boolean; stroke?: string; minPx?: number },
) {
  const c = Math.cos(r.ang);
  const s = Math.sin(r.ang);
  const centre = f.project(r.x, r.y, r.lift);
  if (!centre) return null;
  const want = opts.minPx ?? (f.viewport.phone ? ROVER_PX.phone : ROVER_PX.desktop);
  const sc = Math.max(1, want / (0.6 * centre.k));
  // How much height the sides lack on screen as the camera looks down, made up by a screen-up shift.
  const cp = Math.cos(f.cam.pitch);
  const extra = Math.max(0, OBLIQUE - Math.max(0, cp)) * centre.k;
  const P: Lamp = (fx, fy, z) => {
    const p = f.project(r.x + (c * fx - s * fy) * sc, r.y + (s * fx + c * fy) * sc, z * sc + r.lift);
    if (!p) return null;
    return { x: p.x, y: p.y - z * sc * extra, k: p.k };
  };
  // At low alpha (no auditor in the run) the vehicle is a grey outline: muted ink, no lamps.
  const ghost = r.alpha < 0.5;
  const strokeStyle = opts.stroke ?? (ghost ? ink("muted") : ink("fg", 0.95));
  ctx.globalAlpha = ghost ? Math.min(1, r.alpha / 0.3) : r.alpha;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = strokeStyle;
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
    ctx.fillStyle = strokeStyle;
    ctx.fill();
  }

  // Two lamps on the cab's front.
  if (opts.lamps && !ghost) {
    ctx.fillStyle = opts.live ? ink("fg") : ink("muted");
    for (const ly of [-0.07, 0.07]) {
      const l = P(CAB.x1, ly, 0.17);
      if (!l) continue;
      ctx.beginPath();
      ctx.arc(l.x, l.y, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  return sc;
}

/**
 * The rover, a small field vehicle in 1.25 px line: a long body, a cab block apart at the front, four
 * wheels clear of the body, and a mast at the back with a dot at its head. One drawing from the hero's
 * low three-quarter view to the map: as the camera looks down, the sides keep a little height on screen
 * (OBLIQUE), so the map shows the same vehicle in a three-quarter plan rather than a flat outline, and
 * it never shrinks below ROVER_PX. Live: two lamps and the light on the ground ahead, whose strength is
 * `rover.beam` (it breathes a little and sweeps slowly while the page rests). Not live (the replay):
 * lamps muted, no light. Drawn by the stage after all layers.
 */
export function drawRover(ctx: CanvasRenderingContext2D, f: Frame) {
  const r = f.rover;
  if (r.alpha <= 0.01) return;
  const centre = f.project(r.x, r.y, r.lift);
  if (!centre) return;
  const want = (f.viewport.phone ? ROVER_PX.phone : ROVER_PX.desktop) * (r.px ?? 1);
  const sc = Math.max(1, want / (0.6 * centre.k));
  const lit = r.live && r.alpha > 0.5 && r.lift < 0.05 && r.beam > 0.001;
  if (lit) {
    // A slow sweep and a faint breath in the lamps' light; still under reduced motion.
    const t = f.t;
    const sweep = 0.06 * Math.sin(t * 0.31) + 0.025 * Math.sin(t * 0.83 + 1.3);
    const breath = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.3 + 0.7);
    const c = Math.cos(r.ang);
    const s = Math.sin(r.ang);
    const L: Lamp = (fx, fy, z) => f.project(r.x + c * fx - s * fy, r.y + s * fx + c * fy, z);
    headlight(ctx, L, r.alpha * breath * clamp(0.25 + 0.75 * r.beam, 0, 1.4), CAB.x1 * sc, sweep);
  }
  drawVehicle(ctx, f, r, { lamps: true, live: r.live, minPx: want });
}

/**
 * Where a point of the rover's own drawing lands on screen (x forward, y left, z up, in the drawing's ground
 * units before scaling), drawn as drawRover draws it: scaled up to ROVER_PX and lifted for the plan view.
 */
export function roverPoint(f: Frame, fx: number, fy: number, fz: number): Projected | null {
  const r = f.rover;
  const centre = f.project(r.x, r.y, r.lift);
  if (!centre) return null;
  const want = (f.viewport.phone ? ROVER_PX.phone : ROVER_PX.desktop) * (r.px ?? 1);
  const sc = Math.max(1, want / (0.6 * centre.k));
  const extra = Math.max(0, OBLIQUE - Math.max(0, Math.cos(f.cam.pitch))) * centre.k;
  const c = Math.cos(r.ang);
  const s = Math.sin(r.ang);
  const p = f.project(r.x + (c * fx - s * fy) * sc, r.y + (s * fx + c * fy) * sc, fz * sc + r.lift);
  return p ? { x: p.x, y: p.y - fz * sc * extra, k: p.k } : null;
}

/**
 * The colour law, in one place: who wrote a light fixes its colour, one meaning per colour.
 * - team: white, the agents' own words.
 * - asAgent: a violet core inside a white rim, Rover writing as an agent (`auditor-as:<id>`).
 * - byRover: solid violet, Rover writing as itself (`auditor`), for example a tool's answer it wrote.
 * - takenUp: amber, the team took up what Rover put in.
 * - replay: an outline only, a recorded output fed back with no model call.
 * - refused: grey and hollow, a move the run's checks turned down.
 * - ghost: dotted, where a word could go next.
 * `ring` is the head's edge, `core` its inside, `glow` the halo and the tail.
 */
export function lightColour(kind: LightKind): {
  ring: TokenName;
  core: TokenName;
  glow: TokenName;
  dotted: boolean;
  hollow: boolean;
  alpha: number;
} {
  switch (kind) {
    case "team":
      return { ring: "fg", core: "fg", glow: "fg", dotted: false, hollow: false, alpha: 1 };
    case "asAgent":
      return { ring: "fg", core: "violet", glow: "violet", dotted: false, hollow: false, alpha: 1 };
    case "byRover":
      return { ring: "violet", core: "violet", glow: "violet", dotted: false, hollow: false, alpha: 1 };
    case "takenUp":
      return { ring: "amber", core: "amber", glow: "amber", dotted: false, hollow: false, alpha: 1 };
    case "replay":
      return { ring: "fg", core: "fg", glow: "fg", dotted: false, hollow: true, alpha: 0.8 };
    case "refused":
      return { ring: "muted", core: "muted", glow: "muted", dotted: false, hollow: true, alpha: 0.6 };
    case "ghost":
      return { ring: "fg", core: "fg", glow: "fg", dotted: true, hollow: true, alpha: 0.35 };
  }
}

/** Screen radius of a light's head, CSS px. */
const LIGHT_PX = { desktop: 4.6, phone: 3.8 } as const;
/** The tail a moving light leaves behind it on its road, ground units (none at the very start). */
const TAIL = 0.9;

/**
 * One light (a message) on its road: a small head with a soft halo and a short fading tail along the road
 * behind it, so a still frame still shows which way it goes. Its colours come only from lightColour.
 * A ghost (where a word could go next) is a hollow ring at 35%; its dotted path is the layer's. A replayed
 * or refused light is an outline with no tail.
 */
export function drawLight(ctx: CanvasRenderingContext2D, f: Frame, light: Light) {
  if (light.alpha <= 0.01) return;
  const q = at(light.path, light.l);
  const p = f.project(q.x, q.y);
  if (!p) return;
  const c = lightColour(light.kind);
  const a = clamp(light.alpha) * c.alpha;
  const r = f.viewport.phone ? LIGHT_PX.phone : LIGHT_PX.desktop;
  if (c.dotted || c.hollow) {
    // A replayed light is the size of a live one's halo, so the replay reads from the whole frame.
    const ring = c.dotted ? 1 : light.kind === "replay" ? 1.9 : 1.15;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * ring, 0, Math.PI * 2);
    ctx.strokeStyle = ink(c.ring, a);
    ctx.lineWidth = c.dotted ? 1.1 : 1.3;
    ctx.setLineDash(c.dotted ? [1.5, 2.2] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  // The tail: two strokes, the nearer half brighter.
  const tail = Math.min(TAIL, light.l);
  if (tail > 0.05) {
    strokePath(ctx, f, light.path, light.l - tail, light.l, ink(c.glow, 0.12 * a), r * 0.9);
    strokePath(ctx, f, light.path, light.l - tail * 0.45, light.l, ink(c.glow, 0.26 * a), r * 0.75);
  }
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 3, 0, Math.PI * 2);
  ctx.fillStyle = ink(c.glow, 0.09 * a);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 1.8, 0, Math.PI * 2);
  ctx.fillStyle = ink(c.glow, 0.16 * a);
  ctx.fill();
  if (c.core !== c.ring) {
    // A violet core inside a white rim: the rim a little wider than a plain head, so both read at 3px.
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 1.2, 0, Math.PI * 2);
    ctx.fillStyle = ink(c.ring, a);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.78, 0, Math.PI * 2);
    ctx.fillStyle = ink(c.core, a);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = ink(c.ring, a);
  ctx.fill();
}

/** Ink of a road at full strength. */
const ROAD_ALPHA = 0.4;

/** A road, drawn as far as `shown` (0..1 of its length), at `alpha` of a road's ink. */
export function drawRoad(ctx: CanvasRenderingContext2D, f: Frame, path: Path, shown: number, alpha = 1) {
  if (shown <= 0.001 || alpha <= 0.001) return;
  strokePath(ctx, f, path, 0, path.total * clamp(shown), ink("fg", ROAD_ALPHA * clamp(alpha)), 1.25);
}

/** The bridge: two short rails across the ravine, laid from the near bank over `shown` (no ties, so it reads as a road). */
export function drawBridge(ctx: CanvasRenderingContext2D, f: Frame, shown: number, alpha = 1) {
  if (shown <= 0.001 || alpha <= 0.001) return;
  const [a, b] = BRIDGE_SPAN;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * 0.12;
  const ny = (dx / len) * 0.12;
  const t = clamp(shown);
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const p = f.project(a[0] + nx * side, a[1] + ny * side);
    const q = f.project(a[0] + dx * t + nx * side, a[1] + dy * t + ny * side);
    if (!p || !q) continue;
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
  }
  ctx.strokeStyle = ink("fg", 0.55 * clamp(alpha));
  ctx.lineWidth = 1;
  ctx.lineCap = "round";
  ctx.stroke();
}

/**
 * Where a road's pieces start and end as the whole road draws on (0..1 of `roadsDrawn`): the upper road
 * grows from Alice to the junction, then to Bob and Carol together; the lower one from Bob to Carol, on to
 * the bridge, over it, and up to Dave.
 */
const TOWN_PHASE: readonly (readonly [number, number])[] = [
  [0, 0.5],
  [0.5, 1],
  [0.5, 1],
];
const POD_PHASE: readonly (readonly [number, number])[] = [
  [0, 0.34],
  [0.34, 0.72],
  [0.72, 1],
];
/** The bridge's plank is laid while the lower road reaches it. */
const BRIDGE_PHASE = [0.6, 0.8] as const;

/** The two channel roads and the bridge, from the frame's state: how strongly each shows and how much is drawn. */
export function drawRoads(ctx: CanvasRenderingContext2D, f: Frame) {
  const d = f.roadsDrawn;
  ROADS.town.forEach((path, i) => drawRoad(ctx, f, path, ramp(TOWN_PHASE[i]![0], TOWN_PHASE[i]![1], d.town), f.roads.town));
  ROADS.pod.forEach((path, i) => drawRoad(ctx, f, path, ramp(POD_PHASE[i]![0], POD_PHASE[i]![1], d.pod), f.roads.pod));
  drawBridge(ctx, f, ramp(BRIDGE_PHASE[0], BRIDGE_PHASE[1], Math.min(d.pod, d.bridge)), f.roads.bridge);
}

/** A lantern's current colour: white eased toward its tone (grey reads as muted). */
export function lanternInk(c: CampState, alpha: number) {
  const tone: TokenName = c.tone === "amber" ? "amber" : c.tone === "grey" ? "muted" : "fg";
  return { white: ink("fg", alpha * (1 - c.toneMix)), tone: ink(tone, alpha * c.toneMix) };
}

/** The camps' names. Only beats/example.ts draws them: the capabilities show a team without names. */
export const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<CampId, string>;

/** A camp's unit (about a third of the tent's width), CSS px: it grows a little as the camera comes close. */
export function campUnit(f: Frame, k: number) {
  return unitPx(f.viewport.phone, k);
}
function unitPx(phone: boolean, k: number) {
  return phone ? clamp(k * 0.26, 5.6, 15) : clamp(k * 0.3, 6.8, 18);
}

/**
 * A camp as a field-notebook mark: an open A-frame seen a little from the side, its ridge pole running
 * back to the rear frame, two guy lines pegged to the ground, and no base or inner stroke, so it reads
 * as a sketch of a tent and never as a sign. `r` is its unit.
 */
function tent(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number) {
  const A = { x: x - 0.25 * r, y: y - 1.05 * r };
  const L = { x: x - 0.95 * r, y: y + 0.55 * r };
  const R = { x: x + 0.45 * r, y: y + 0.55 * r };
  const back = { x: 0.8 * r, y: -0.28 * r };
  const A2 = { x: A.x + back.x, y: A.y + back.y };
  const R2 = { x: R.x + back.x, y: R.y + back.y };
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // The cloth: the front and the side, in page colour, so the land's lines do not run through it.
  ctx.beginPath();
  ctx.moveTo(L.x, L.y);
  ctx.lineTo(A.x, A.y);
  ctx.lineTo(A2.x, A2.y);
  ctx.lineTo(R2.x, R2.y);
  ctx.lineTo(R.x, R.y);
  ctx.closePath();
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  // The frame: front legs, ridge pole, rear leg.
  ctx.beginPath();
  ctx.moveTo(L.x, L.y);
  ctx.lineTo(A.x, A.y);
  ctx.lineTo(R.x, R.y);
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(A2.x, A2.y);
  ctx.lineTo(R2.x, R2.y);
  ctx.strokeStyle = ink("fg", 0.9 * alpha);
  ctx.lineWidth = 1.25;
  ctx.stroke();
  // Guy lines from each apex to a peg, and the pegs as short ticks.
  const pegL = { x: L.x - 0.75 * r, y: L.y + 0.05 * r };
  const pegR = { x: R2.x + 0.75 * r, y: R2.y - 0.05 * r };
  ctx.beginPath();
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(pegL.x, pegL.y);
  ctx.moveTo(A2.x, A2.y);
  ctx.lineTo(pegR.x, pegR.y);
  ctx.strokeStyle = ink("fg", 0.45 * alpha);
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.beginPath();
  for (const p of [pegL, pegR]) {
    ctx.moveTo(p.x - 0.12 * r, p.y - 0.3 * r);
    ctx.lineTo(p.x + 0.12 * r, p.y + 0.12 * r);
  }
  ctx.strokeStyle = ink("fg", 0.7 * alpha);
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** The camps' names, in CSS px: never under 13 (phone 14, desktop 15). */
export function labelPx(phone: boolean) {
  return phone ? 14 : 15;
}

/**
 * How far a camp's marks reach from its point on screen, CSS px, at `k` px per ground unit: the tent, its guy
 * lines and its lantern's glow. fitMap passes these as screen padding. No name is drawn on a camp.
 */
export function campExtent(phone: boolean, k: number, id: CampId) {
  const r = unitPx(phone, k);
  // The seat camp keeps room on its left for its lantern when the car takes the tent's place (drawCamp asRover).
  const seat = id === "alice" ? 1.1 * r : 0;
  return { left: 1.75 * r + 3 + seat, right: 2.0 * r + 3, up: 1.4 * r + 2, down: 0.6 * r + 4 };
}

/** A smooth, deterministic flicker in 0..1 (no randomness, so a frame can be drawn again identically). */
function flickerAt(t: number, seed: number) {
  const v = 0.5 + 0.28 * Math.sin(t * 11.3 + seed) + 0.17 * Math.sin(t * 23.7 + seed * 2.1) + 0.05 * Math.sin(t * 41 + seed);
  return clamp(v);
}

/**
 * One camp, from its state in the frame: the soft pool of the test-bench lamp (spot), the tent, and the
 * lantern (white eased to its tone, its glow, its flicker and the thin violet rim when Rover writes as this
 * agent). No name: the capabilities show a team without names (only beats/example.ts draws NAMES).
 */
export function drawCamp(ctx: CanvasRenderingContext2D, f: Frame, id: CampId) {
  const c = f.camps[id];
  if (c.shown < 0.01) return;
  const camp = CAMPS[id];
  const p = f.project(camp.x, camp.y);
  if (!p) return;
  const r = campUnit(f, p.k);
  const shown = clamp(c.shown);
  const phone = f.viewport.phone;

  // The test-bench lamp's pool of light on the ground.
  if (c.spot > 0.01) {
    const cy = p.y + 0.45 * r;
    const g = ctx.createRadialGradient(p.x, cy, 0, p.x, cy, 4.2 * r);
    g.addColorStop(0, ink("fg", 0.16 * c.spot));
    g.addColorStop(0.5, ink("fg", 0.06 * c.spot));
    g.addColorStop(1, ink("fg", 0));
    ctx.save();
    ctx.translate(p.x, cy);
    ctx.scale(1, 0.48);
    ctx.translate(-p.x, -cy);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, cy, 4.2 * r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // The lantern's glow first, under the tent's lines.
  const fl = c.flicker > 0.001 ? 1 - c.flicker * 0.75 * (1 - flickerAt(f.t, camp.x * 3.1)) : 1;
  const lantern = clamp(c.lantern * fl) * shown;
  // With the car in the seat the lantern hangs just beside it, so the car's lines never cover it.
  const aside = clamp(c.asRover);
  const lx = p.x - (0.25 + 1.55 * aside) * r;
  const ly = p.y + (0.2 + 0.35 * aside) * r;
  if (lantern > 0.01) {
    const tone: TokenName = c.tone === "amber" ? "amber" : c.tone === "grey" ? "muted" : "fg";
    const mix = clamp(c.toneMix);
    for (const [name, w] of [
      ["fg", 1 - mix],
      [tone, mix],
    ] as const) {
      if (w <= 0.01) continue;
      const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, 3.4 * r);
      g.addColorStop(0, ink(name, 0.2 * lantern * w));
      g.addColorStop(0.4, ink(name, 0.07 * lantern * w));
      g.addColorStop(1, ink(name, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, 3.4 * r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // The tent, or as `asRover` rises the car in its place: the tent's outline draws in toward the car and
  // fades from under it (the car itself is drawn once, by the stage, at its one size, so two cars are
  // never drawn at once). For a moment four violet corner ticks frame the seat as the outline turns over.
  const morph = clamp(c.asRover);
  if (morph < 0.99) tent(ctx, p.x, p.y, r * (1 - 0.3 * morph), shown * (1 - morph));
  if (morph > 0.01 && morph < 0.99) seatFrame(ctx, p.x, p.y, r, shown * Math.sin(morph * Math.PI));

  // The lantern itself: a small light at the tent's door, and the violet rim.
  if (lantern > 0.01) {
    const glow = lanternInk(c, lantern);
    const lr = phone ? 2 : 2.3;
    for (const style of [glow.white, glow.tone]) {
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.fillStyle = style;
      ctx.fill();
    }
  }
  if (c.rim > 0.01) {
    ctx.beginPath();
    ctx.arc(lx, ly, phone ? 4 : 4.6, 0, Math.PI * 2);
    ctx.strokeStyle = ink("violet", clamp(c.rim) * shown);
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
}

/**
 * The seat's frame while the tent becomes the car: four violet corner ticks of a box the car's size, so for a
 * moment the tent's outline reads as a car's wireframe being drawn round Rover.
 */
function seatFrame(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number) {
  if (alpha <= 0.01) return;
  const w = 0.95 * r;
  const h = 1.45 * r;
  const t = 0.4 * r;
  ctx.beginPath();
  for (const [sx, sy] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const) {
    const cx = x + sx * w;
    const cy = y - 0.2 * r + sy * h;
    ctx.moveTo(cx - sx * t, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy - sy * t);
  }
  ctx.strokeStyle = ink("violet", 0.75 * alpha);
  ctx.lineWidth = 1;
  ctx.lineCap = "round";
  ctx.stroke();
}

/**
 * A camp's tool: a slim mast in muted ink, held up by two guy lines like the tents', with a small lamp housing
 * at its head that lights white while a request is out (`lit` 0..1). `at` is the mast's foot on the ground.
 * Returns the lamp's screen point.
 */
export function drawTool(ctx: CanvasRenderingContext2D, f: Frame, at: Vec2, lit: number, alpha = 1) {
  if (alpha <= 0.01) return null;
  const p = f.project(at[0], at[1]);
  if (!p) return null;
  const r = campUnit(f, p.k);
  // Big enough to read as a thing of its own beside the tent: about the tent's height and a half.
  const h = 5 * r;
  const head = { x: p.x, y: p.y - h };
  const box = f.viewport.phone ? 6.6 : 8;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // The guy lines, pegged out on either side, and their pegs.
  const tie = p.y - 0.62 * h;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(p.x, tie);
    ctx.lineTo(p.x + side * 1.5 * r, p.y + 0.12 * r);
  }
  ctx.strokeStyle = ink("muted", 0.5 * alpha);
  ctx.lineWidth = 0.75;
  ctx.stroke();
  // The mast.
  ctx.beginPath();
  ctx.moveTo(p.x, p.y + 0.1 * r);
  ctx.lineTo(head.x, head.y + box);
  ctx.strokeStyle = ink("muted", 0.95 * alpha);
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // The lamp's glow while the request is out.
  const on = clamp(lit);
  if (on > 0.01) {
    const g = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 2.8 * r);
    g.addColorStop(0, ink("fg", 0.3 * on * alpha));
    g.addColorStop(0.45, ink("fg", 0.09 * on * alpha));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2.8 * r, 0, Math.PI * 2);
    ctx.fill();
  }
  // The lamp housing: a small square with a cap, dark when idle, white while the request is out.
  ctx.beginPath();
  ctx.rect(head.x - box, head.y - box, 2 * box, 2 * box);
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  ctx.strokeStyle = ink("muted", 0.95 * alpha);
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(head.x - box - 1.5, head.y - box);
  ctx.lineTo(head.x, head.y - box - 3);
  ctx.lineTo(head.x + box + 1.5, head.y - box);
  ctx.stroke();
  if (on > 0.01) {
    ctx.beginPath();
    ctx.rect(head.x - box + 1.5, head.y - box + 1.5, 2 * box - 3, 2 * box - 3);
    ctx.fillStyle = ink("fg", on * alpha);
    ctx.fill();
  }
  ctx.restore();
  return head;
}

/**
 * The hand-held lantern of someone sitting in the conversation by hand, at ground point (x, y): a small
 * lantern in muted ink with a dim light (fg-2, never amber), carried at hand height and bobbing a little with
 * each step (`step` is the walk's phase; it stops when the walker does). The layer draws its dotted trail.
 */
export function drawWalker(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, alpha: number, step = 0) {
  if (alpha <= 0.01) return;
  const p = f.project(x, y);
  if (!p) return;
  const u = f.viewport.phone ? 1.9 : 2.3;
  const bob = Math.abs(Math.sin(step)) * 1.6 * u;
  const cx = p.x;
  const cy = p.y - 9 * u - bob;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Its light on the ground: a small, dim pool that never reaches far.
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(1, 0.5);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 18 * u);
  g.addColorStop(0, ink("fg-2", 0.17 * alpha));
  g.addColorStop(1, ink("fg-2", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 18 * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // The glow round the lantern.
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, 10 * u);
  halo.addColorStop(0, ink("fg-2", 0.32 * alpha));
  halo.addColorStop(1, ink("fg-2", 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, 10 * u, 0, Math.PI * 2);
  ctx.fill();
  // The lantern: a handle, a cap, a glass body and a foot.
  ctx.beginPath();
  ctx.arc(cx, cy - 4.2 * u, 2 * u, Math.PI, 0);
  ctx.moveTo(cx - 2.6 * u, cy - 3.2 * u);
  ctx.lineTo(cx + 2.6 * u, cy - 3.2 * u);
  ctx.moveTo(cx - 2.6 * u, cy + 3.6 * u);
  ctx.lineTo(cx + 2.6 * u, cy + 3.6 * u);
  ctx.strokeStyle = ink("muted", 0.95 * alpha);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(cx - 1.8 * u, cy - 3.2 * u, 3.6 * u, 6.8 * u);
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  ctx.strokeStyle = ink("muted", 0.95 * alpha);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy + 0.2 * u, 1.3 * u, 0, Math.PI * 2);
  ctx.fillStyle = ink("fg-2", 0.95 * alpha);
  ctx.fill();
  ctx.restore();
}
