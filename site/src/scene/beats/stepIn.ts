/*
 * The stepIn layer, the `stepIn` beat: Rover steps into a run and tries what a person would try.
 *
 * The car backs out of the seat (the tent comes back, join.ts) and stands beside the upper road, a little way
 * down from the seat camp (world.ts STAND), its beams thrown wide and soft across the road. The beams are its hand
 * on the run: what passes through them, it can change. Three moments follow, one per stretch of scroll, each one
 * of Rover's operations (facts.ts `ops`), none of them labelled:
 *
 * (b) A tool's answer. A teammate asks its tool (a hairline mast beside its tent, whose lamp fills with light
 *     while the request is out). The car swings its beams onto the tool; the reply sets out white, is caught in
 *     the beam and swapped there, the tool's lamp flares violet, and the reply lands solid violet: Rover answered
 *     for the tool. The teammate's lantern takes the violet.
 * (c) The next words. The beams come round onto the same teammate's camp; its lantern pulses violet inside a
 *     violet rim as Rover writes, and its next light leaves from the tent already violet-cored, down the lower
 *     road over the bridge to the far camp, which takes it up (amber).
 * (a) A message, the rest. The beams swing back across the road. The seat camp sends a white light down it to
 *     the team; it rolls into the beams, flares, and comes out violet, and keeps that colour all the way on to the
 *     camp it was meant for, whose lantern turns violet as it nears. The road keeps the light's trail: white up to
 *     the beams, violet after them, so a still shows the whole change.
 *
 * The rest (3.65, also the reduced still) is (a) mid-way: the white trail from the seat camp into the beams, the
 * soft violet bloom where it crossed, and the violet light most of the way to its camp, whose lantern is turning.
 */
import { drawTool, ink, lightHead, softBeam, strokePath } from "../draw";
import type { Frame, Layer, Tone } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { MOMENTS } from "../story";
import { at, CAMPS, type CampId, GATE_UPPER, nearest, PARK_ALICE, type Path, route, spline, STAND, TOOLS, type Vec2 } from "../world";
import { SEATED_ANG, TO_SEAT } from "./join";

const M = MOMENTS.stepIn;
/** Where the beat hands the car to the rewind: parked beside the seat camp, facing down (rewind.ts PARKED). */
const PARKED = -Math.PI / 2;
const HANDOVER = 3.9;

const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const pointAt = (p: Path, l: number): Vec2 => {
  const q = at(p, l);
  return [q.x, q.y];
};

/* ---------- the car's ways ---------- */

/** Back out of the seat the way it came in (TO_SEAT run backwards). */
const BACK_T = [M.gate[0], M.gate[0] + 0.08] as const;
/** From the parking place round onto the bank above the road, to where it stands. */
const STAND_WAY: Vec2[] = [PARK_ALICE, [-3.35, 12.75], [-2.55, 12.35], [STAND.x, STAND.y]];
const TO_STAND: Path = spline(STAND_WAY);
const GO_T = [BACK_T[1], M.gate[1] - 0.01] as const;
/** From where it stands back to the parking place, in reverse. */
const HOME: Path = spline(STAND_WAY.slice().reverse());
const HOME_T = [3.8, HANDOVER - 0.005] as const;

/* ---------- (b) the tool's answer ---------- */

/** The teammate who asks its tool, and is then written for. */
const ASKER: CampId = "bob";
const TOOL = TOOLS[ASKER];
const DOOR: Vec2 = [CAMPS[ASKER].x - 0.12, CAMPS[ASKER].y - 0.08];
/** A way between two ground points, bowed to one side, so the ask and the reply read as two ways. */
function bowed(a: Vec2, b: Vec2, side: number): Path {
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return spline([a, [mx - (dy / len) * side, my + (dx / len) * side], b]);
}
const ASK = bowed(DOOR, TOOL, 0.4);
const REPLY = bowed(TOOL, DOOR, 0.4);
/** The ask out, the tool's lamp lit while it works, the reply back. */
const ASK_T = [M.tool[0] + 0.005, M.tool[0] + 0.05] as const;
const LIT_T = [M.tool[0] + 0.045, M.tool[0] + 0.1] as const;
const REPLY_T = [M.tool[0] + 0.095, M.tool[1] - 0.03] as const;
/** Where on the reply's way the beams catch it, and the colour turns. */
const REPLY_SWAP = REPLY.total * 0.3;

/* ---------- (c) the next words ---------- */

/** The asker's next turn, down the lower road over the bridge to the far camp, already Rover's words. */
const NEXT_TO: CampId = "dave";
const NEXT = route(ASKER, NEXT_TO, "pod")!;
/** Rover writes (the asker's lantern pulses violet), then the light leaves. */
const WRITE_T = [M.next[0] + 0.02, M.next[0] + 0.07] as const;
const NEXT_T = [M.next[0] + 0.065, M.next[1] - 0.01] as const;

/* ---------- (a) the message, the rest ---------- */

/** The seat camp's word to a teammate, down the upper road through the beams. */
const SENDER: CampId = "alice";
const RECEIVER: CampId = "carol";
const MSG = route(SENDER, RECEIVER, "town")!;
/** Where it crosses the beams and is rewritten. */
const MSG_SWAP = nearest(MSG, GATE_UPPER.x, GATE_UPPER.y);
/** Ground units either side of the swap over which the colour turns and the light brightens. */
const SWAP_SPAN = 0.3;
/**
 * The message's way over time, as (story time, length) keys: steady down the road, slowing into the beams, through
 * them, then on, violet, to its camp. At the rest (3.65) it is most of the way there.
 */
const AFTER = MSG.total - MSG_SWAP;
const MSG_KEYS: readonly (readonly [number, number])[] = [
  [M.message[0], 0],
  [3.54, MSG_SWAP - 0.45],
  [3.585, MSG_SWAP + 0.3],
  [3.65, MSG_SWAP + AFTER * 0.62],
  [M.message[1] - 0.02, MSG.total],
];
const MSG_END = MSG_KEYS[MSG_KEYS.length - 1]![0];

/** Where each altered light lands, and when, in order: these send the ripple and turn the lantern. */
const LANDINGS: readonly { id: CampId; t: number; tone: Tone }[] = [
  { id: ASKER, t: REPLY_T[1], tone: "violet" },
  { id: NEXT_TO, t: NEXT_T[1], tone: "amber" },
  { id: RECEIVER, t: MSG_END, tone: "violet" },
];
/** How strongly an earlier landing's tone stays once the next change is under way (the rest keeps them faint). */
const HOLD = 0.4;
/** The tones and the tool fade as the camera rises for the rewind. */
const OUT = [3.8, 3.9] as const;

/* ---------- the beams' aim ---------- */

const REPLY_AIM: Vec2 = pointAt(REPLY, REPLY_SWAP);
const ASKER_AIM: Vec2 = [CAMPS[ASKER].x, CAMPS[ASKER].y];
const angTo = (p: Vec2) => Math.atan2(p[1] - STAND.y, p[0] - STAND.x);
const distTo = (p: Vec2) => Math.hypot(p[0] - STAND.x, p[1] - STAND.y);
/** Onto the tool as its reply comes back, then onto the asker's camp as Rover writes, then back across the road. */
const AIMS: readonly { ang: number; reach: number; on: readonly [number, number]; off: readonly [number, number] }[] = [
  { ang: angTo(REPLY_AIM), reach: distTo(REPLY_AIM), on: [M.tool[0], M.tool[0] + 0.07], off: [M.tool[1] - 0.04, M.tool[1] + 0.01] },
  { ang: angTo(ASKER_AIM), reach: distTo(ASKER_AIM), on: [M.next[0] - 0.01, M.next[0] + 0.04], off: [M.next[1] - 0.06, M.next[1] - 0.01] },
];
/** The beams across the road: how far they throw (ground units past the road). */
const ROAD_REACH = 1.75 + 1.9;

/** The beams' heading where the car stands, how far they are turned onto something (0..1), and their throw. */
function aimAt(s: number) {
  let ang = STAND.ang;
  let off = 0;
  let reach = ROAD_REACH;
  for (const a of AIMS) {
    const k = smooth(a.on[0], a.on[1], s) * (1 - smooth(a.off[0], a.off[1], s));
    ang += turn(ang, a.ang) * k;
    reach = lerp(reach, a.reach + 0.7, k);
    off = Math.max(off, k);
  }
  return { ang, off, reach };
}

/** Length along the message's way at s (monotone between keys), and whether it is out. */
function msgAt(s: number) {
  const k = MSG_KEYS;
  if (s <= k[0]![0]) return { l: 0, on: false };
  if (s >= MSG_END) return { l: MSG.total, on: false };
  let i = 0;
  while (s > k[i + 1]![0]) i++;
  const [s0, l0] = k[i]!;
  const [s1, l1] = k[i + 1]!;
  const u = (s - s0) / (s1 - s0);
  // Eased only where the speed changes most (into the beams and onto its camp), linear elsewhere.
  const e = i === 0 ? u : i === k.length - 2 ? 1 - (1 - u) * (1 - u) : u * u * (3 - 2 * u) * 0.5 + u * 0.5;
  return { l: lerp(l0, l1, e), on: true };
}

/** Progress along a timed way: eased in and out, and how visible its light is (in as it leaves, out as it lands). */
function travel(t: readonly [number, number], s: number, total: number) {
  const u = ramp(t[0], t[1], s);
  const e = u * u * (3 - 2 * u);
  const alpha = smooth(t[0], t[0] + 0.015, s) * (1 - smooth(t[1] - 0.012, t[1] + 0.012, s));
  return { l: total * e, alpha, on: s > t[0] && s < t[1] + 0.012 };
}

function setRover(f: Frame, x: number, y: number, ang: number, beam: number, reverse = false) {
  const r = f.rover;
  r.path = null;
  r.l = 0;
  r.x = x;
  r.y = y;
  r.ang = ang;
  r.lift = 0;
  r.alpha = 1;
  r.live = true;
  r.reverse = reverse;
  r.beam = beam;
}

export const stepInLayer: Layer = {
  id: "stepIn",
  span: [M.gate[0], HANDOVER + 0.02],
  update(f) {
    const s = f.s;
    const out = 1 - smooth(OUT[0], OUT[1], s);

    // The car: back out of the seat, over to where it stands, the three moments, then home in reverse.
    if (s < BACK_T[1]) {
      const u = smooth(BACK_T[0], BACK_T[1], s);
      const q = at(TO_SEAT, TO_SEAT.total * (1 - u));
      setRover(f, q.x, q.y, SEATED_ANG, 0.5, true);
    } else if (s < GO_T[1]) {
      const u = smooth(GO_T[0], GO_T[1], s);
      const q = at(TO_STAND, TO_STAND.total * u);
      const ang = q.ang + turn(q.ang, SEATED_ANG) * (1 - smooth(0, 0.3, u)) + turn(q.ang, STAND.ang) * smooth(0.55, 1, u);
      setRover(f, q.x, q.y, ang, lerp(0.6, 1, u));
    } else if (s < HOME_T[0]) {
      setRover(f, STAND.x, STAND.y, aimAt(s).ang, 1);
    } else {
      const u = smooth(HOME_T[0], HOME_T[1], s);
      const q = at(HOME, HOME.total * u);
      // In reverse the car faces away from the way it goes; it ends facing down, as the rewind starts it.
      const back = q.ang + Math.PI;
      const ang = back + turn(back, STAND.ang) * (1 - smooth(0, 0.3, u)) + turn(back, PARKED) * smooth(0.6, 1, u);
      setRover(f, q.x, q.y, ang, lerp(1, 0.6, u), true);
    }

    const c = f.camps;

    // (b) The ask out to the tool, white; the reply is drawn by this layer (it is swapped in the beam).
    const ask = travel(ASK_T, s, ASK.total);
    if (ask.on) f.lights.push({ path: ASK, l: ask.l, kind: "team", alpha: ask.alpha });
    const askSpeak = smooth(ASK_T[0] - 0.02, ASK_T[0] + 0.01, s) * (1 - smooth(ASK_T[0] + 0.03, ASK_T[0] + 0.08, s));
    c[ASKER].lantern = lerp(c[ASKER].lantern, 1, askSpeak);

    // (c) The asker's lantern pulses violet inside a violet rim as Rover writes its words, and they leave violet-cored.
    const write = smooth(WRITE_T[0], WRITE_T[1], s) * (1 - smooth(NEXT_T[0] + 0.05, NEXT_T[1], s));
    c[ASKER].rim = Math.max(c[ASKER].rim, write);
    c[ASKER].lantern = lerp(c[ASKER].lantern, 1, write);
    const next = travel(NEXT_T, s, NEXT.total);
    if (next.on) f.lights.push({ path: NEXT, l: next.l, kind: "asAgent", alpha: next.alpha });

    // (a) The sender's lantern brightens as its word leaves (the light itself is drawn by this layer).
    const t0 = M.message[0];
    const speakA = smooth(t0 - 0.02, t0 + 0.01, s) * (1 - smooth(t0 + 0.04, t0 + 0.1, s));
    c[SENDER].lantern = lerp(c[SENDER].lantern, 1, speakA);

    // Each landing sends a ripple and eases the lantern to its tone, which settles fainter as the next change gets
    // under way. The message's camp starts to turn as the violet light nears it, so the rest shows it turning.
    let latest: { id: CampId; t: number } | null = null;
    LANDINGS.forEach((land, i) => {
      const nextT = LANDINGS[i + 1]?.t ?? Infinity;
      const hold = 1 - (1 - HOLD) * smooth(nextT - 0.2, nextT - 0.06, s);
      let k = smooth(land.t, land.t + M.react, s);
      if (land.id === RECEIVER) k = Math.max(k, 0.75 * smooth(MSG_KEYS[1]![0], MSG_END, s));
      k *= hold * out;
      // The asker's lantern is fully violet again while Rover writes its words.
      if (land.id === ASKER) k = Math.max(k, write * out);
      if (k <= 0) return;
      const camp = c[land.id];
      camp.tone = land.tone;
      camp.toneMix = Math.max(camp.toneMix, k);
      camp.lantern = lerp(camp.lantern, 1, k);
      if (land.tone === "amber") f.warmth[land.id] = Math.max(f.warmth[land.id], 0.55 * k);
      if (s >= land.t) latest = land;
    });
    if (latest) {
      const land: { id: CampId; t: number } = latest;
      const u = ramp(land.t, land.t + 0.12, s);
      const camp = CAMPS[land.id];
      f.ripple = { x: camp.x, y: camp.y, radius: 0.3 + 3.4 * u, strength: 0.85 * (1 - u) * out };
    }
  },
  draw(ctx, f) {
    const s = f.s;
    const standing = s >= GO_T[1] - 0.04 && s < HOME_T[1];
    const home = 1 - smooth(HOME_T[0], HOME_T[0] + 0.05, s);
    const arrive = smooth(GO_T[1] - 0.05, GO_T[1] + 0.02, s);

    // The beams: wide and soft across the road, narrowing into a long spot as they turn onto the tool or the camp.
    const aim = aimAt(s);
    if (standing) beams(ctx, f, aim.ang, aim.reach, lerp(0.5, 0.2, aim.off), arrive * home);

    // The tool, its lamp lit while the request is out, violet once the beam has answered for it.
    const toolIn = smooth(M.tool[0] - 0.04, M.tool[0] + 0.02, s) * (1 - smooth(M.next[1], M.next[1] + 0.1, s));
    const lit = smooth(LIT_T[0], LIT_T[0] + 0.012, s) * (1 - smooth(LIT_T[1], LIT_T[1] + 0.02, s));
    const head = drawTool(ctx, f, TOOL, lit, toolIn);
    const answered = smooth(REPLY_T[0] + 0.03, REPLY_T[0] + 0.06, s) * (1 - smooth(REPLY_T[1] + 0.02, M.next[1], s));
    if (head && answered * toolIn > 0.01) bloom(ctx, head.x, head.y, f.viewport.phone ? 14 : 18, 0.5 * answered * toolIn);

    // (b) The reply: white from the tool, swapped in the beam, solid violet to the door.
    const reply = travel(REPLY_T, s, REPLY.total);
    if (reply.on) swapped(ctx, f, REPLY, reply.l, reply.alpha, REPLY_SWAP, "team", "byRover", 0.18);

    // (c) Rover writes at the source: a violet bloom over the asker's tent as its words are written.
    const pulse = smooth(WRITE_T[0], WRITE_T[1], s) * (1 - smooth(NEXT_T[0] + 0.02, NEXT_T[0] + 0.1, s));
    if (pulse > 0.01) {
      const p = f.project(CAMPS[ASKER].x, CAMPS[ASKER].y);
      if (p) bloom(ctx, p.x, p.y - 6, f.viewport.phone ? 26 : 34, 0.45 * pulse);
    }

    // (a) The message: white down the road, rewritten in the beams, violet on to its camp.
    const msg = msgAt(s);
    const msgFade = smooth(M.message[0], M.message[0] + 0.015, s) * home;
    if (msgFade > 0.01) {
      const l = msg.on ? msg.l : MSG.total;
      // Where it was changed keeps a soft violet bloom on the road while the light is out and a little after.
      const mark = smooth(MSG_SWAP - 0.4, MSG_SWAP, l) * msgFade;
      const sp = f.project(...pointAt(MSG, MSG_SWAP));
      if (sp && mark > 0.01) bloom(ctx, sp.x, sp.y, f.viewport.phone ? 30 : 44, 0.6 * mark);
      // The road keeps its trail: white from the sender up to the beams, violet after them up to the light.
      const fadeTrail = msg.on ? 1 : 1 - smooth(MSG_END, MSG_END + 0.06, s);
      trail(ctx, f, MSG, 0, Math.min(l, MSG_SWAP), "fg", 0.3, 0.95, msgFade * fadeTrail);
      if (l > MSG_SWAP) trail(ctx, f, MSG, MSG_SWAP, l, "violet", 0.7, 1, msgFade * fadeTrail);
      if (msg.on) {
        const t1 = MSG_END;
        const alpha = msgFade * (1 - smooth(t1 - 0.012, t1, s));
        const q = at(MSG, msg.l);
        const p = f.project(q.x, q.y);
        if (p) {
          const mix = smooth(MSG_SWAP - SWAP_SPAN, MSG_SWAP + SWAP_SPAN, msg.l);
          const bright = 1 - smooth(SWAP_SPAN * 0.6, SWAP_SPAN * 3, Math.abs(msg.l - MSG_SWAP));
          if (mix < 0.99) lightHead(ctx, f, p.x, p.y, "team", alpha * (1 - mix), 0.4 + 0.6 * bright);
          if (mix > 0.01) lightHead(ctx, f, p.x, p.y, "asAgent", alpha * mix, 0.6 + 0.4 * bright);
        }
      }
    }
  },
};

/** A soft violet bloom: Rover's hand on the run. */
function bloom(ctx: CanvasRenderingContext2D, x: number, y: number, rad: number, k: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
  g.addColorStop(0, ink("violet", 0.55 * k));
  g.addColorStop(0.35, ink("violet", 0.2 * k));
  g.addColorStop(1, ink("violet", 0));
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** A light's trail kept on its road from a to b, fading in from `aA` at a to `aB` at b, with a soft glow under it. */
function trail(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  a: number,
  b: number,
  colour: "fg" | "violet",
  aA: number,
  aB: number,
  alpha: number,
) {
  if (b - a < 0.03 || alpha <= 0.01) return;
  const w = f.viewport.phone ? 1.5 : 1.8;
  const pa = f.project(...pointAt(path, a));
  const pb = f.project(...pointAt(path, b));
  if (!pa || !pb) return;
  // One stroke per width, its strength graded along it (no joins to bead where pieces overlap).
  const grad = (k: number) => {
    const g = ctx.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
    g.addColorStop(0, ink(colour, aA * k * alpha));
    g.addColorStop(1, ink(colour, aB * k * alpha));
    return g;
  };
  strokePath(ctx, f, path, a, b, grad(0.12), w * 5);
  strokePath(ctx, f, path, a, b, grad(0.22), w * 2.4);
  strokePath(ctx, f, path, a, b, grad(1), w);
}

/**
 * A light caught and rewritten at `swapL` on its way: its trail is `from`'s colour up to the point where it was
 * caught and `to`'s after it, and its head brightens as it passes the point, turning to `to` across `span`.
 */
function swapped(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  l: number,
  alpha: number,
  swapL: number,
  from: "team",
  to: "byRover" | "asAgent",
  span: number,
) {
  if (alpha <= 0.01) return;
  trail(ctx, f, path, Math.max(0, l - 1.2), Math.min(l, swapL), "fg", 0.1, 0.55, alpha);
  if (l > swapL) trail(ctx, f, path, swapL, l, "violet", 0.4, 0.85, alpha);
  const q = at(path, l);
  const p = f.project(q.x, q.y);
  if (!p) return;
  const mix = smooth(swapL - span, swapL + span, l);
  const bright = 1 - smooth(span * 0.6, span * 3, Math.abs(l - swapL));
  if (mix < 0.99) lightHead(ctx, f, p.x, p.y, from, alpha * (1 - mix), bright);
  if (mix > 0.01) lightHead(ctx, f, p.x, p.y, to, alpha * mix, bright);
}

/** The car's beams from its lamps along `ang`: wide and soft over the road, a long narrow spot onto a thing. */
function beams(ctx: CanvasRenderingContext2D, f: Frame, ang: number, reach: number, spread: number, alpha: number) {
  if (alpha <= 0.01) return;
  const r = f.rover;
  const c = Math.cos(ang);
  const sn = Math.sin(ang);
  const ox = r.x + c * 0.3;
  const oy = r.y + sn * 0.3;
  const tip = f.project(ox, oy);
  if (!tip) return;
  const G = (fx: number, fy: number) => f.project(ox + c * fx - sn * fy, oy + sn * fx + c * fy);
  // Two passes: a broad faint wash, and the beam itself inside it.
  softBeam(ctx, tip, G, reach * 1.15, spread * 1.6, 0.45 * clamp(alpha));
  softBeam(ctx, tip, G, reach, spread, 1.05 * clamp(alpha));
}
