/*
 * The imagine layer, the team half of the `problem` beat. While the single camp is on the test bench (worry.ts)
 * the others are dark. Then the other three camps light one at a time in schedule order (MOMENTS.problem.campLit),
 * the two roads draw on (the upper road from the seat camp, the lower one over the bridge to the far camp), and
 * one round of turns plays (MOMENTS.problem.turns). Each light travels for longer than a turn, so the next
 * speaker's lights are out before the last ones have landed and the lights cross: where two roads share a
 * stretch the lights ride together and part at the junction (one light becomes two), and the lower road's
 * lights cross the bridge to the camp that never hears the first speaker. No light runs where no road does.
 *
 * `roundLights` is shared with the join, which plays its round the same way.
 *
 * Under reduced motion the beat's still (its rest) shows the round's lights as they stood partway through the
 * round, far ahead of the hand lantern (walker.ts), so the still says the same thing as the motion.
 */
import { channels } from "@/lib/facts";

import type { Frame, Layer, LightKind } from "../frame";
import { lerp, smooth } from "../math";
import { beatById, MOMENTS, TURNS_PER_PASS } from "../story";
import { CAMP_ORDER, type CampId, type Channel, type Path, route } from "../world";
import { LANTERN_REST } from "./base";

const BEAT = beatById("problem");
const M = MOMENTS.problem;

/** Every road a camp's message travels, one per listener on each channel it is on, with its listener. */
export const ROUTES: Record<CampId, readonly { path: Path; to: CampId }[]> = (() => {
  const out = {} as Record<CampId, { path: Path; to: CampId }[]>;
  for (const from of CAMP_ORDER) {
    out[from] = [];
    for (const channel of Object.keys(channels) as Channel[]) {
      for (const to of channels[channel]) {
        const path = route(from, to as CampId, channel);
        if (path) out[from].push({ path, to: to as CampId });
      }
    }
  }
  return out;
})();
/** The longest road any camp speaks on: every light in a round moves at one speed, set by it. */
export const LONGEST = Math.max(...CAMP_ORDER.flatMap((id) => ROUTES[id].map((r) => r.path.total)));

/** How many turns a light is in flight for: more than one, so the lights of two speakers cross. */
const TRAVEL = 2.1;

/**
 * One round of turns over `span`, in schedule order: on its turn a camp's lantern brightens and a light
 * leaves along each of its roads, all at one speed; each fades as it arrives and the listener's lantern
 * answers with a small glint. `kindOf` gives a speaker's light kind. `lights` (0..1) scales every light.
 * `pace`: a light covers `ref` ground units in `travel` turns.
 */
export function roundLights(
  f: Frame,
  s: number,
  span: readonly [number, number],
  kindOf: (who: CampId) => LightKind,
  lights = 1,
  pace: { travel: number; ref: number } = { travel: TRAVEL, ref: LONGEST },
) {
  const turnLen = (span[1] - span[0]) / TURNS_PER_PASS;
  const speed = pace.ref / (pace.travel * turnLen);
  CAMP_ORDER.forEach((who, i) => {
    const from = span[0] + i * turnLen;
    if (s < from) return;
    const d = (s - from) * speed;
    const leave = smooth(from, from + 0.15 * turnLen, s);
    const kind = kindOf(who);
    for (const { path, to } of ROUTES[who]) {
      if (d > path.total + 0.6) {
        // Landed: a small glint that settles.
        const after = (d - path.total) / speed;
        const glint = 1 - smooth(0, 0.6 * turnLen, after);
        const c = f.camps[to];
        if (glint > 0) c.lantern = lerp(c.lantern, c.shown, glint * 0.8 * lights);
        continue;
      }
      const l = Math.min(d, path.total);
      const arrive = 1 - smooth(path.total - 0.5, path.total + 0.5, d);
      f.lights.push({ path, l, kind, alpha: lights * leave * arrive });
    }
    const speaker = f.camps[who];
    const speak = smooth(from, from + 0.15 * turnLen, s) * (1 - smooth(from + 0.5 * turnLen, from + 1.1 * turnLen, s));
    speaker.lantern = lerp(speaker.lantern, speaker.shown, speak * lights);
  });
}

/** Under reduced motion the still shows the round's lights as they stood here. */
const STILL_ROUND = M.turns[0] + 0.55 * (M.turns[1] - M.turns[0]);

export const imagineLayer: Layer = {
  id: "imagine",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
    // The camps light one at a time: the tent comes up, and the lantern flares a little as it catches.
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      const lit = M.campLit[id];
      const on = smooth(lit, lit + M.campLitSpan, s);
      const flare = smooth(lit + 0.04, lit + M.campLitSpan, s) * (1 - smooth(lit + M.campLitSpan, lit + 0.3, s));
      c.shown = on;
      c.lantern = on * (LANTERN_REST + (1 - LANTERN_REST) * flare);
    }
    // The roads draw on, at full ink as they go.
    const drawn = smooth(M.roads[0], M.roads[1], s);
    const ink = smooth(M.roads[0] - 0.02, M.roads[0] + 0.06, s);
    f.roadsDrawn.town = drawn;
    f.roadsDrawn.pod = drawn;
    f.roadsDrawn.bridge = drawn;
    f.roads.town = ink;
    f.roads.pod = ink;
    f.roads.bridge = ink;
    // One round of turns, its lights crossing. They ease in from silence and the last ones land before the walker
    // reaches the junction.
    const at = f.reduced && s >= BEAT.rest - 0.01 ? STILL_ROUND : s;
    if (at < M.turns[0]) return;
    roundLights(f, at, M.turns, () => "team");
  },
};
