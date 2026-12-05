/*
 * The join layer, the `join` beat: Rover takes a seat on the team.
 *
 * The car comes off the switchbacks (arrive.ts) still rolling and drives on into the seat camp. It does not
 * park beside the tent: it takes the tent's place, and the tent's outline draws in round it and goes
 * (CampState.asRover 0 -> 1, MOMENTS.join.morph), while the camp's lantern stays lit beside it with a thin
 * violet rim. Then one round of turns plays in schedule order, the same way the team's round played in the
 * problem (imagine.ts roundLights): on the seat's turn its lights are violet inside a white rim (Rover writing
 * as that agent), and the others' are white, on the same roads at the same pace. Each light lasts longer than
 * a turn, so at the rest the seat's light and a teammate's are out together. Over MOMENTS.join.unmorph the
 * tent comes back as the car leaves it (stepIn.ts drives it out).
 *
 * Under reduced motion the still is the rest: the car in the seat, lights out on the roads.
 */
import type { Frame, Layer } from "../frame";
import { clamp, smooth } from "../math";
import { MOMENTS } from "../story";
import { at, CAMPS, PARK_ALICE, type Path, spline } from "../world";
import { ARRIVED_ANG, PARK_T } from "./arrive";
import { ROUTES, roundLights } from "./imagine";

const M = MOMENTS.join;
/** The seat Rover takes (world.ts SEAT_POSE stands at the same camp). */
const SEAT_ID = "alice" as const;

/** From the parking place on into the seat camp, carrying on the approach's line. */
export const TO_SEAT: Path = spline([
  PARK_ALICE,
  [(PARK_ALICE[0] + CAMPS[SEAT_ID].x) / 2, (PARK_ALICE[1] + CAMPS[SEAT_ID].y) / 2 + 0.05],
  [CAMPS[SEAT_ID].x, CAMPS[SEAT_ID].y],
]);
/** The heading the car sits in the seat with: the way it drove in. */
export const SEATED_ANG = (() => {
  const a = TO_SEAT.p[TO_SEAT.p.length - 2]!;
  const b = TO_SEAT.p[TO_SEAT.p.length - 1]!;
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
})();
/** The drive in, from the end of the switchbacks. */
const IN = [PARK_T, M.morph[0] + 0.05] as const;

/**
 * The round's pace: the seat's longest road takes 2.7 turns, so at the rest (a little past the round's middle)
 * the seat's violet-cored light is still landing as the next speakers' white ones are out.
 */
const PACE = { travel: 2.7, ref: Math.max(...ROUTES[SEAT_ID].map((r) => r.path.total)) };

const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** 0..1 how far the car has taken the seat (the morph), and given it up again (the unmorph). */
export function seated(s: number) {
  return smooth(M.morph[0], M.morph[1], s) * (1 - smooth(M.unmorph[0], M.unmorph[1], s));
}

function setRover(f: Frame, x: number, y: number, ang: number, beam: number) {
  const r = f.rover;
  r.path = null;
  r.l = 0;
  r.x = x;
  r.y = y;
  r.ang = ang;
  r.lift = 0;
  r.alpha = 1;
  r.live = true;
  r.reverse = false;
  r.beam = beam;
}

export const joinLayer: Layer = {
  id: "join",
  span: [M.walkerOut[0], M.unmorph[1] + 0.04],
  update(f) {
    const s = f.s;
    // The car: on into the seat camp, then still in it (stepIn.ts takes it from M.unmorph).
    if (s >= IN[0]) {
      const u = clamp((s - IN[0]) / (IN[1] - IN[0]));
      // Still rolling as it comes off the switchbacks, easing to a stop inside the tent.
      const e = 1 - (1 - u) * (1 - u);
      const l = TO_SEAT.total * e;
      const q = at(TO_SEAT, l);
      const ang = ARRIVED_ANG + turn(ARRIVED_ANG, SEATED_ANG) * e;
      // Its lamps dim as it settles into the seat: it is one of the team now, not a car on the road.
      setRover(f, q.x, q.y, ang, 0.75 - 0.4 * seated(s));
    }

    // The seat camp's tent becomes the car; its lantern keeps a thin violet rim.
    const seat = f.camps[SEAT_ID];
    const k = seated(s);
    seat.asRover = k;
    seat.rim = Math.max(seat.rim, k);

    // One round, in schedule order: the seat's lights violet-cored (Rover writing as that agent), the rest white.
    if (s >= M.turns[0]) {
      const fade = 1 - smooth(M.unmorph[0], M.unmorph[1] + 0.04, s);
      roundLights(f, s, M.turns, (who) => (who === SEAT_ID ? "asAgent" : "team"), fade, PACE);
    }
  },
};
