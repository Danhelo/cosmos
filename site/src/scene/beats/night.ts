/*
 * The night layer: the hand-off from the example to Start. Over MOMENTS.night.fold the example's names,
 * loops, rings and light fade, the figure's lines fold flat onto one axis (7f1141a sky.ts folded(): a trunk,
 * then two branches leaving it) and level out, and the figure sinks into the star field: it shrinks and dims
 * until it is gone among the stars. The sky is already the page colour (MOMENTS.study.sky), and only stars are
 * left as Start rises in.
 *
 * It draws the example's own figure (example.ts drawNamed), so the hand-over at the fold's start is exact.
 * Under reduced motion the night's still is STORY_END: only stars.
 */
import type { Layer } from "../frame";
import { smooth } from "../math";
import { MOMENTS, STORY_END } from "../story";
import { drawNamed, exampleState } from "./example";

const [A, B] = MOMENTS.night.fold;

export const nightLayer: Layer = {
  id: "night",
  span: [A, STORY_END],
  draw(ctx, f) {
    const s = f.s;
    // Story time stops at STORY_END (= B): the folded figure is still drawn there, and scrolls away with the stage.
    if (s > B) return;
    // The names, loops and rings go first; only then does the figure fold, and it sinks as the fold ends.
    const gone = smooth(A, A + (B - A) * 0.3, s);
    const fold = smooth(A + (B - A) * 0.22, A + (B - A) * 0.8, s);
    // It sinks all the way into the stars before Start's top reaches the screen, so nothing of it is carried
    // up behind Start's words when the stage unpins.
    const sink = smooth(A + (B - A) * 0.45, B, s);
    drawNamed(ctx, f, exampleState(f), { fold, sink, gone });
  },
};
