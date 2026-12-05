/*
 * The arrive layer, the first half of the `join` beat.
 *
 * As the hand lantern goes out (walker.ts), the car's light comes over the far ridge before the car is seen:
 * a long soft shaft laid down the valley, swinging with each switchback above the picture. Then the rover, a small wireframe car, takes the switchbacks of ROADS.approach down into the valley
 * with its beams on; the ground shader lifts the contour lines in its light (u_beam, from f.rover), so the
 * lines it passes are picked out as it goes. It reaches the seat camp's parking place at PARK_T, still
 * rolling, and the join layer drives it on into the camp.
 *
 * Under reduced motion the join's still is the car in the seat (join.ts).
 */
import { ink, softBeam, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { lerp, ramp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { at, CAMPS, type Path, ROADS, spline, type Vec2 } from "../world";

const BEAT = beatById("join");
/** Where the switchbacks end and the join layer takes the car on into the seat (inside MOMENTS.join.drive). */
export const PARK_T = MOMENTS.join.drive[0] + 0.72 * (MOMENTS.join.drive[1] - MOMENTS.join.drive[0]);
const M = { ...MOMENTS.join, park: PARK_T };

const APPROACH = ROADS.approach;
/**
 * How far short of the parking place the switchbacks hand the car to the join, ground units: far enough back that
 * the car can wait clear of the seat while the tent's lines draw its outline there (join.ts WAY_IN).
 */
const HOLD_BACK = 1.7;
/** Where along the approach the join takes the car on. */
export const HAND_L = APPROACH.total - HOLD_BACK;
/** Where the car is while only its beams show: behind the far ridge, beyond the top of the picture. */
const BEHIND = { x: -0.9, y: 29.2 } as const;
const START = at(APPROACH, 0);

/** Beam brightness: driving and parked. */
const BEAM = { drive: 0.85, parked: 0.5 } as const;

/**
 * The long shaft's throw past the seat camp, its half-spread, ground units, and how far it swings with the car's
 * heading: it lands on the seat the car is coming to take.
 */
const SHAFT = { reach: 1.4, spread: 0.16, swing: 0.12 } as const;
/** The shaft gives way to the car's own lamps as the car comes into the picture. */
const SHAFT_OUT = [1.9, 1.99] as const;

/** The sweep over the ridge: 0..1 progress, and how strongly the long shaft shows. */
function sweep(s: number) {
  const [a] = M.beams;
  const u = smooth(a, M.drive[0], s);
  const shafts = smooth(a, a + 0.05, s) * (1 - smooth(SHAFT_OUT[0], SHAFT_OUT[1], s));
  return { u, shafts };
}

export const arriveLayer: Layer = {
  id: "arrive",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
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
      // Down the switchbacks: fast over the stretch above the picture, slowing as it comes down among the
      // camps but still rolling as it hands over to the join, which takes it on into the seat camp.
      const u = ramp(M.drive[0], M.park, s);
      const e = 1 - 0.62 * (1 - u) ** 2.4 - 0.38 * (1 - u);
      const l = HAND_L * e;
      const q = at(APPROACH, l);
      r.path = APPROACH;
      r.l = l;
      r.x = q.x;
      r.y = q.y;
      r.ang = q.ang;
      r.beam = BEAM.drive;
    } else {
      // The join drives it from here; until then (and in case it does not) it stands where it was handed over.
      const q = at(APPROACH, HAND_L);
      r.x = q.x;
      r.y = q.y;
      r.ang = q.ang;
      r.beam = lerp(BEAM.drive, BEAM.parked, smooth(M.park, M.park + 0.15, s));
    }
    r.fade = enterFade(f);
  },
  draw(ctx, f) {
    const { shafts } = sweep(f.s);
    if (shafts > 0.01) drawShafts(ctx, f, shafts);
    drawTyres(ctx, f);
  },
};

/**
 * How much of the car shows: on phone the picture is under the copy, so the stretch of road above it runs up
 * behind the words. The car comes out from under them over a short fade instead of being drawn over the copy.
 */
function enterFade(f: Frame) {
  if (!f.viewport.phone) return 1;
  const p = f.project(f.rover.x, f.rover.y);
  if (!p) return 0;
  const foot = f.viewport.quiet.y + f.viewport.quiet.h;
  return smooth(foot - 4, foot + 36, p.y);
}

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
  const end = s < M.park ? f.rover.l : HAND_L;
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
 * The beams coming over the far ridge and down the switchbacks before the car is in the picture: one long soft
 * shaft of white light (softBeam, as the headlights) laid on the ground from the car's lamps, swinging with each
 * switchback, in white (amber only ever means the team took up what Rover put in). It gives way to the car's own
 * lamps as the car comes into the picture.
 */
function drawShafts(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const r = f.rover;
  // Seen from below the ridge the lamps throw their light down the slope toward the camps, swinging either side
  // of it with the car's heading on each switchback.
  const seat = CAMPS.alice;
  const down = Math.atan2(seat.y - r.y, seat.x - r.x);
  const ang = down + Math.atan2(Math.sin(r.ang - down), Math.cos(r.ang - down)) * SHAFT.swing;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const ox = r.x + c * 0.3;
  const oy = r.y + s * 0.3;
  const tip = f.project(ox, oy);
  if (!tip) return;
  const G = (fx: number, fy: number) => f.project(ox + c * fx - s * fy, oy + s * fx + c * fy);
  softBeam(ctx, tip, G, Math.hypot(seat.x - ox, seat.y - oy) + SHAFT.reach, SHAFT.spread, alpha * 1.1, true);
}
