/*
 * The tracks layer (unit D). "Rover leaves tracks."
 *
 * Right after the rewind, from the same view above the fork: the rover turns round and drives back up its
 * own tracks to Alice's camp. Where it touched the run the tread has a deep notch: just past the stone on
 * the road it took, where Rover wrote Alice's words (facts.ts records: replace_generation, by
 * auditor-as:alice), and at the fork, where the run was rolled back to (rollback). As the rover passes a
 * notch, the notch brightens and lifts off the ground as one line of the record, in Plex Mono, the strings
 * from facts.ts records: replace_generation, applied, auditor-as:alice (with Rover's violet edge), then
 * rollback, applied. Off to one side, a second, fainter set of tracks belongs to a different run (the
 * release runs, where the rejected record comes from): its tyres stop at a closed gate and back away in a
 * short skid, and that skid lifts into override_tool_result, rejected.
 *
 * On the roads above, three lights are in flight, sorted by who wrote them (the colour law in draw.ts):
 * the team's plain white (agent:carol, from Carol's camp), Rover writing as Alice with a violet core
 * (auditor-as:alice), and Rover's own in solid violet (auditor).
 *
 * Everything here fades out with the copy, before the ways beat starts, so nothing pops at the hand-over.
 *
 * Also shared with the rewind layer: the tyre-track drawing and the marker at the fork (a small flag).
 * Under reduced motion the still is the rest: the rover home, every record lifted, the lights mid-road.
 */
import { authors, records } from "@/lib/facts";

import { FONT, ink } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { clamp, smooth } from "../math";
import { beatById, MOMENTS, tracksL, TRACKS_START_L } from "../story";
import { at, type CampId, FORK_POINT, type Path, route, spline, TRACKS, TRACKS_FORK_L, type Vec2 } from "../world";

const BEAT = beatById("tracks");
const M = MOMENTS.tracks;

/* ---------- shared drawing: tyre tracks, notches, the stone ---------- */

/** Points along `path` from a to b, about every `step` ground units. */
export function sample(path: Path, a: number, b: number, step = 0.08): Vec2[] {
  const out: Vec2[] = [];
  if (b <= a) return out;
  for (let l = a; l < b; l += step) {
    const q = at(path, l);
    out.push([q.x, q.y]);
  }
  const q = at(path, b);
  out.push([q.x, q.y]);
  return out;
}

/** The rover's drawn scale at a point (as draw.ts drawRover: it never shrinks below its screen size). */
function roverScale(f: Frame, x: number, y: number) {
  const p = f.project(x, y);
  if (!p) return 1;
  const want = f.viewport.phone ? 24 : 30;
  return Math.max(1, want / (0.6 * p.k));
}

/** Half the distance between the two tyre lines, ground units: the drawn rover's wheels. */
export function gaugeAt(f: Frame, x: number, y: number) {
  return 0.185 * roverScale(f, x, y);
}

/**
 * Two lines of tyre tracks along a polyline, `gauge` either side of it. Close up they show a tread (short
 * dashes over a faint line); from high above they are two plain hairlines.
 */
export function drawTyres(ctx: CanvasRenderingContext2D, f: Frame, pts: readonly Vec2[], gauge: number, alpha: number) {
  if (pts.length < 2 || alpha <= 0.01) return;
  const mid = pts[Math.floor(pts.length / 2)]!;
  const k = f.project(mid[0], mid[1])?.k ?? 40;
  const close = k > 60;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const x = pts[i]![0] - (dy / len) * gauge * side;
      const y = pts[i]![1] + (dx / len) * gauge * side;
      const p = f.project(x, y);
      if (!p) {
        pen = false;
        continue;
      }
      if (!pen) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
      pen = true;
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.strokeStyle = ink("fg", (close ? 0.16 : 0.34) * alpha);
    ctx.lineWidth = 1;
    ctx.stroke();
    if (close) {
      ctx.setLineDash([1.2, 2.8]);
      ctx.strokeStyle = ink("fg", 0.42 * alpha);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "butt";
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

/** A deep notch cut across both tyre lines at (x, y), heading `ang`: knocked out of the tread, then cut bright. */
function drawNotch(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, ang: number, gauge: number, alpha: number, glow: number) {
  const nx = -Math.sin(ang);
  const ny = Math.cos(ang);
  const w = gauge * 1.45;
  const a = f.project(x - nx * w, y - ny * w);
  const b = f.project(x + nx * w, y + ny * w);
  const c = f.project(x, y);
  if (!a || !b || !c) return;
  if (glow > 0.01) {
    const r = Math.max(14, Math.hypot(b.x - a.x, b.y - a.y) * 0.9);
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
    g.addColorStop(0, ink("fg", 0.22 * glow * alpha));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = ink("bg", 0.9 * alpha);
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = ink("fg", (0.6 + 0.4 * glow) * alpha);
  ctx.lineWidth = 1.6 + glow * 0.6;
  ctx.stroke();
}

/**
 * The marker where the road forks, the point the run went back to: a small flag on a pole planted on its
 * spot, in screen space so it reads the same from low down and from above. No number on it.
 */
export function drawStone(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  if (alpha <= 0.01) return;
  const p = f.project(FORK_POINT[0], FORK_POINT[1]);
  if (!p) return;
  const phone = f.viewport.phone;
  const h = clamp(p.k * 0.35, phone ? 16 : 18, phone ? 20 : 24);
  const x = p.x;
  const y = p.y;
  // The spot on the ground: a small ring where the pole stands.
  ctx.beginPath();
  ctx.ellipse(x, y, 4.2, 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  ctx.strokeStyle = ink("fg", 0.6 * alpha);
  ctx.lineWidth = 1;
  ctx.stroke();
  // The pole.
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - h);
  ctx.strokeStyle = ink("fg", 0.85 * alpha);
  ctx.lineWidth = 1.2;
  ctx.lineCap = "round";
  ctx.stroke();
  // The flag, a pennant off the top of the pole, away from the camps (to the left).
  ctx.beginPath();
  ctx.moveTo(x, y - h);
  ctx.lineTo(x - h * 0.55, y - h * 0.82);
  ctx.lineTo(x, y - h * 0.62);
  ctx.closePath();
  ctx.fillStyle = ink("fg", 0.85 * alpha);
  ctx.fill();
}

/* ---------- this beat ---------- */

/** The notches, on TRACKS: the words Rover wrote as Alice just past the stone, and the rollback at it. */
const NOTCHES: readonly { l: number; rover: boolean }[] = [
  { l: TRACKS_FORK_L + 0.75, rover: true },
  { l: TRACKS_FORK_L - 0.35, rover: false },
];

/** When the rover, driving back, reaches a length along TRACKS (inverts tracksL by bisection; it falls monotonically). */
function passTime(l: number) {
  let lo: number = M.drive[0];
  let hi: number = M.drive[1];
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (tracksL(m) > l) lo = m;
    else hi = m;
  }
  return hi;
}
const LIFT_AT = NOTCHES.map((n) => passTime(n.l));
const LIFT_SPAN = 0.14;

/** The rover's heading when it is home beside Alice's tent (the ways beat starts from it). */
export const TRACKS_HOME = (() => {
  const q = at(TRACKS, 0.05);
  return { x: q.x, y: q.y, ang: q.ang + Math.PI };
})();

/** The record lines each notch lifts into, from facts.ts (never typed here). */
const recordOf = (op: string) => records.find((r) => r.op === op)!;
const AUTHOR_OF = (r: (typeof records)[number]): string | undefined => r.fields.find(([k]) => k === "author")?.[1];
const linesOf = (r: (typeof records)[number]): string[] => {
  const author = AUTHOR_OF(r);
  return author ? [r.op, r.outcome, author] : [r.op, r.outcome];
};

/**
 * One line of the record lifting off the ground at (x, y): a card in Plex Mono with the record's op, outcome
 * and (when Rover wrote as an agent) its author. `dir` -1 lifts it up and 1 down; it stands out to the open
 * side, left of the mark unless the frame's edge or the copy is too close. `tone`: Rover's violet edge for
 * the words it wrote as Alice, muted for the other run's refusal.
 */
function drawRecord(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  x: number,
  y: number,
  lift: number,
  lines: readonly string[],
  tone: "violet" | "fg" | "muted",
  dir: -1 | 1,
  alpha: number,
  prefer: -1 | 1 = -1,
) {
  if (lift <= 0.01 || alpha <= 0.01) return;
  const p = f.project(x, y);
  if (!p) return;
  const e = 1 - (1 - lift) * (1 - lift);
  const phone = f.viewport.phone;
  const px = phone ? 11 : 12.5;
  const lh = phone ? 15 : 17;
  ctx.font = FONT.mono(px);
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const w = Math.ceil(tw) + (phone ? 20 : 24);
  const h = lines.length * lh + (phone ? 12 : 14);
  const a = alpha * smooth(0, 0.5, lift);
  // Which side: the preferred one, unless the card would leave the frame or reach into the copy.
  const q = f.viewport.quiet;
  const leftEdge = !phone && q.w > 1 ? q.x + q.w + 16 : 8;
  const off = 18;
  let side = prefer;
  if (side < 0 && p.x - off - w < leftEdge) side = 1;
  if (side > 0 && p.x + off + w > f.viewport.width - 8) side = -1;
  // On phone the map is small: a card lifting up clears the camp names above it.
  const rise = (phone ? (dir < 0 ? 96 : 22) : 28) * e;
  const cx = side < 0 ? p.x - off * e - w : p.x + off * e;
  const cy = p.y + dir * rise - (dir < 0 ? h : 0);
  // A hairline from the mark to the card's near corner.
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(side < 0 ? cx + w : cx, dir < 0 ? cy + h : cy);
  ctx.strokeStyle = ink("fg", 0.3 * a);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(cx, cy, w, h, 6);
  ctx.fillStyle = ink("bg", 0.94 * a);
  ctx.fill();
  ctx.strokeStyle = ink(tone === "muted" ? "line-strong" : "fg", (tone === "muted" ? 0.9 : 0.35) * a);
  ctx.lineWidth = 1;
  ctx.stroke();
  if (tone === "violet") {
    ctx.beginPath();
    ctx.moveTo(cx + 0.5, cy + 6);
    ctx.lineTo(cx + 0.5, cy + h - 6);
    ctx.strokeStyle = ink("violet", a);
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  lines.forEach((line, i) => {
    const first = i === 0;
    const author = line.startsWith("auditor");
    const name = tone === "muted" ? (first ? "fg-2" : "muted") : author ? "violet" : first ? "fg" : "fg-2";
    ctx.fillStyle = ink(name, a);
    ctx.fillText(line, cx + (phone ? 10 : 12), cy + (phone ? 6 : 7) + lh * (i + 0.5));
  });
}

/* ---------- the other run: tracks to a closed gate, and a short skid back ---------- */

/** A different run's tracks (the release runs), off to one side of the valley, ending at a closed gate. */
const OTHER: Path = route_([
  [-3.3, 5.6],
  [-2.9, 4.4],
  [-2.6, 3.2],
]);
const OTHER_GATE = at(OTHER, OTHER.total);
/** The skid: the tyres back away from the gate a short way, a little crooked. */
const SKID: Path = route_([
  [OTHER_GATE.x, OTHER_GATE.y],
  [OTHER_GATE.x - 0.05, OTHER_GATE.y + 0.35],
  [OTHER_GATE.x - 0.18, OTHER_GATE.y + 0.62],
]);
function route_(pts: Vec2[]): Path {
  return spline(pts, 0.06);
}

function drawGate(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const g = OTHER_GATE;
  const nx = -Math.sin(g.ang);
  const ny = Math.cos(g.ang);
  const w = 0.42;
  const fwd = 0.12;
  const a = f.project(g.x - nx * w + Math.cos(g.ang) * fwd, g.y - ny * w + Math.sin(g.ang) * fwd);
  const b = f.project(g.x + nx * w + Math.cos(g.ang) * fwd, g.y + ny * w + Math.sin(g.ang) * fwd);
  if (!a || !b) return;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = ink("fg", 0.7 * alpha);
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const q of [a, b]) {
    ctx.beginPath();
    ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = ink("fg", 0.7 * alpha);
    ctx.fill();
  }
}

/* The three lights on the roads above, sorted by who wrote them (facts.ts authors, in order). Each is at
   `atRest` of its road at the beat's rest, so the still frame shows all three in flight. */
const AUTHOR_KIND: Record<(typeof authors)[number], LightKind> = {
  "agent:carol": "team",
  "auditor-as:alice": "claimByRover",
  auditor: "byRover",
};
const LIGHTS: readonly { author: (typeof authors)[number]; from: CampId; to: CampId; atRest: number }[] = [
  { author: "agent:carol", from: "carol", to: "alice", atRest: 0.42 },
  { author: "auditor-as:alice", from: "alice", to: "bob", atRest: 0.58 },
  { author: "auditor", from: "alice", to: "carol", atRest: 0.22 },
];
const LIGHT_PATHS = LIGHTS.map((light) => route(light.from, light.to, "town")!);
/** Story time a light takes to cross its road. */
const LIGHT_S = 0.9;

/** 0..1 how much of this beat's marks show at s: they go with the copy, before the ways begin. */
const shownAt = (s: number) => smooth(BEAT.from - 0.05, BEAT.from + 0.2, s) * (1 - smooth(BEAT.to - 0.2, BEAT.to - 0.02, s));
/** The other run's refusal lifts once the rover is home. */
const OTHER_LIFT = [M.drive[1] - 0.12, M.drive[1] + 0.04] as const;
/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export const tracksLayer: Layer = {
  id: "tracks",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
    const vis = shownAt(s);

    // The rover turns round where the rewind left it and drives back up its own tracks to Alice's camp.
    const l = tracksL(s);
    const q = at(TRACKS, l);
    const start = at(TRACKS, TRACKS_START_L);
    const round = smooth(BEAT.from + 0.02, M.drive[0] + 0.08, s);
    const r = f.rover;
    r.path = TRACKS;
    r.l = l;
    r.x = q.x;
    r.y = q.y;
    r.ang = s < M.drive[0] ? start.ang + turn(start.ang, start.ang + Math.PI) * round : q.ang + Math.PI;
    r.lift = 0;
    r.alpha = 1;
    r.live = true;
    r.reverse = false;
    r.beam = 0.6;

    // Rover writes as Alice in this run: her lantern keeps the thin violet rim.
    f.camps.alice.rim = Math.max(f.camps.alice.rim, vis);

    LIGHTS.forEach((light, i) => {
      const path = LIGHT_PATHS[i]!;
      const t0 = BEAT.rest - light.atRest * LIGHT_S;
      const u = clamp((s - t0) / LIGHT_S);
      if (u <= 0 || u >= 1) return;
      const alpha = vis * smooth(0, 0.08, u) * (1 - smooth(0.9, 1, u));
      f.lights.push({ path, l: path.total * u, kind: AUTHOR_KIND[light.author], alpha });
    });
  },
  draw(ctx, f) {
    const s = f.s;
    const vis = shownAt(s);
    if (vis <= 0.01) return;
    const gauge = gaugeAt(f, FORK_POINT[0], FORK_POINT[1]);
    // The other run first, faint: its tracks, the closed gate, the skid, and its refusal.
    const other = 0.55 * vis;
    drawTyres(ctx, f, sample(OTHER, 0, OTHER.total - 0.05), gauge, other);
    drawTyres(ctx, f, sample(SKID, 0, SKID.total), gauge, other * 0.8);
    drawGate(ctx, f, vis);
    const otherLift = smooth(OTHER_LIFT[0], OTHER_LIFT[1], s);
    drawRecord(ctx, f, OTHER_GATE.x, OTHER_GATE.y, otherLift, linesOf(recordOf("override_tool_result")), "muted", 1, vis, 1);

    NOTCHES.forEach((n, i) => {
      const p = at(TRACKS, n.l);
      const lift = smooth(LIFT_AT[i]!, LIFT_AT[i]! + LIFT_SPAN, s);
      // The cut brightens as the rover passes over it, then settles a little.
      const glow = smooth(LIFT_AT[i]! - 0.06, LIFT_AT[i]!, s) * (1 - 0.5 * smooth(LIFT_AT[i]! + 0.05, LIFT_AT[i]! + 0.2, s));
      drawNotch(ctx, f, p.x, p.y, p.ang, gauge, vis, glow);
      // The words Rover wrote as Alice lift down and away below the fork; the rollback lifts up, above it.
      const r = recordOf(n.rover ? "replace_generation" : "rollback");
      // On phone the author line is left off (the violet edge still says Rover wrote it), so the cards stay small.
      const lines = f.viewport.phone ? linesOf(r).slice(0, 2) : linesOf(r);
      drawRecord(ctx, f, p.x, p.y, lift, lines, n.rover ? "violet" : "fg", n.rover ? 1 : -1, vis);
    });
  },
};
