/*
 * The wait layer (unit B). "And you may never see it happen."
 *
 * The claim and its ghosts have dissolved (the worry layer runs on into this beat to fade them, before
 * either reaches a camp). Every camp's gate now carries a padlock with two shackles, the second lock,
 * shut. Then time speeds up: the team runs its schedule again and again, quicker each pass (story.ts
 * turnAt warps time as u^2 over MOMENTS.wait.rounds), every light white. No amber appears anywhere and
 * every padlock stays shut: the valley is busy, and nothing in it answers the question.
 */
import type { Layer } from "../frame";
import { smooth } from "../math";
import { beatById, MOMENTS, turnAt } from "../story";
import { CAMP_ORDER } from "../world";
import { speakTurn } from "./imagine";

const BEAT = beatById("wait");
const M = MOMENTS.wait;

export const waitLayer: Layer = {
  id: "wait",
  span: [BEAT.from, BEAT.to],
  update(f) {
    const s = f.s;
    // The second lock on every gate, shut.
    const lock = smooth(M.padlocks[0], M.padlocks[1], s);
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      c.lock.shown = Math.max(c.lock.shown, lock);
      c.lock.open = 0;
      // Here the lock is the subject: it stands larger, and settles back before the rover comes.
      c.lock.big = lock * (1 - smooth(BEAT.to - 0.2, BEAT.to, s));
      c.toneMix = 0;
    }
    // The rounds again and again, quicker each pass; they fade in and out at the ends of the time-lapse.
    const turn = turnAt(s);
    if (!turn) return;
    const ends = smooth(M.rounds[0], M.rounds[0] + 0.06, s) * (1 - smooth(M.rounds[1] - 0.06, M.rounds[1], s));
    // The still under reduced motion: that turn's lights at mid-road.
    speakTurn(f, turn.who, turn.p, "team", f.reduced ? 1 : ends, f.reduced);
  },
};
