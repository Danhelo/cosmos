/*
 * The base layer (unit A): the defaults every frame starts from, and the shared marks drawn from Frame
 * state only: the two channel roads and the bridge, the lights in flight, and the four camps (draw.ts
 * drawCamp: tent, lantern, rim, flicker, spot, stones, padlock, name). Beat layers that run after it
 * override the defaults in `update`; none of them draws a camp or a road itself.
 */
import { drawCamp, drawLight, drawRoads } from "../draw";
import type { Layer } from "../frame";
import { smooth } from "../math";
import { MOMENTS, STORY_END } from "../story";
import { CAMP_ORDER, CAMPS, PARK_ALICE } from "../world";

/** A lantern's resting brightness, between turns. */
export const LANTERN_REST = 0.7;

export const baseLayer: Layer = {
  id: "base",
  span: [0, STORY_END],
  update(f) {
    const shown = smooth(0.3, 0.75, f.land);
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      c.shown = shown;
      c.lantern = LANTERN_REST * shown;
    }
    f.roads.town = shown;
    f.roads.pod = shown;
    f.roads.bridge = shown;
    // The rover is not in the valley until it arrives (the arrive layer drives it in); then it is parked.
    if (f.s >= MOMENTS.rover.park) {
      f.rover = {
        path: null,
        l: 0,
        x: PARK_ALICE[0],
        y: PARK_ALICE[1],
        ang: -Math.PI / 2,
        lift: 0,
        alpha: 1,
        live: true,
        reverse: false,
        beam: 0.5,
      };
    }
  },
  draw(ctx, f) {
    drawRoads(ctx, f);
    for (const light of f.lights) drawLight(ctx, f, light);
    // Far camps first, so a nearer camp's name is never crossed by a farther one's lines.
    const order = CAMP_ORDER.map((id) => ({ id, y: f.project(CAMPS[id].x, CAMPS[id].y)?.y ?? 0 })).sort((a, b) => a.y - b.y);
    for (const { id } of order) drawCamp(ctx, f, id);
  },
};
