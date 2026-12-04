/*
 * The arrive layer (unit B), the `rover` beat. "So send someone in to try it."
 *
 * Two headlight beams sweep over the far ridge before the car is seen. Then the rover, a small wireframe
 * car, takes the switchbacks of ROADS.approach down into the valley with its beams on; the ground shader
 * lifts the contour lines in its light (u_beam, from f.rover), so the lines it passes are picked out as
 * it goes. It parks beside Alice's tent, her lantern takes a thin violet rim (Rover writes as Alice), and
 * her next light leaves as `claimByRover`: amber because it carries the claim, violet at its core because
 * Rover wrote it. That light reaches the junction at MOMENTS.rover.light's end, where `spread` takes it on.
 *
 * Under reduced motion the still is the rest: parked, rim on, the light at mid-road.
 */
import { ink, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { lerp, ramp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { at, CAMP_ORDER, PARK_ALICE, type Path, ROADS, spline, type Vec2 } from "../world";

const BEAT = beatById("rover");
const M = MOMENTS.rover;

const APPROACH = ROADS.approach;
const ALICE_ROAD = ROADS.town[0]!;
/** The heading the base layer parks the rover with, so the hand-over after this beat has no turn. */
const PARKED_ANG = -Math.PI / 2;
/** Where the car is while only its beams show: behind the far ridge, beyond the top of the picture. */
const BEHIND = { x: -0.9, y: 29.2 } as const;
const START = at(APPROACH, 0);

/** Beam brightness: driving and parked. */
const BEAM = { drive: 0.85, parked: 0.5 } as const;

/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** The sweep over the ridge: 0..1 progress, and how strongly its 2D shafts show. */
function sweep(s: number) {
  const [a, b] = M.beams;
  const u = smooth(a, M.drive[0], s);
  // The shafts give way to the car's own lamps as it comes into the picture.
  const shafts = smooth(a, a + 0.05, s) * (1 - smooth(b - 0.1, b - 0.02, s));
  return { u, shafts };
}

export const arriveLayer: Layer = {
  id: "arrive",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
    for (const id of CAMP_ORDER) f.camps[id].lock.shown = 1;

    const r = f.rover;
    r.path = null;
    r.lift = 0;
    r.live = true;
    r.reverse = false;
    r.alpha = 1;
    if (s < M.drive[0]) {
      // Behind the ridge: the car is past the top of the picture; only its light comes over. It swings
      // from looking down-left to the first switchback's heading as it crests.
      const { u } = sweep(s);
      r.x = lerp(BEHIND.x, START.x, u);
      r.y = lerp(BEHIND.y, START.y, u);
      r.ang = lerp(-Math.PI / 2 - 0.55, START.ang, u);
      r.beam = BEAM.drive;
    } else if (s < M.park) {
      // Down the switchbacks, easing in and out; it turns to its parked heading over the last stretch.
      const u = ramp(M.drive[0], M.park, s);
      const e = u * u * (3 - 2 * u);
      const l = APPROACH.total * e;
      const q = at(APPROACH, l);
      r.path = APPROACH;
      r.l = l;
      r.x = q.x;
      r.y = q.y;
      r.ang = q.ang + turn(q.ang, PARKED_ANG) * smooth(0.86, 1, u);
      r.beam = BEAM.drive;
    } else {
      r.x = PARK_ALICE[0];
      r.y = PARK_ALICE[1];
      r.ang = PARKED_ANG;
      r.beam = lerp(BEAM.drive, BEAM.parked, smooth(M.park, M.park + 0.15, s));
    }

    // Rover joins as Alice: the thin violet rim on her lantern.
    const alice = f.camps.alice;
    alice.rim = Math.max(alice.rim, smooth(M.rim[0], M.rim[1], s));

    // Her next light, written by Rover: it leaves her camp and reaches the junction (mid-road at the rest).
    const [la, lb] = M.light;
    if (s >= la) {
      const p = smooth(la, lb - 0.1, s);
      const speak = smooth(la - 0.03, la + 0.03, s) * (1 - smooth(la + 0.08, la + 0.2, s));
      alice.lantern = lerp(alice.lantern, 1, speak);
      f.lights.push({ path: ALICE_ROAD, l: ALICE_ROAD.total * p, kind: "claimByRover", alpha: smooth(la, la + 0.03, s) });
    }
  },
  draw(ctx, f) {
    const { shafts } = sweep(f.s);
    if (shafts > 0.01) drawShafts(ctx, f, shafts);
    drawTyres(ctx, f);
  },
};

/** The two tyre lines along the approach, set the width of the car's wheels apart. */
const TYRES: readonly Path[] = [-1, 1].map((side) => {
  const pts: Vec2[] = [];
  for (let i = 0; i < APPROACH.p.length; i += 3) {
    const q = at(APPROACH, APPROACH.len[i]!);
    pts.push([q.x - Math.sin(q.ang) * side * 0.2, q.y + Math.cos(q.ang) * side * 0.2]);
  }
  return spline(pts);
});

/**
 * Faint tyre lines behind the car down the switchbacks, darkest just behind it. They settle into the
 * dust once it has parked.
 */
function drawTyres(ctx: CanvasRenderingContext2D, f: Frame) {
  const s = f.s;
  if (s < M.drive[0]) return;
  const settle = 1 - smooth(M.park + 0.05, BEAT.to - 0.1, s);
  if (settle <= 0.01) return;
  const end = s < M.park ? f.rover.l : APPROACH.total;
  const N = 6;
  for (const tyre of TYRES) {
    const total = tyre.total * (end / APPROACH.total);
    for (let i = 0; i < N; i++) {
      const a = (total * i) / N;
      const b = (total * (i + 1)) / N;
      strokePath(ctx, f, tyre, a, b, ink("fg", (0.05 + 0.17 * ((i + 1) / N) ** 2) * settle), 0.75);
    }
  }
}

/**
 * The two beams coming over the far ridge, as long soft shafts of white light laid on the ground from
 * the car behind it. Amber never: the claim has not been said yet.
 */
function drawShafts(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const r = f.rover;
  const c = Math.cos(r.ang);
  const s = Math.sin(r.ang);
  const reach = 9;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const side of [-1, 1]) {
    const ox = r.x - s * side * 0.12;
    const oy = r.y + c * side * 0.12;
    const tip = f.project(ox, oy);
    const far = f.project(ox + c * reach, oy + s * reach);
    if (!far) continue;
    // Edges of the shaft: it widens with distance.
    const w = 1.1;
    const e1 = f.project(ox + c * reach - s * w, oy + s * reach + c * w);
    const e2 = f.project(ox + c * reach + s * w, oy + s * reach - c * w);
    const near = tip ?? f.project(ox + c * 2, oy + s * 2);
    if (!near || !e1 || !e2) continue;
    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, ink("fg", 0.11 * alpha));
    g.addColorStop(0.5, ink("fg", 0.05 * alpha));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(e1.x, e1.y);
    ctx.lineTo(e2.x, e2.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}
