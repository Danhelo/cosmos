/*
 * The tracks layer, the `record` beat. "It keeps the receipts."
 *
 * Right after the rewind, from the same view above the fork: the car backs up its own tracks to the seat camp,
 * still facing down them, so its heading carries straight on from the rewind with no turn, and its lamps light
 * the tread it has just passed. The tracks are the record. Every move made on the run is a notch set into the
 * tread, a bead of light, coloured by who made it (draw.ts lightColour, the one colour law):
 * the agents' own turns white, Rover writing as an agent a violet core in a white rim, Rover as itself solid
 * violet (the rollback, at the node where the road forks, is one of them). Up the shared road one move was
 * refused: there the tracks swerve off toward a gate, drawn shut, and stop short of it, the skid marks grey
 * and hollow, its bead an empty grey ring. As the car backs over each notch it lights, and the tread it has
 * read glows faintly behind it, so by the rest the whole record lies lit along the road, the refused move in
 * it. No words, no cards, no legend: the colours are the ones every light on the page has had.
 *
 * Everything here fades out over MOMENTS.record.out, as the camera starts to lift. At MOMENTS.record.drive[1]
 * the car stands at STUDY_FROM (RECORD_END), where the study takes it.
 *
 * Also shared with the rewind layer: the tyre-track drawing. Under reduced motion the still is the rest: the
 * car home, every notch lit.
 */
import { ink, lightColour } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { lerp, smooth } from "../math";
import { beatById, MOMENTS, RELEASED, TRACKS_START_L, tracksL } from "../story";
import { at, CAMPS, type Path, ROADS, TRACKS, TRACKS_FORK_L, type Vec2 } from "../world";

const BEAT = beatById("record");
const M = MOMENTS.record;

/* ---------- shared drawing: tyre tracks ---------- */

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

/* ---------- this beat: the notches ---------- */

type NotchKind = Extract<LightKind, "team" | "asAgent" | "byRover" | "refused">;

const F = TRACKS_FORK_L;
const L1 = ROADS.branch1.total;
/**
 * The moves on TRACKS, from the seat camp out: the shared road (one refused), the rollback at the fork, then the
 * road the run took, where Rover wrote one turn as an agent and one tool answer as itself among the team's turns.
 */
const NOTCHES: readonly { l: number; kind: NotchKind }[] = [
  { l: F * 0.24, kind: "team" },
  { l: F * 0.53, kind: "refused" },
  { l: F * 0.8, kind: "team" },
  { l: F, kind: "byRover" },
  { l: F + 0.12 * L1, kind: "asAgent" },
  { l: F + 0.32 * L1, kind: "team" },
  { l: F + 0.5 * L1, kind: "team" },
  { l: F + 0.67 * L1, kind: "byRover" },
  { l: F + 0.84 * L1, kind: "team" },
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
const PASS = NOTCHES.map((n) => (n.l >= TRACKS_START_L ? M.drive[0] : passTime(n.l)));

/** Where the record beat leaves the car: STUDY_FROM, facing down its tracks (the study takes it from here). */
export const RECORD_END = (() => {
  const q = at(TRACKS, 0);
  return { x: q.x, y: q.y, ang: q.ang };
})();

/** The fork on TRACKS: its notch is the rewind's node itself (rewind.ts drawForkNode), which only glows here. */
const TRACKS_FORK_POINT = at(TRACKS, F);

/** Bead radius on screen, CSS px. */
const BEAD_PX = { desktop: 3.4, phone: 3.4 } as const;

/**
 * A notch: a bead set into the tread between the tyre lines, in its author's
 * colour. `lit` 0 is the faint mark before the car has read it, 1 lit; `glow` the halo as the car passes.
 */
function drawNotch(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, kind: NotchKind, alpha: number, lit: number, glow: number) {
  const c = f.project(x, y);
  if (!c) return;
  const col = lightColour(kind);
  const rover = kind === "byRover" || kind === "asAgent";
  // Rover's own moves are set a size larger than the team's, so its violet reads from the whole frame.
  const r = (f.viewport.phone ? BEAD_PX.phone : BEAD_PX.desktop) * (rover ? 1.45 : 1);
  const on = lerp(0.35, 1, lit) * alpha;
  const hollow = kind === "refused";
  if (rover && lit > 0.01) {
    // A violet light that stays with the notch once it is read.
    const R = r * 5;
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
    g.addColorStop(0, ink("violet", 0.32 * lit * alpha));
    g.addColorStop(1, ink("violet", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.fill();
  }
  const node = Math.abs(x - TRACKS_FORK_POINT.x) + Math.abs(y - TRACKS_FORK_POINT.y) < 1e-6;
  if (glow > 0.01 && !hollow) {
    const R = r * 7;
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
    g.addColorStop(0, ink(col.glow, 0.3 * glow * alpha));
    g.addColorStop(0.45, ink(col.glow, 0.08 * glow * alpha));
    g.addColorStop(1, ink(col.glow, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.fill();
  }
  if (node) return;
  // The bead: page-filled under it, then the author's colour.
  ctx.beginPath();
  ctx.arc(c.x, c.y, r + 1.6, 0, Math.PI * 2);
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  if (hollow) {
    ctx.strokeStyle = ink(col.ring, 0.85 * on);
    ctx.lineWidth = 1;
    ctx.stroke();
    return;
  }
  ctx.fillStyle = ink(col.ring, on);
  ctx.fill();
  if (col.core !== col.ring) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, r * 0.64, 0, Math.PI * 2);
    ctx.fillStyle = ink(col.core, on);
    ctx.fill();
  }
}

/* ---------- the refused move: a skid to a closed gate ---------- */

const REFUSED = NOTCHES.findIndex((n) => n.kind === "refused");
/**
 * The skid, in ground units: off the tracks at the refused notch, toward the inside of the valley (the team's
 * side), curving away as a car does that brakes, and stopping short of the gate across its way.
 */
const SKID = (() => {
  const q = at(TRACKS, NOTCHES[REFUSED]!.l);
  const dir: Vec2 = [Math.cos(q.ang), Math.sin(q.ang)];
  let n: Vec2 = [-dir[1], dir[0]];
  const toTeam = (CAMPS.bob.x - q.x) * n[0] + (CAMPS.bob.y - q.y) * n[1];
  if (toTeam < 0) n = [-n[0], -n[1]];
  const P0: Vec2 = [q.x, q.y];
  const P1: Vec2 = [q.x + dir[0] * 0.8 + n[0] * 0.1, q.y + dir[1] * 0.8 + n[1] * 0.1];
  const P2: Vec2 = [q.x + dir[0] * 1.2 + n[0] * 1.9, q.y + dir[1] * 1.2 + n[1] * 1.9];
  const pts: Vec2[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const u = 1 - t;
    pts.push([u * u * P0[0] + 2 * u * t * P1[0] + t * t * P2[0], u * u * P0[1] + 2 * u * t * P1[1] + t * t * P2[1]]);
  }
  const ex = P2[0] - P1[0];
  const ey = P2[1] - P1[1];
  const len = Math.hypot(ex, ey) || 1;
  const out: Vec2 = [ex / len, ey / len];
  // The gate stands a little past where the skid stops, square across its way.
  const gate: Vec2 = [P2[0] + out[0] * 0.24, P2[1] + out[1] * 0.24];
  return { pts, gate, across: [-out[1], out[0]] as Vec2 };
})();

/** The closed gate the refused move stopped short of, in ground units (for framing: poses.ts may keep it in view). */
export const RECORD_GATE: Vec2 = SKID.gate;

/** The skid's two tyre lines, grey, darkening as the car brakes, and the closed gate: two posts and a bar. */
function drawSkid(ctx: CanvasRenderingContext2D, f: Frame, gauge: number, alpha: number, lit: number, flash: number) {
  const on = lerp(0.4, 1, lit) * alpha;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    let pen = false;
    const pts = SKID.pts;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      // The marks narrow a little as the car brakes.
      const g = gauge * lerp(1, 0.8, i / (pts.length - 1));
      const p = f.project(pts[i]![0] - (dy / len) * g * side, pts[i]![1] + (dx / len) * g * side);
      if (!p) {
        pen = false;
        continue;
      }
      if (!pen) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
      pen = true;
    }
    // Skid marks: the rubber the brakes left, darkening and widening as the car stops hard, grey for the move that
    // was turned down. One curve per tyre, never a dashed rail.
    const grad = (() => {
      const p0 = f.project(SKID.pts[0]![0], SKID.pts[0]![1]);
      const p1 = f.project(SKID.pts[SKID.pts.length - 1]![0], SKID.pts[SKID.pts.length - 1]![1]);
      if (!p0 || !p1) return ink("muted", 0.9 * on);
      const g = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
      g.addColorStop(0, ink("muted", 0.2 * on));
      g.addColorStop(1, ink("muted", 0.95 * on));
      return g;
    })();
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  // The gate.
  const [gx, gy] = SKID.gate;
  const [ax, ay] = SKID.across;
  const half = gauge * 2.6;
  const A = f.project(gx - ax * half, gy - ay * half);
  const B = f.project(gx + ax * half, gy + ay * half);
  if (!A || !B) return;
  if (flash > 0.01) {
    const cx = (A.x + B.x) / 2;
    const cy = (A.y + B.y) / 2;
    const R = Math.hypot(B.x - A.x, B.y - A.y);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, ink("muted", 0.22 * flash * alpha));
    g.addColorStop(1, ink("muted", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
  }
  // Seen from above: a post at each end and one bar across between them, shut. Nothing passes it.
  ctx.beginPath();
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(B.x, B.y);
  ctx.strokeStyle = ink("fg", 0.75 * on);
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.stroke();
  for (const p of [A, B]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = ink("bg", alpha);
    ctx.fill();
    ctx.strokeStyle = ink("fg", 0.85 * on);
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

/* ---------- the beat ---------- */

/** 0..1 how much of this beat's marks show at s: they go as the camera starts to lift (MOMENTS.record.out). */
const shownAt = (s: number) => smooth(BEAT.from - 0.05, BEAT.from + 0.2, s) * (1 - smooth(M.out[0], M.out[1], s));

/** The refused move's notch: as the car rolls over it, its beam flickers and goes out for a moment. */
const REFUSED_AT = PASS[REFUSED]!;
function beamAt(s: number) {
  const a = REFUSED_AT - 0.035;
  const out = REFUSED_AT + 0.004;
  const back = REFUSED_AT + 0.05;
  if (s < a || s > back) return 1;
  if (s < out) {
    // A few stutters, each a little dimmer, driven by scroll so a still frame is the same every time.
    const u = (s - a) / (out - a);
    const on = Math.sin(u * Math.PI * 9) > -0.2 ? 1 : 0.15;
    return on * (1 - 0.7 * u);
  }
  return smooth(out + 0.012, back, s);
}

/** The tread the car has read, from where it is back to where it started, as points. */
const readPts = (l: number) => sample(TRACKS, l, TRACKS_START_L, 0.1);

export const tracksLayer: Layer = {
  id: "tracks",
  span: [BEAT.from, M.out[1]],
  update(f) {
    const s = f.s;
    const vis = shownAt(s);

    // The seat: Rover writes as this agent, so its lantern keeps the thin violet rim.
    f.camps.alice.rim = Math.max(f.camps.alice.rim, vis);

    // Until the run is back at branch-1's end (the reader rewound it and then scrolled on), the rewind layer
    // drives the rover there; only then does it back up its own tracks to the seat camp, still facing down
    // them as the rewind left it (no turn), its lamps on the tread it has passed.
    if (f.fork >= RELEASED) {
      const l = tracksL(s);
      const q = at(TRACKS, l);
      const r = f.rover;
      r.path = TRACKS;
      r.l = l;
      r.x = q.x;
      r.y = q.y;
      r.ang = q.ang;
      r.lift = 0;
      r.alpha = 1;
      r.reverse = s > M.drive[0] && s < M.drive[1];
      r.beam = 0.6 * beamAt(s);
      r.live = r.beam > 0.02;
    }
  },
  draw(ctx, f) {
    const s = f.s;
    const vis = shownAt(s);
    if (vis <= 0.01) return;
    const gauge = gaugeAt(f, TRACKS_FORK_POINT.x, TRACKS_FORK_POINT.y);

    // The tread the car has backed over glows faintly: read, every move on it written down.
    const read = smooth(M.drive[0], M.drive[0] + 0.05, s) * vis;
    if (read > 0.01) {
      const pts = readPts(tracksL(s));
      glowLine(ctx, f, pts, ink("fg", 0.035 * read), 9);
      glowLine(ctx, f, pts, ink("fg", 0.06 * read), 3.5);
    }

    NOTCHES.forEach((n, i) => {
      const t = PASS[i]!;
      const lit = smooth(t - 0.025, t + 0.01, s);
      const glow = lit * (1 - 0.6 * smooth(t + 0.02, t + 0.14, s));
      if (i === REFUSED) {
        const flash = smooth(t - 0.03, t, s) * (1 - smooth(t + 0.02, t + 0.12, s));
        drawSkid(ctx, f, gauge, vis, lit, flash);
      }
      const q = at(TRACKS, n.l);
      drawNotch(ctx, f, q.x, q.y, n.kind, vis, lit, glow);
    });
  },
};

function glowLine(ctx: CanvasRenderingContext2D, f: Frame, pts: readonly Vec2[], style: string, width: number) {
  if (pts.length < 2) return;
  ctx.beginPath();
  let pen = false;
  for (const [x, y] of pts) {
    const p = f.project(x, y);
    if (!p) {
      pen = false;
      continue;
    }
    if (!pen) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
    pen = true;
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  ctx.stroke();
}
