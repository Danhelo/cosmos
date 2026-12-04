/*
 * The base layer (unit "stage"): the approach road, the four camps and their names, and the rover's
 * default pose (arriving up the approach road to Alice's camp during the descent). Beat layers that
 * run after it override the pose, warmth and fills.
 */
import { team } from "@/lib/facts";

import { FONT, ink, strokePath } from "../draw";
import type { Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { STORY_END } from "../story";
import { at, CAMP_ORDER, CAMPS, ROADS } from "../world";
import { ledgerBox } from "./fork";

const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;

/**
 * A camp as a field-notebook mark: an open A-frame seen a little from the side, its ridge pole running
 * back to the rear frame, two guy lines pegged to the ground, and no base or inner stroke, so it reads
 * as a sketch of a tent and never as a sign. `r` is its unit (about a third of its width). `side` is
 * where the name goes; the camp's fire sits on the other side.
 */
function tent(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const A = { x: x - 0.25 * r, y: y - 1.05 * r };
  const L = { x: x - 0.95 * r, y: y + 0.55 * r };
  const R = { x: x + 0.45 * r, y: y + 0.55 * r };
  const back = { x: 0.8 * r, y: -0.28 * r };
  const A2 = { x: A.x + back.x, y: A.y + back.y };
  const R2 = { x: R.x + back.x, y: R.y + back.y };
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // The cloth: the front and the side, in page colour, so the land's lines do not run through it.
  ctx.beginPath();
  ctx.moveTo(L.x, L.y);
  ctx.lineTo(A.x, A.y);
  ctx.lineTo(A2.x, A2.y);
  ctx.lineTo(R2.x, R2.y);
  ctx.lineTo(R.x, R.y);
  ctx.closePath();
  ctx.fillStyle = ink("bg");
  ctx.fill();
  // The frame: front legs, ridge pole, rear leg.
  ctx.beginPath();
  ctx.moveTo(L.x, L.y);
  ctx.lineTo(A.x, A.y);
  ctx.lineTo(R.x, R.y);
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(A2.x, A2.y);
  ctx.lineTo(R2.x, R2.y);
  ctx.strokeStyle = ink("fg", 0.9);
  ctx.lineWidth = 1.25;
  ctx.stroke();
  // Guy lines from each apex to a peg, and the pegs as short ticks.
  const pegL = { x: L.x - 0.75 * r, y: L.y + 0.05 * r };
  const pegR = { x: R2.x + 0.75 * r, y: R2.y - 0.05 * r };
  ctx.beginPath();
  ctx.moveTo(A.x, A.y);
  ctx.lineTo(pegL.x, pegL.y);
  ctx.moveTo(A2.x, A2.y);
  ctx.lineTo(pegR.x, pegR.y);
  ctx.strokeStyle = ink("fg", 0.45);
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.beginPath();
  for (const p of [pegL, pegR]) {
    ctx.moveTo(p.x - 0.12 * r, p.y - 0.3 * r);
    ctx.lineTo(p.x + 0.12 * r, p.y + 0.12 * r);
  }
  ctx.strokeStyle = ink("fg", 0.7);
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** Left and right reach of the tent and its guy lines from the camp's centre, in units of r. */
const TENT_REACH = { left: 1.75, right: 2.05 } as const;

/**
 * A camp's fire, lit when the claim reached it (0..1): a ring of six stones, and inside it a small
 * flame of two amber strokes that flickers while the page rests (still under reduced motion).
 */
function fire(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lit: number, t: number, seed: number) {
  if (lit < 0.01) return;
  const ring = 0.42 * r;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    // The ring is seen from a little above: flattened to 60% of its height.
    const sx = x + Math.cos(a) * ring;
    const sy = y + Math.sin(a) * ring * 0.6;
    const ta = a + Math.PI / 2;
    const half = 0.13 * r;
    ctx.moveTo(sx - Math.cos(ta) * half, sy - Math.sin(ta) * half * 0.6);
    ctx.lineTo(sx + Math.cos(ta) * half, sy + Math.sin(ta) * half * 0.6);
  }
  ctx.strokeStyle = ink("amber", 0.75 * lit);
  ctx.lineWidth = 1.25;
  ctx.stroke();
  // The flame: a tall stroke and a short one leaning off it, both breathing on their own clocks.
  const h1 = r * (0.95 + 0.12 * Math.sin(t * 6.1 + seed) + 0.06 * Math.sin(t * 13.7 + seed * 2));
  const h2 = r * (0.55 + 0.1 * Math.sin(t * 7.9 + seed * 3));
  const sway = 0.08 * r * Math.sin(t * 3.3 + seed);
  ctx.beginPath();
  ctx.moveTo(x - 0.06 * r, y);
  ctx.quadraticCurveTo(x - 0.18 * r, y - h1 * 0.5, x + sway, y - h1 * lit);
  ctx.moveTo(x + 0.12 * r, y);
  ctx.quadraticCurveTo(x + 0.26 * r, y - h2 * 0.45, x + 0.14 * r + sway * 0.6, y - h2 * lit);
  ctx.strokeStyle = ink("amber", lit);
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** The rover's pose on the approach road at story time s: arriving at Alice's camp during the descent. */
export function approachPose(s: number) {
  const arrive = smooth(0, 1.2, s);
  const l = lerp(ROADS.approach.total - 6, ROADS.approach.total, arrive);
  return { l, ...at(ROADS.approach, l) };
}

export const baseLayer: Layer = {
  id: "base",
  span: [0, STORY_END],
  update(f) {
    const q = approachPose(f.s);
    f.rover = { path: ROADS.approach, l: q.l, x: q.x, y: q.y, ang: q.ang, lift: 0, alpha: 1, live: true, reverse: false };
  },
  draw(ctx, f) {
    // Only the road the rover has driven: behind it, as far as it has come. Roads ahead are never drawn.
    const driven = approachPose(f.s).l;
    strokePath(ctx, f, ROADS.approach, 0, driven, ink("fg", 0.5 + 0.2 * f.land), 1.25);
    // Camps and names come in only once the map is mostly down, never on the tilted haze.
    const shown = smooth(0.3, 0.75, f.land);
    if (shown < 0.01) return;
    const phone = f.viewport.phone;
    const q = f.viewport.quiet;
    const px = phone ? 13 : 15;
    ctx.font = FONT.sans(px);
    ctx.textBaseline = "middle";
    ctx.globalAlpha = shown;
    // Where the rover stands, so a name never sits under it (it parks beside Carol at each branch's end).
    const rv = f.rover.alpha > 0.3 ? f.project(f.rover.x, f.rover.y, f.rover.lift) : null;
    for (const id of CAMP_ORDER) {
      const c = CAMPS[id];
      const p = f.project(c.x, c.y);
      if (!p) continue;
      const r = phone ? clamp(p.k * 0.24, 5.4, 6.2) : clamp(p.k * 0.3, 6.6, 7.6);
      const fill = f.reached[id];
      // A camp the camera carries under the evidence ledger gives way to it, as the roads do.
      const lb = ledgerBox;
      const under =
        lb.w > 0 && p.x > lb.x - 90 && p.x < lb.x + lb.w + 90 && p.y > lb.y - 24 && p.y < lb.y + lb.h + 24;
      ctx.globalAlpha = shown * (under ? 1 - lb.opacity : 1);
      if (ctx.globalAlpha < 0.01) continue;
      tent(ctx, p.x, p.y, r);

      // The name sits on the camp's side, 8 px off the tent's guy lines, unless the other side is clearer.
      const name = NAMES[id];
      const w = ctx.measureText(name).width;
      const off = (side: -1 | 1) => (side < 0 ? TENT_REACH.left : TENT_REACH.right) * r + 8;
      const boxAt = (side: -1 | 1) => {
        const x = side < 0 ? p.x - off(side) - w : p.x + off(side);
        return { x, y: p.y - px * 0.7, w, h: px * 1.4 };
      };
      // Off the screen or under the copy costs most, under the rover less.
      const cost = (b: { x: number; y: number; w: number; h: number }) =>
        ((q.w > 0 && b.x < q.x + q.w && b.x + b.w > q.x && b.y < q.y + q.h && b.y + b.h > q.y) ||
        b.x < 8 ||
        b.x + b.w > f.viewport.width - 8
          ? 2
          : 0) +
        (rv !== null && b.x < rv.x + 18 && b.x + b.w > rv.x - 18 && b.y < rv.y + 18 && b.y + b.h > rv.y - 18 ? 1 : 0);
      let side = c.side;
      if (cost(boxAt(side < 0 ? 1 : -1)) < cost(boxAt(side))) side = side < 0 ? 1 : -1;
      ctx.textAlign = side < 0 ? "right" : "left";
      // Knocked out of whatever road runs under it (page colour, like a map's label), then lettered.
      const tx = p.x + off(side) * side;
      // The fire is lit in front of the tent, on the side away from the name (and its tally).
      fire(ctx, p.x - side * 1.25 * r, p.y + 1.75 * r, r * 1.2, fill, f.t, CAMP_ORDER.indexOf(id) * 1.7);
      ctx.lineJoin = "round";
      ctx.strokeStyle = ink("bg", 0.92);
      ctx.lineWidth = 5;
      ctx.strokeText(name, tx, p.y);
      ctx.fillStyle = ink("fg");
      ctx.fillText(name, tx, p.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
  },
};
