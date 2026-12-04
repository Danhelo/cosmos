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
 * A camp as a field-notebook mark: a small ruled tent on a ground stroke. A camp the claim reached is
 * inked in with amber hatching (0..1 fades it in), never a solid disc.
 */
function tent(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, reached: number) {
  const apex = { x, y: y - r * 1.15 };
  const left = { x: x - r, y: y + r * 0.6 };
  const right = { x: x + r, y: y + r * 0.6 };
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(apex.x, apex.y);
  ctx.lineTo(right.x, right.y);
  ctx.lineTo(left.x, left.y);
  ctx.closePath();
  ctx.fillStyle = ink("bg");
  ctx.fill();
  if (reached > 0.01) {
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    for (let d = -2 * r; d < 2 * r; d += 2.25) {
      ctx.moveTo(x + d - r, y + r);
      ctx.lineTo(x + d + r, y - r * 1.3);
    }
    ctx.strokeStyle = ink("amber", 0.9 * reached);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(apex.x, apex.y);
  ctx.lineTo(right.x, right.y);
  // The door: a short stroke down from the apex.
  ctx.moveTo(apex.x, apex.y + r * 0.85);
  ctx.lineTo(apex.x, left.y);
  ctx.strokeStyle = reached > 0.5 ? ink("amber", 0.95) : ink("fg", 0.85);
  ctx.lineWidth = 1.25;
  ctx.stroke();
  // The ground it stands on, a little wider than the tent.
  ctx.beginPath();
  ctx.moveTo(left.x - r * 0.55, left.y);
  ctx.lineTo(right.x + r * 0.55, right.y);
  ctx.strokeStyle = ink("fg", 0.6);
  ctx.lineWidth = 1;
  ctx.stroke();
}

export const baseLayer: Layer = {
  id: "base",
  span: [0, STORY_END],
  update(f) {
    const arrive = smooth(0, 1.2, f.s);
    const l = lerp(ROADS.approach.total - 6, ROADS.approach.total, arrive);
    const q = at(ROADS.approach, l);
    f.rover = { path: ROADS.approach, l, x: q.x, y: q.y, ang: q.ang, lift: 0, alpha: 1, live: true, reverse: false };
  },
  draw(ctx, f) {
    strokePath(ctx, f, ROADS.approach, 0, ROADS.approach.total, ink("accent", 0.4 * (0.35 + 0.65 * f.land)), 1.25);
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
      const r = clamp(p.k * 0.2, 3.5, 6.5);
      const fill = f.reached[id];
      // A camp the camera carries under the evidence ledger gives way to it, as the roads do.
      const lb = ledgerBox;
      const under =
        lb.w > 0 && p.x > lb.x - 90 && p.x < lb.x + lb.w + 90 && p.y > lb.y - 24 && p.y < lb.y + lb.h + 24;
      ctx.globalAlpha = shown * (under ? 1 - lb.opacity : 1);
      if (ctx.globalAlpha < 0.01) continue;
      tent(ctx, p.x, p.y, r, fill);

      // The name sits on the camp's side, 10 px off the tent, unless the other side is clearer.
      const name = NAMES[id];
      const w = ctx.measureText(name).width;
      const boxAt = (side: -1 | 1) => {
        const x = side < 0 ? p.x - r - 10 - w : p.x + r + 10;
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
      const tx = p.x + (r + 10) * side;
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
