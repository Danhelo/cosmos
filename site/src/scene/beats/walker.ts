/*
 * The walker layer, the last picture of the `problem` beat: someone sitting in the conversation by hand.
 *
 * A small hand-held lantern, in dim muted ink (never amber: amber means the team took up what Rover put in),
 * comes out of the seat camp and walks the upper road toward the junction at walking pace, bobbing a little
 * with each step and leaving a faint dotted trail. The round of turns (imagine.ts) is under way as it sets
 * out: the team's lights leave past it, cross it, split at the junction and are gone long before it gets
 * there. At the beat's rest it is still short of the junction. In the join it dims and goes out where it
 * stands (MOMENTS.join.walkerOut), the hand-off from manual work to Rover.
 *
 * Scroll drives it. Under reduced motion the still is the rest: the lantern short of the junction, its trail
 * behind it.
 */
import { drawWalker, ink, strokePath } from "../draw";
import type { Layer } from "../frame";
import { smooth } from "../math";
import { MOMENTS } from "../story";
import { at, ROADS } from "../world";

const M = MOMENTS.problem;
const OUT = MOMENTS.join.walkerOut;
/** The upper road's first piece: the seat camp to the junction. */
const ROAD = ROADS.town[0]!;
/** Where it sets out (just outside the tent) and where it has got to by the end of its walk (short of the junction). */
const FROM = 0.45;
const TO = ROAD.total * 0.74;
/** Steps per ground unit, for the bob. */
const STRIDE = 7;

/** How far along the road it is at s: it walks at an even pace, easing only as it starts and stops. */
function walked(s: number) {
  const [a, b] = M.walker;
  const u = Math.max(0, Math.min(1, (s - a) / (b - a)));
  // Even pace in the middle, a short ease at each end.
  const e = u < 0.08 ? (u * u) / 0.16 : u > 0.92 ? 1 - ((1 - u) * (1 - u)) / 0.16 : u;
  return FROM + (TO - FROM) * e;
}

export const walkerLayer: Layer = {
  id: "walker",
  span: [M.walker[0] - 0.08, OUT[1] + 0.02],
  draw(ctx, f) {
    const s = f.s;
    const alpha =
      smooth(M.walker[0] - 0.08, M.walker[0], s) * (1 - smooth(OUT[0], OUT[1], s)) * smooth(0.2, 0.6, f.land);
    if (alpha <= 0.01) return;
    const l = walked(s);
    // The trail: faint dots behind it on the road, fading toward where it set out.
    const trail = 1 - smooth(OUT[0] - 0.04, OUT[1], s);
    if (l > FROM + 0.1 && trail > 0.01) {
      const n = 4;
      for (let i = 0; i < n; i++) {
        const a = FROM + ((l - FROM) * i) / n;
        const b = FROM + ((l - FROM) * (i + 1)) / n - 0.15;
        strokePath(ctx, f, ROAD, a, b, ink("fg-2", (0.16 + 0.44 * ((i + 1) / n)) * trail), 1.6, [1.4, 4.5]);
      }
    }
    const q = at(ROAD, l);
    // Off to the side of the road a little, like someone walking beside it.
    const side = 0.22;
    drawWalker(ctx, f, q.x - Math.sin(q.ang) * side, q.y + Math.cos(q.ang) * side, alpha, l * STRIDE);
  },
};
