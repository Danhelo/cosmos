/*
 * Unit "rumour": the levels beat, three places the auditor rides, each a gesture of the rover.
 * - L0, in a seat: the rover drives off the approach road into Alice's camp and stops on her ring,
 *   facing the team. Her marker is the rover now; its light is hers.
 * - L1, beside the run: it pulls out of her camp and parks on the shoulder well to the east of the
 *   team, its light up the valley toward them.
 * - L2, above the runs: as the camera climbs, the rover leaves the ground (it fades) and the valley
 *   repeats as a grid of other runs of the same team, drawn at the same weight as this one.
 * Each copy is the four camps alone, so the shape of the team is what repeats.
 * At the end of the beat the rover comes back beside the run (world.ts SEAT_L1), where the record
 * beat picks it up. No labels, no roads beyond the approach road.
 */
import { ink } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { LINKS } from "./rumour";
import { at, CAMP_ORDER, CAMPS, ROADS, SEAT_L1, type Vec2 } from "../world";

const beat = beatById("levels");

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
/** Where the team is, seen from below: the middle of Bob, Carol and Dave. */
const TEAM: Vec2 = [(CAMPS.bob.x + CAMPS.carol.x + CAMPS.dave.x) / 3, (CAMPS.bob.y + CAMPS.carol.y + CAMPS.dave.y) / 3];
const toward = (from: Vec2, to: Vec2): Vec2 => {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [(to[0] - from[0]) / d, (to[1] - from[1]) / d];
};
/** The shoulder L1 parks on: east of the team's way up the valley, clear of every camp. */
const SHOULDER: Vec2 = [2.4, 2.5];

const faceA = toward(ALICE, TEAM);
const faceS = toward(SHOULDER, TEAM);
/** L0: up off the road's end, a swing left, and nose first into Alice's camp, facing the team. */
const INTO_SEAT: Bezier = [
  [START.x, START.y],
  [START.x, START.y + 0.45],
  [ALICE[0] - faceA[0] * 0.7, ALICE[1] - faceA[1] * 0.7],
  ALICE,
];
/** L1: out of her camp, across to the shoulder, turning to face the team. */
const TO_SHOULDER: Bezier = [
  ALICE,
  [ALICE[0] + faceA[0] * 1.1, ALICE[1] + faceA[1] * 1.1],
  [SHOULDER[0] - faceS[0] * 1.1, SHOULDER[1] - faceS[1] * 1.1],
  SHOULDER,
];

/* Story time of each gesture. The L2 rest (beat.rest) still shows the rover on the shoulder. */
const L0_DRIVE = [MOMENTS.levelL0[0] + 0.04, MOMENTS.levelL0[0] + 0.3] as const;
const L1_DRIVE = [MOMENTS.levelL1[0] + 0.02, MOMENTS.levelL1[0] + 0.3] as const;
const LEAVE = [beat.rest, beat.rest + 0.12] as const;
const RETURN = [beat.to - 0.12, beat.to] as const;

/* The other runs: the team repeated on a grid around this one, nearest first. */
const TILE: Vec2 = [18, 23];
const GHOSTS: readonly { dx: number; dy: number; ring: number }[] = (() => {
  const out: { dx: number; dy: number; ring: number }[] = [];
  for (let i = -2; i <= 2; i++) {
    for (let j = -1; j <= 1; j++) {
      if (i === 0 && j === 0) continue;
      out.push({ dx: i * TILE[0], dy: j * TILE[1], ring: Math.max(Math.abs(i), Math.abs(j)) });
    }
  }
  return out;
})();
export const levelsLayer: Layer = {
  id: "levels",
  span: [beat.from, beat.to],
  update(f) {
    const s = f.s;
    let pose = { x: START.x, y: START.y, ang: START.ang };
    const t0 = smooth(L0_DRIVE[0], L0_DRIVE[1], s);
    if (t0 > 0) pose = bez(INTO_SEAT, t0);
    const t1 = smooth(L1_DRIVE[0], L1_DRIVE[1], s);
    if (t1 > 0) pose = bez(TO_SHOULDER, t1);

    // Above the runs the auditor is in none of them: the rover leaves the ground, then comes back
    // beside the run for the record beat, facing up the valley as that beat expects.
    const gone = smooth(LEAVE[0], LEAVE[1], s);
    const back = smooth(RETURN[0], RETURN[1], s);
    if (back > 0) pose = { x: SEAT_L1[0], y: SEAT_L1[1], ang: Math.PI / 2 };
    const alpha = back > 0 ? back : 1 - gone;
    f.rover = { path: null, l: 0, x: pose.x, y: pose.y, ang: pose.ang, lift: 0, alpha, live: true, reverse: false };
    // In a seat the auditor is one of the team: Alice's camp carries no claim of its own here.
    f.reached.alice = 0;
    f.warmth.alice = 0;
  },
  draw(ctx, f) {
    if (f.land < 0.01) return;
    const [l2From] = MOMENTS.levelL2;
    const out = 1 - smooth(beat.to - 0.1, beat.to, f.s);
    if (f.s < l2From || out < 0.01) return;
    const q = f.viewport.quiet;
    // Under the copy column the copies give way, feathered like the shader's quiet lines.
    const under = (x: number, y: number) => {
      if (q.w <= 0) return 0;
      const ix = smooth(q.x - 40, q.x + 10, x) * (1 - smooth(q.x + q.w - 10, q.x + q.w + 40, x));
      const iy = smooth(q.y - 40, q.y + 10, y) * (1 - smooth(q.y + q.h - 10, q.y + q.h + 40, y));
      return ix * iy;
    };
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Each team drawn as its camps and the channels between them (as in the rumour), so the shape of a
    // team is what repeats; this run's channels come back first, then the other runs open outward.
    const own = smooth(l2From, l2From + 0.12, f.s) * out * f.land;
    channels(ctx, f, 0, 0, own, under);
    for (const g of GHOSTS) {
      // Nearest runs first, so the grid opens outward from this one.
      const a = smooth(l2From + 0.02 + g.ring * 0.06, l2From + 0.16 + g.ring * 0.06, f.s) * out * f.land;
      if (a < 0.01) continue;
      const ox = g.dx;
      const oy = g.dy;
      channels(ctx, f, ox, oy, a, under);
      for (const id of CAMP_ORDER) {
        const c = CAMPS[id];
        const p = f.project(c.x + ox, c.y + oy);
        if (!p) continue;
        const k = a * (1 - 0.8 * under(p.x, p.y));
        if (k < 0.01) continue;
        // The same open ring the base layer draws for this run's camps, at the same weight.
        const r = clamp(p.k * 0.2, 2.5, 6);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = ink("bg", k);
        ctx.fill();
        ctx.strokeStyle = ink("fg", 0.7 * k);
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};

/** The four channel paths of one team, offset by (ox, oy) on the ground: hairlines, fading under the copy. */
function channels(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  ox: number,
  oy: number,
  a: number,
  under: (x: number, y: number) => number,
) {
  if (a < 0.01) return;
  ctx.lineWidth = 1;
  for (const path of Object.values(LINKS)) {
    let prev: { x: number; y: number } | null = null;
    const last = path.p.length - 1;
    for (let i = 0; ; i += 4) {
      const j = Math.min(i, last);
      const [x, y] = path.p[j]!;
      const p = f.project(x + ox, y + oy);
      if (p && prev) {
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = ink("accent", 0.3 * a * (1 - 0.8 * under(p.x, p.y)));
        ctx.stroke();
      }
      prev = p;
      if (j === last) break;
    }
  }
}
