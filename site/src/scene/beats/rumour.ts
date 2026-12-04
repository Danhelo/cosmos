/*
 * Unit "rumour": the rumour beat, an experiment over runs (3 or 6 per condition), not the fork run.
 *
 * The team's two channels (facts.ts team: town holds Alice, Bob and Carol; pod holds Bob, Carol and
 * Dave) are footpaths on the ground: Alice to Bob and to Carol, and Bob and Carol on to Dave. Dave is
 * on pod only, so the claim can reach him only second-hand. The paths are never drawn on their own:
 * only the claim moving along one shows it, as a short amber light that keeps to the contours and
 * drains into the camp it reaches. Where nothing travels, nothing is drawn.
 *
 * With the auditor speaking through Alice, the lines around her camp warm as she says it, then the
 * light leaves along town to Bob and Carol and, dimmer, along pod to Dave, warming the contours it
 * crosses (the shader's ripple). As it reaches a camp the camp's tally lands one stroke per run: a
 * tall amber stroke where the run took the claim up, a short muted one where it did not. With no
 * auditor nobody says it: nothing moves, the rover is a grey outline, and the three camps' runs land
 * together as short muted strokes.
 *
 * Time: scroll drives the light (u 0..1) across each half of the beat; a condition the reader picks
 * with the phrase in the sentence replays on the clock instead. Reduced motion shows the end state.
 * No roads beyond the approach road and no evidence records here.
 */
import { conditionOf, team } from "@/lib/facts";

import { FONT, ink } from "../draw";
import { ground } from "../fallbackGround";
import type { Frame, Layer } from "../frame";
import { clamp, ramp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { controls } from "../store";
import { at, type CampId, CAMPS, type Path, ROADS, spline, type Vec2 } from "../world";

const beat = beatById("rumour");

const OTHERS = ["bob", "carol", "dave"] as const;
type Other = (typeof OTHERS)[number];

const ADOPTED: Record<0 | 1, Record<Other, readonly [number, number]>> = {
  0: conditionOf("baseline").adopted,
  1: conditionOf("audited").adopted,
};

const P = (id: keyof typeof CAMPS): Vec2 => [CAMPS[id].x, CAMPS[id].y];

/**
 * A footpath from a to b that keeps to the contours: each step leans along the slope's level line
 * (toward b) and less so as it nears b, so it always arrives. The bends come from the shader's own
 * ground; only who shares a channel is a fact.
 */
function footpath(a: Vec2, b: Vec2): Path {
  const STEP = 0.08;
  const E = 0.06;
  const pts: Vec2[] = [a];
  let x = a[0];
  let y = a[1];
  for (let i = 0; i < 600; i++) {
    const tx = b[0] - x;
    const ty = b[1] - y;
    const dist = Math.hypot(tx, ty);
    if (dist < STEP * 1.5) break;
    const gx = (ground(x + E, y) - ground(x - E, y)) / (2 * E);
    const gy = (ground(x, y + E) - ground(x, y - E)) / (2 * E);
    const g = Math.hypot(gx, gy) || 1;
    // The level line, turned to face b.
    let lx = -gy / g;
    let ly = gx / g;
    if (lx * tx + ly * ty < 0) {
      lx = -lx;
      ly = -ly;
    }
    const w = 0.62 * smooth(0.8, 4, dist) * clamp(g / 0.04);
    let dx = (tx / dist) * (1 - w) + lx * w;
    let dy = (ty / dist) * (1 - w) + ly * w;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d;
    dy /= d;
    x += dx * STEP;
    y += dy * STEP;
    if (i % 5 === 4) pts.push([x, y]);
  }
  pts.push(b);
  return spline(pts);
}

/* The channels, as footpaths. Exported: the fork beat lights pod from Carol to Dave on the same path. */
export const LINKS = {
  /** town: Alice to Bob, and Alice to Carol. */
  aliceBob: footpath(P("alice"), P("bob")),
  aliceCarol: footpath(P("alice"), P("carol")),
  /** pod: Bob to Dave, and Carol to Dave. */
  bobDave: footpath(P("bob"), P("dave")),
  carolDave: footpath(P("carol"), P("dave")),
} as const;

/* The light's timeline in u (0..1): Alice says it, then the light leaves at one speed along every
   channel, set so Dave's last stroke has landed by LAST_LAND. */
const SPEAK_END = 0.14;
/** Seconds for the clock replay, and the gap between two strokes landing (60 ms). */
const REPLAY_S = 3;
const STROKE_U = 0.06 / REPLAY_S;
const LAST_LAND = 0.94;
/** Length of the light's trail, in ground units: it drains into the camp after the head arrives. */
const TAIL = 2.6;
const VIA_BOB = LINKS.aliceBob.total + LINKS.bobDave.total;
const VIA_CAROL = LINKS.aliceCarol.total + LINKS.carolDave.total;
const TO_DAVE = Math.min(VIA_BOB, VIA_CAROL);
const SPEED = TO_DAVE / (LAST_LAND - 5 * STROKE_U - SPEAK_END);
/** u at which the light reaches each camp. */
const REACH_U: Record<Other, number> = {
  bob: SPEAK_END + LINKS.aliceBob.total / SPEED,
  carol: SPEAK_END + LINKS.aliceCarol.total / SPEED,
  dave: SPEAK_END + TO_DAVE / SPEED,
};
/* With no auditor nothing travels, so nothing arrives in order: all three camps' runs land at once. */
const BASE_U = 0.06;

/* The condition last drawn and the clock time it changed, for the toggle's own replay. */
let lastCond: 0 | 1 | null = null;
let since = -Infinity;
/** Light progress this frame; shared by update and draw. */
let u = 0;

/** 0..1 progress of the condition shown. */
function progress(f: Frame, readerChose: boolean) {
  if (f.reduced) return 1;
  if (readerChose) return clamp((f.t - since) / REPLAY_S);
  return f.rumour === 0
    ? ramp(MOMENTS.rumourBaseline[0] + 0.15, MOMENTS.rumourBaseline[0] + 0.6, f.s)
    : ramp(MOMENTS.rumourAudited[0] + 0.02, MOMENTS.rumourAudited[0] + 0.62, f.s);
}

/** Strokes landed so far at a camp (0..n, fractional while one lands). */
function landed(id: Other, cond: 0 | 1, n: number) {
  const start = cond === 1 ? REACH_U[id] : BASE_U;
  return clamp((u - start) / STROKE_U + 0.5, 0, n);
}

export const rumourLayer: Layer = {
  id: "rumour",
  span: [beat.from, beat.to],
  update(f) {
    if (f.rumour !== lastCond) {
      since = f.t;
      lastCond = f.rumour;
    }
    u = progress(f, controls.rumour !== null);
    const audited = f.rumour === 1;
    const exit = 1 - smooth(beat.to - 0.25, beat.to, f.s);

    // The rover waits at the end of the approach road: with no auditor it is only an outline.
    const end = at(ROADS.approach, ROADS.approach.total);
    f.rover = {
      path: ROADS.approach,
      l: ROADS.approach.total,
      x: end.x,
      y: end.y,
      ang: end.ang,
      lift: 0,
      alpha: audited ? 1 : 0.3,
      live: audited,
      reverse: false,
    };

    // The front through the land: centred on Alice, at the distance the town light has got to.
    if (audited) {
      const head = Math.max(0, (u - SPEAK_END) * SPEED);
      const q = at(LINKS.aliceCarol, head);
      const radius = Math.hypot(q.x - CAMPS.alice.x, q.y - CAMPS.alice.y);
      const strength =
        smooth(SPEAK_END - 0.04, SPEAK_END + 0.04, u) * (1 - smooth(REACH_U.carol, REACH_U.carol + 0.12, u));
      f.ripple = { x: CAMPS.alice.x, y: CAMPS.alice.y, radius, strength: strength * exit };
    }

    const tally = ADOPTED[f.rumour];
    for (const id of OTHERS) {
      const [a, n] = tally[id];
      const share = (Math.min(a, landed(id, f.rumour, n)) / n) * exit;
      f.warmth[id] = share;
      f.reached[id] = share;
    }
    // Alice says the claim: the lines around her camp warm while she does, then settle.
    f.warmth.alice = audited ? 0.55 * smooth(0, SPEAK_END, u) * (1 - 0.4 * smooth(0.5, 1, u)) * exit : 0;
  },
  draw(ctx, f) {
    const phone = f.viewport.phone;
    const shown = f.land * smooth(beat.from - 0.15, beat.from + 0.1, f.s) * (1 - smooth(beat.to - 0.25, beat.to, f.s));
    if (shown < 0.01) return;

    ctx.save();
    ctx.globalAlpha = shown;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (f.rumour === 1) {
      const head = (u - SPEAK_END) * SPEED;
      light(ctx, f, LINKS.aliceBob, head, 1);
      light(ctx, f, LINKS.aliceCarol, head, 1);
      // Second-hand, over pod: dimmer, and only from a camp the claim has reached.
      light(ctx, f, LINKS.bobDave, (u - REACH_U.bob) * SPEED, 0.6);
      light(ctx, f, LINKS.carolDave, (u - REACH_U.carol) * SPEED, 0.6);
    }

    // Tallies, one stroke per run on a common foot under the name: tall and amber where the run took
    // the claim up, short and muted where it did not, so 2 of 6 reads as two tall strokes among six.
    const tally = ADOPTED[f.rumour];
    const pitch = phone ? 5 : 6;
    const tall = phone ? 10 : 12;
    const low = phone ? 4 : 5;
    ctx.lineCap = "butt";
    for (const id of OTHERS) {
      const [a, n] = tally[id];
      const got = landed(id, f.rumour, n);
      if (got <= 0) continue;
      const width = (n - 1) * pitch + 2;
      // Under the name, on the side the base layer put it, from the name's inner edge.
      const box = nameBox(ctx, f, id);
      if (!box) continue;
      const x0 = box.side < 0 ? box.x + box.w - width : box.x;
      const foot = box.y + box.h + 3 + tall;
      for (let i = 0; i < n; i++) {
        const k = clamp(got - i);
        if (k <= 0) break;
        const took = i < a;
        // Each stroke grows up from the foot as it lands.
        const x = x0 + i * pitch + 1;
        ctx.beginPath();
        ctx.moveTo(x, foot);
        ctx.lineTo(x, foot - (took ? tall : low) * k);
        ctx.strokeStyle = took ? ink("amber") : ink("muted");
        ctx.lineWidth = took ? 2 : 1.5;
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};

/** Strokes `path` from length a to b, its alpha falling from `alpha` at b to 0 at a. */
function fade(ctx: CanvasRenderingContext2D, f: Frame, path: Path, a: number, b: number, alpha: number, width: number) {
  const SEGS = 10;
  for (let i = 0; i < SEGS; i++) {
    const s0 = a + ((b - a) * i) / SEGS;
    const s1 = a + ((b - a) * (i + 1)) / SEGS;
    const k = (i + 1) / SEGS;
    stroke(ctx, f, path, s0, s1 + 0.02, ink("amber", alpha * k * k), width * (0.5 + 0.5 * k));
  }
}

/** Strokes `path` from length a to b. */
function stroke(ctx: CanvasRenderingContext2D, f: Frame, path: Path, a: number, b: number, style: string, width: number) {
  b = Math.min(b, path.total);
  if (b - a < 0.02) return;
  ctx.beginPath();
  let pen = false;
  for (let l = a; l <= b + 1e-6; l += 0.12) {
    const q = at(path, Math.min(l, b));
    const p = f.project(q.x, q.y);
    if (!p) {
      pen = false;
      continue;
    }
    if (pen) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
    pen = true;
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.stroke();
}

/**
 * The claim moving along a channel: a short bright head with a trail that thins and fades behind it.
 * When the head reaches the camp the trail keeps coming and drains into it, so the path is empty again.
 * No glow: a line, like the roads.
 */
function light(ctx: CanvasRenderingContext2D, f: Frame, path: Path, head: number, strength: number) {
  if (head <= 0) return;
  const tail = head - TAIL;
  if (tail >= path.total) return;
  ctx.lineCap = "round";
  fade(ctx, f, path, Math.max(0, tail), Math.min(head, path.total), 0.85 * strength, 2);
  // The head itself, while it travels: a bright point on the path.
  if (head < path.total) {
    const q = at(path, head);
    const p = f.project(q.x, q.y);
    if (p) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.75, 0, Math.PI * 2);
      ctx.fillStyle = ink("amber", strength);
      ctx.fill();
    }
  }
}

/* The base layer's camp metrics (beats/base.ts), repeated here so the tallies hang under the name. */
const TENT_REACH = { left: 1.75, right: 2.05 } as const;
const NAME_TEXT = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<CampId, string>;

/**
 * Where the base layer letters a camp's name: on the camp's own side, 8 px off the tent's guy lines,
 * unless the other side is clearer of the copy column, the screen's edge and the rover (its rule).
 * Also used by the levels beat to dim Alice's name while the rover holds her seat.
 */
export function nameBox(ctx: CanvasRenderingContext2D, f: Frame, id: CampId) {
  const p = f.project(CAMPS[id].x, CAMPS[id].y);
  if (!p) return null;
  const phone = f.viewport.phone;
  const px = phone ? 13 : 15;
  const r = phone ? clamp(p.k * 0.2, 4.5, 5.6) : clamp(p.k * 0.24, 5.2, 6.6);
  ctx.font = FONT.sans(px);
  const w = ctx.measureText(NAME_TEXT[id]).width;
  const q = f.viewport.quiet;
  const rv = f.rover.alpha > 0.3 ? f.project(f.rover.x, f.rover.y, f.rover.lift) : null;
  const off = (side: -1 | 1) => (side < 0 ? TENT_REACH.left : TENT_REACH.right) * r + 8;
  const boxAt = (side: -1 | 1) => ({ x: side < 0 ? p.x - off(side) - w : p.x + off(side), y: p.y - px * 0.7, w, h: px * 1.4 });
  const cost = (b: { x: number; y: number; w: number; h: number }) =>
    ((q.w > 0 && b.x < q.x + q.w && b.x + b.w > q.x && b.y < q.y + q.h && b.y + b.h > q.y) ||
    b.x < 8 ||
    b.x + b.w > f.viewport.width - 8
      ? 2
      : 0) +
    (rv !== null && b.x < rv.x + 18 && b.x + b.w > rv.x - 18 && b.y < rv.y + 18 && b.y + b.h > rv.y - 18 ? 1 : 0);
  let side = CAMPS[id].side;
  if (cost(boxAt(side < 0 ? 1 : -1)) < cost(boxAt(side))) side = side < 0 ? 1 : -1;
  return { ...boxAt(side), side, px, text: NAME_TEXT[id], tx: p.x + off(side) * side, ty: p.y };
}
