/*
 * The join layer, the `join` beat: Rover takes a seat on the team.
 *
 * The car comes off the switchbacks (arrive.ts) still rolling and drives on into the seat camp, its lamps on
 * the tent. Then the tent becomes the car (CampState.asRover 0 -> 1, draw.ts drawSeats): the tent's four frame
 * lines lift off and travel onto the top of the car's body, with a faint violet light along them as they go and
 * along the car's outline as they land; the guy lines stay pegged where they were, tied now to the car's mast
 * and nose; and the camp's lantern is carried up to the head of the mast, where its core turns Rover's violet
 * inside a white rim. The car is the camp now.
 *
 * Then the team's turns go on in schedule order, one light per listener on each of the speaker's roads, all at
 * one pace (the same roads and pace as the team's round in the problem). The round is caught where it stands:
 * the last of the previous round (the far camp's word, coming back over the bridge), then the seat's turn, whose
 * lights are violet inside a white rim (Rover writing as that agent), then the next speakers', white. A light
 * that lands goes into the listener's lantern with a soft pulse rather than lingering, so lights never pile up
 * at a camp.
 *
 * The rest (2.45) is the still: the car seated in the camp, its violet lantern on the mast, its two violet
 * lights just past the junction on their way to the two teammates who hear it, and one white light, the far
 * camp's, coming up from the bridge. Over MOMENTS.join.unmorph the tent's lines go back as the car leaves it
 * (stepIn.ts drives it out).
 */
import { ink, SEAT_ANG, SEAT_WAY } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { lerp, ramp, smooth } from "../math";
import { MOMENTS } from "../story";
import { at, type CampId, CAMPS, type Path, ROADS, spline, type Vec2 } from "../world";
import { HAND_L, PARK_T } from "./arrive";
import { ROUTES } from "./imagine";

const M = MOMENTS.join;
/** The seat Rover takes (world.ts SEAT_POSE stands at the same camp). */
const SEAT_ID = "alice" as const;
const APPROACH = ROADS.approach;

/** From the parking place on into the seat camp, carrying on the approach's line (stepIn.ts backs out along it). */
export const TO_SEAT: Path = SEAT_WAY;
/** The heading the car sits in the seat with: the way it drove in. */
export const SEATED_ANG = SEAT_ANG;

/** The car's last way in: the end of the switchbacks from where arrive.ts hands it over, then on into the seat. */
const WAY_IN: Path = (() => {
  const pts: Vec2[] = [];
  for (let l = HAND_L; l < APPROACH.total - 0.05; l += 0.3) {
    const q = at(APPROACH, l);
    pts.push([q.x, q.y]);
  }
  return spline([...pts, ...SEAT_WAY.p.filter((_, i) => i % 4 === 0), [CAMPS[SEAT_ID].x, CAMPS[SEAT_ID].y]]);
})();
/** Where on WAY_IN the car waits, clear of the seat, while the tent's lines draw its outline there. */
const WAIT_L = 0.55;
/** The ground point where the car waits while its outline is drawn (poses.ts FIT_SEAT keeps it in the close view). */
export const WAIT_POINT: readonly [number, number] = (() => {
  const q = at(WAY_IN, WAIT_L);
  return [q.x, q.y];
})();
/** It rolls to the wait, still easing off the switchbacks' speed; then, once its outline is drawn, into the seat. */
const ROLL = [PARK_T, 2.135] as const;
const IN = [2.19, 2.255] as const;
/** asRover 0 -> 1, linear (draw.ts SEAT_PHASE divides it: the outline drawn, the car in, the outline lit and gone). */
const MORPH = [2.08, 2.32] as const;
/** The tent comes back as the car backs out (stepIn.ts BACK_T drives it). */
const UNMORPH = [M.unmorph[0] + 0.02, M.unmorph[1] + 0.03] as const;

/**
 * The turns, in schedule order, caught where the run stands: the far camp's word from the round before (it is
 * the last to speak), then the seat's, then the next. Story time each speaker's lights leave.
 */
const TURNS: readonly { who: CampId; at: number }[] = [
  { who: "dave", at: 2.3 },
  { who: SEAT_ID, at: 2.35 },
  { who: "bob", at: 2.53 },
];
/** Every light's pace, ground units per unit of story time: at the rest the seat's lights are just past the junction. */
const SPEED = 46;
/** Ground units before its listener over which a light goes into the lantern. */
const LAND = 0.55;
/** Story time a landing's pulse takes to spread and settle. */
const PULSE = 0.045;
/** The turns' lights fade as the car leaves the seat. */
const FADE = [M.unmorph[0], M.unmorph[1] + 0.04] as const;

/** How much larger than on the road the car is drawn while it holds the seat. */
const SEAT_PX = { desktop: 1.3, phone: 1.8 } as const;

const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** 0..1 how far the car has taken the seat (the morph), and given it up again (the unmorph). */
export function seated(s: number) {
  return ramp(MORPH[0], MORPH[1], s) * (1 - ramp(UNMORPH[0], UNMORPH[1], s));
}

const kindOf = (who: CampId): LightKind => (who === SEAT_ID ? "asAgent" : "team");

/** Each of the turns' lights at s: where it is, how it shows, and (once landed) how far its pulse is. */
function turnLights(s: number) {
  const out: { path: Path; l: number; kind: LightKind; alpha: number; to: CampId; landed: number }[] = [];
  for (const { who, at: from } of TURNS) {
    if (s < from) continue;
    const d = (s - from) * SPEED;
    const leave = smooth(0, 0.35, d);
    for (const { path, to } of ROUTES[who]) {
      const l = Math.min(d, path.total);
      const into = smooth(path.total - LAND, path.total, d);
      const landed = d >= path.total ? (s - (from + path.total / SPEED)) / PULSE : -1;
      out.push({ path, l, kind: kindOf(who), alpha: leave * (1 - into), to, landed });
    }
  }
  return out;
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
    if (s >= ROLL[0]) {
      // Still rolling as it comes off the switchbacks, easing to a stop clear of the seat; then on into it.
      const u = ramp(ROLL[0], ROLL[1], s);
      const l = WAIT_L * (1 - (1 - u) * (1 - u)) + (WAY_IN.total - WAIT_L) * smooth(IN[0], IN[1], s);
      const q = at(WAY_IN, l);
      const ang = q.ang + turn(q.ang, SEATED_ANG) * smooth(0.75, 1, l / WAY_IN.total);
      // Its lamps on the tent while it waits, dimmed once it is in the seat: one of the team now, not a car on the road.
      setRover(f, q.x, q.y, ang, 0.8 - 0.5 * smooth(IN[0], IN[1] + 0.04, s) * (1 - smooth(UNMORPH[0], UNMORPH[1], s)));
    }

    // The seat camp's tent becomes the car, and its lantern Rover's. Holding the seat, the car is drawn a size
    // larger than on the road, so the member it has become reads at the size of the picture.
    const seat = f.camps[SEAT_ID];
    seat.asRover = seated(s);
    f.rover.px = lerp(1, f.viewport.phone ? SEAT_PX.phone : SEAT_PX.desktop, smooth(0, 1, seat.asRover));

    // The turns: each speaker's lantern brightens as its lights leave; each listener's answers as one lands.
    const fade = 1 - smooth(FADE[0], FADE[1], s);
    if (fade <= 0.001) return;
    for (const { who, at: from } of TURNS) {
      const speak = smooth(from - 0.015, from + 0.01, s) * (1 - smooth(from + 0.04, from + 0.09, s));
      const c = f.camps[who];
      c.lantern = lerp(c.lantern, c.shown, speak * fade);
    }
    for (const light of turnLights(s)) {
      if (light.landed >= 0) {
        const glint = 1 - smooth(0.15, 1, light.landed);
        const c = f.camps[light.to];
        if (glint > 0) c.lantern = lerp(c.lantern, c.shown, glint * 0.9 * fade);
        continue;
      }
      f.lights.push({ path: light.path, l: light.l, kind: light.kind, alpha: light.alpha * fade });
    }
  },
  draw(ctx, f) {
    const s = f.s;
    const fade = 1 - smooth(FADE[0], FADE[1], s);
    if (fade <= 0.001 || s < TURNS[0]!.at) return;
    // A landing: a soft ring of the light's own colour spreading from the listener's lantern, and gone.
    const phone = f.viewport.phone;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const light of turnLights(s)) {
      if (light.landed < 0 || light.landed > 1) continue;
      const camp = CAMPS[light.to];
      const p = f.project(camp.x, camp.y);
      if (!p) continue;
      const u = light.landed;
      const rad = (phone ? 6 : 8) + u * (phone ? 16 : 22);
      const a = (1 - u) * (1 - u) * fade;
      const name = light.kind === "asAgent" ? "violet" : "fg";
      const g = ctx.createRadialGradient(p.x, p.y, rad * 0.4, p.x, p.y, rad);
      g.addColorStop(0, ink(name, 0));
      g.addColorStop(0.75, ink(name, 0.16 * a));
      g.addColorStop(1, ink(name, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },
};
