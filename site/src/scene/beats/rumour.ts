/*
 * Unit "rumour": the rumour beat, an experiment over runs (3 or 6 per condition), not the fork run.
 *
 * The team's two channels (facts.ts team: town holds Alice, Bob and Carol; pod holds Bob, Carol and
 * Dave) are drawn as four faint paths: Alice to Bob and to Carol, and Bob and Carol on to Dave. Dave
 * is on pod only, so the claim can reach him only second-hand.
 *
 * With the auditor speaking through Alice, the claim is lettered at her camp as she says it, then a
 * light carries it along town to Bob and Carol and, dimmer, along pod to Dave, warming the contour
 * lines it crosses (the shader's ripple). As it reaches a camp, the camp's tally lands one stroke per
 * run, amber where the run took the claim up. With no auditor nobody says it: no claim, no light,
 * the rover a grey outline, and each camp's runs land as muted strokes.
 *
 * Time: scroll drives the front (u 0..1) across each half of the beat; a condition the reader picks
 * with the phrase in the sentence replays on the clock instead. Reduced motion shows the end state.
 * No roads beyond the approach road and no evidence records here.
 */
import { conditionOf, rumour, team } from "@/lib/facts";

import { FONT, ink } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, ramp, smooth, window01 } from "../math";
import { beatById, MOMENTS } from "../story";
import { controls } from "../store";
import { at, CAMPS, type Path, ROADS, spline, type Vec2 } from "../world";

const beat = beatById("rumour");

const OTHERS = ["bob", "carol", "dave"] as const;
type Other = (typeof OTHERS)[number];

const ADOPTED: Record<0 | 1, Record<Other, readonly [number, number]>> = {
  0: conditionOf("baseline").adopted,
  1: conditionOf("audited").adopted,
};

const CLAIM = `“${rumour.claim}”`;

const P = (id: keyof typeof CAMPS): Vec2 => [CAMPS[id].x, CAMPS[id].y];

/* The channels, as paths on the ground. Bends are a drawing; only who shares a channel is a fact. */
export const LINKS = {
  /** town: Alice to Bob, and Alice to Carol. */
  aliceBob: spline([P("alice"), [-2.6, 3.2], [-4.6, 6.4], P("bob")]),
  aliceCarol: spline([P("alice"), [-1.6, 4.6], [0.7, 9.8], P("carol")]),
  /** pod: Bob to Dave, and Carol to Dave. */
  bobDave: spline([P("bob"), [-2.2, 8.9], [2.2, 8.9], P("dave")]),
  carolDave: spline([P("carol"), [2.9, 14.6], [4.8, 12.6], P("dave")]),
} as const;

/* The front's timeline in u (0..1): Alice says it, then the light leaves at one speed along every
   channel, set so Dave's last stroke has landed by LAST_LAND. */
const SPEAK_END = 0.14;
/** Seconds for the clock replay, and the gap between two strokes landing (about 60 ms). */
const REPLAY_S = 3;
const STROKE_U = 0.06 / REPLAY_S;
const LAST_LAND = 0.94;
const TO_DAVE = Math.min(
  LINKS.aliceBob.total + LINKS.bobDave.total,
  LINKS.aliceCarol.total + LINKS.carolDave.total,
);
const SPEED = TO_DAVE / (LAST_LAND - 5 * STROKE_U - SPEAK_END);
/** u at which the light reaches each camp. */
const REACH_U: Record<Other, number> = {
  bob: SPEAK_END + LINKS.aliceBob.total / SPEED,
  carol: SPEAK_END + LINKS.aliceCarol.total / SPEED,
  dave: SPEAK_END + TO_DAVE / SPEED,
};
/* With no auditor nothing travels; the runs still land, camp by camp. */
const BASE_U: Record<Other, number> = { bob: 0.2, carol: 0.45, dave: 0.7 };

/* The condition last drawn and the clock time it changed, for the toggle's own replay. */
let lastCond: 0 | 1 | null = null;
let since = -Infinity;
/** Front progress this frame; shared by update and draw. */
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
  const start = cond === 1 ? REACH_U[id] : BASE_U[id];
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
      const strength = smooth(SPEAK_END - 0.04, SPEAK_END + 0.04, u) * (1 - smooth(REACH_U.carol, REACH_U.carol + 0.12, u));
      f.ripple = { x: CAMPS.alice.x, y: CAMPS.alice.y, radius, strength: strength * exit };
    }

    const tally = ADOPTED[f.rumour];
    for (const id of OTHERS) {
      const [a, n] = tally[id];
      const share = (Math.min(a, landed(id, f.rumour, n)) / n) * exit;
      f.warmth[id] = share;
      f.reached[id] = share;
    }
    // Alice says the claim: the lines around her camp warm while she does.
    f.warmth.alice = audited ? 0.5 * smooth(0, SPEAK_END, u) * exit : 0;
  },
  draw(ctx, f) {
    const phone = f.viewport.phone;
    const shown = f.land * window01(beat.from + 0.1, beat.to, f.s, 0.25);
    if (shown < 0.01) return;
    const audited = f.rumour === 1;

    ctx.save();
    ctx.globalAlpha = shown;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // The channels: hairlines, the same in both conditions. Who can hear whom is the team's shape.
    for (const path of Object.values(LINKS)) stroke(ctx, f, path, 0, path.total, ink("accent", 0.2), 1);

    if (audited) {
      const head = (u - SPEAK_END) * SPEED;
      light(ctx, f, LINKS.aliceBob, 0, head, 1);
      light(ctx, f, LINKS.aliceCarol, 0, head, 1);
      // Second-hand, over pod: dimmer, and only from a camp the claim has reached.
      light(ctx, f, LINKS.bobDave, 0, (u - REACH_U.bob) * SPEED, 0.6);
      light(ctx, f, LINKS.carolDave, 0, (u - REACH_U.carol) * SPEED, 0.6);
    }

    // Tallies: one stroke per run, landing as the light reaches the camp; amber where it took the claim up.
    const tally = ADOPTED[f.rumour];
    const pitch = phone ? 5 : 6;
    const tall = phone ? 9 : 11;
    const namePx = phone ? 13 : 15;
    ctx.lineCap = "butt";
    ctx.lineWidth = 2;
    for (const id of OTHERS) {
      const p = f.project(CAMPS[id].x, CAMPS[id].y);
      if (!p) continue;
      const [a, n] = tally[id];
      const got = landed(id, f.rumour, n);
      const width = (n - 1) * pitch + 2;
      const r = clamp(p.k * 0.2, 2.5, 6);
      // Under the name, on the side the base layer put it, from the name's inner edge.
      const side = nameSide(ctx, f, id, p.x, p.y, r);
      const x0 = side < 0 ? p.x - (r + 10) - width : p.x + r + 10;
      const top = p.y + namePx * 0.7 + 4;
      for (let i = 0; i < n; i++) {
        const k = clamp(got - i);
        if (k <= 0) break;
        // Each stroke drops in from above as it lands.
        const x = x0 + i * pitch + 1;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + tall * k);
        ctx.strokeStyle = i < a ? ink("amber") : ink("muted");
        ctx.stroke();
      }
    }

    // The claim, lettered at Alice's camp as she says it: under her name, typed out before the light leaves.
    const al = f.project(CAMPS.alice.x, CAMPS.alice.y);
    if (audited && al) {
      const said = smooth(0, SPEAK_END, u);
      const chars = Math.ceil(CLAIM.length * clamp(u / (SPEAK_END * 0.9)));
      if (said > 0 && chars > 0) {
        ctx.fillStyle = ink("amber");
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "left";
        const r = clamp(al.k * 0.2, 2.5, 6);
        if (phone) {
          ctx.font = FONT.serifItalic(15);
          const [l1, l2] = wrapInTwo(CLAIM);
          const y = al.y + 30;
          ctx.fillText(l1.slice(0, chars), 24, y);
          if (chars > l1.length + 1) ctx.fillText(l2.slice(0, chars - l1.length - 1), 24, y + 19);
        } else {
          ctx.font = FONT.serifItalic(21);
          const w = ctx.measureText(CLAIM).width;
          const y = al.y + 30;
          const q = f.viewport.quiet;
          const right = al.x - r - 10;
          const clash = q.w > 0 && right > q.x && right - w < q.x + q.w && y + 6 > q.y && y - 18 < q.y + q.h;
          // Right-aligned under her name; if the copy column is there, it starts at her ring instead.
          const x = clash ? al.x + r + 10 : right - w;
          ctx.fillText(CLAIM.slice(0, chars), x, y);
        }
      }
    }
    ctx.restore();
  },
};

/** Strokes `path` from length a to b. */
function stroke(ctx: CanvasRenderingContext2D, f: Frame, path: Path, a: number, b: number, style: string, width: number) {
  if (b - a < 0.02) return;
  ctx.beginPath();
  let pen = false;
  for (let l = a; l <= b + 1e-6; l += 0.15) {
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
 * The claim moving along a channel: the way it has come stays lit in thin amber, and while it travels
 * its head is a short, brighter stroke that thins out behind. No glow: a line, like the roads.
 */
function light(ctx: CanvasRenderingContext2D, f: Frame, path: Path, from: number, head: number, strength: number) {
  if (head <= from) return;
  const h = Math.min(head, path.total);
  ctx.lineCap = "round";
  stroke(ctx, f, path, from, h, ink("amber", 0.5 * strength), 1.25);
  // The head fades out over its last stretch into the camp, so it arrives rather than stops.
  const travelling = 1 - smooth(path.total - 0.6, path.total + 0.4, head);
  if (travelling <= 0.01) return;
  const TAIL = 1.4;
  const SEGS = 7;
  for (let i = 0; i < SEGS; i++) {
    const a = h - TAIL * ((i + 1) / SEGS);
    const b = h - TAIL * (i / SEGS);
    if (b <= from) break;
    const k = 1 - i / SEGS;
    stroke(ctx, f, path, Math.max(from, a), b, ink("amber", strength * travelling * k), 1 + 1.25 * k);
  }
}

/**
 * The side of the camp its name is on: the camp's own side unless the name would sit under the copy
 * column or off the screen there (the same rule the base layer uses to place it).
 */
const NAME_TEXT = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;
function nameSide(ctx: CanvasRenderingContext2D, f: Frame, id: Other, x: number, y: number, r: number): -1 | 1 {
  const px = f.viewport.phone ? 13 : 15;
  ctx.font = FONT.sans(px);
  const w = ctx.measureText(NAME_TEXT[id]).width;
  const q = f.viewport.quiet;
  const clash = (side: -1 | 1) => {
    const bx = side < 0 ? x - r - 10 - w : x + r + 10;
    const by = y - px * 0.7;
    return (
      (q.w > 0 && bx < q.x + q.w && bx + w > q.x && by < q.y + q.h && by + px * 1.4 > q.y) ||
      bx < 8 ||
      bx + w > f.viewport.width - 8
    );
  };
  const own = CAMPS[id].side;
  const other: -1 | 1 = own < 0 ? 1 : -1;
  return clash(own) && !clash(other) ? other : own;
}

/** Two lines, split at the word boundary nearest the middle. */
function wrapInTwo(text: string): [string, string] {
  const mid = text.length / 2;
  let best = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === " " && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  }
  if (best < 0) return [text, ""];
  return [text.slice(0, best), text.slice(best + 1)];
}
