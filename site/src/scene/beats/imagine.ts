/*
 * The imagine layer (unit A): a calm team at work. The four camps light one at a time in schedule order
 * (story.ts MOMENTS.imagine.campLit), the two roads draw on (the upper road from Alice, the lower one
 * from Bob over the bridge to Dave), then one run of turns plays (turnAt: 3 rounds of Alice, Bob, Carol,
 * Dave). On its turn a camp's lantern brightens and a white light leaves along each road it is on, to
 * each of the others there: Alice only on the upper road, Dave only on the lower one, Bob and Carol on
 * both. No light ever runs between Alice and Dave, because no road does.
 *
 * Under reduced motion the still (the beat's rest) holds one turn with its lights at mid-road.
 */
import { channels } from "@/lib/facts";

import type { Frame, Layer, Light } from "../frame";
import { lerp, smooth } from "../math";
import { beatById, MOMENTS, turnAt } from "../story";
import { CAMP_ORDER, type CampId, type Channel, type Path, route } from "../world";
import { LANTERN_REST } from "./base";

const BEAT = beatById("imagine");
const M = MOMENTS.imagine;

/** Every road a camp's message travels, one per listener on each channel it is on. */
export const ROUTES: Record<CampId, readonly Path[]> = (() => {
  const out = {} as Record<CampId, Path[]>;
  for (const from of CAMP_ORDER) {
    out[from] = [];
    for (const channel of Object.keys(channels) as Channel[]) {
      for (const to of channels[channel]) {
        const path = route(from, to, channel);
        if (path) out[from].push(path);
      }
    }
  }
  return out;
})();
const LONGEST = Object.fromEntries(CAMP_ORDER.map((id) => [id, Math.max(...ROUTES[id].map((p) => p.total))])) as Record<
  CampId,
  number
>;

/**
 * One turn: `who` speaks, `p` (0..1) through the turn. The speaker's lantern brightens and a light leaves
 * along each of its roads, all at one speed, so where two roads share a stretch the lights ride together
 * and part where the road splits; each fades as it arrives, and the listener's lantern answers with a
 * small glint. `still` puts every light at mid-road (reduced motion).
 */
export function speakTurn(f: Frame, who: CampId, p: number, kind: Light["kind"] = "team", alpha = 1, still = false) {
  const go = smooth(0.06, 0.94, p);
  const d = go * LONGEST[who];
  const leave = still ? 1 : smooth(0, 0.1, p);
  for (const path of ROUTES[who]) {
    const l = still ? path.total * 0.5 : Math.min(d, path.total);
    const arrive = still ? 1 : 1 - smooth(path.total - 0.5, path.total, d);
    f.lights.push({ path, l, kind, alpha: alpha * arrive * leave });
  }
  const speaker = f.camps[who];
  const speak = still ? 1 : smooth(0, 0.12, p) * (1 - smooth(0.5, 1, p));
  speaker.lantern = lerp(speaker.lantern, speaker.shown, speak * alpha);
}

export const imagineLayer: Layer = {
  id: "imagine",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
    // The camps light one at a time: the tent and name come up, and the lantern flares a little as it catches.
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
    // One run of turns. They ease in from silence and the last one settles before the beat hands over.
    const turn = turnAt(s);
    if (!turn) return;
    const ends = smooth(M.turns[0], M.turns[0] + 0.04, s) * (1 - smooth(M.turns[1] - 0.03, M.turns[1], s));
    speakTurn(f, turn.who, turn.p, "team", f.reduced ? 1 : ends, f.reduced);
  },
};
