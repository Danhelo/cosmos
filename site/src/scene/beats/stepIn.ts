/*
 * The stepIn layer, the `stepIn` beat: Rover steps into a run and tries what a person would try.
 *
 * The car backs out of the seat (the tent comes back, join.ts) and drives down the upper road to the gate
 * (world.ts GATE_UPPER), short of the junction, its beams down the road toward the others. Three moments
 * follow, one per stretch of scroll, each one of Rover's operations (facts.ts `ops`), none of them labelled:
 *
 * (a) A message. A white light from a teammate comes up the road toward the seat camp, rolls into the beams
 *     and comes out past the car violet inside a white rim: rewritten, as if by its sender.
 * (b) A tool's answer. A teammate asks its tool (a small mast beside its tent, whose lamp lights while the
 *     request is out). The car turns its beams onto the way back; the reply sets out white, crosses the beam and
 *     lands solid violet: Rover answered for the tool.
 * (c) The next turn. The same teammate's next light leaves its camp already violet-cored, with a violet rim on
 *     its lantern: Rover wrote what it says next.
 *
 * The team reacts. Each altered light, as it lands, sends a soft ripple through the contour lines (f.ripple)
 * and the receiving lantern eases to amber over MOMENTS.stepIn.react: the team took it up. A faint violet trace
 * stays on each road an altered light took, so a still frame shows what Rover touched. Then one camp passes
 * the word on as an ordinary white light (MOMENTS.stepIn.passOn). The car reverses home up the road as the
 * camera rises for the rewind, and the ambers and traces fade.
 *
 * Under reduced motion the still is the rest: all three changes made, their traces down, three lanterns
 * amber, the last ripple out and the word being passed on.
 */
import { drawTool, ink, strokePath } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { MOMENTS } from "../story";
import {
  at,
  CAMPS,
  type CampId,
  GATE_UPPER,
  nearest,
  PARK_ALICE,
  type Path,
  ROADS,
  route,
  spline,
  TOOLS,
  type Vec2,
} from "../world";
import { SEATED_ANG, TO_SEAT } from "./join";

const M = MOMENTS.stepIn;
/** Where the beat hands the car to the rewind: parked beside the seat camp, facing down (rewind.ts PARKED). */
const PARKED = -Math.PI / 2;
const HANDOVER = 3.9;
/** The way home up the road, from the gate. */
const HOME_T = [M.passOn[0] + 0.18, HANDOVER - 0.005] as const;
/** The ambers, traces and the tool fade as the camera rises for the rewind. */
const OUT = [M.passOn[1] - 0.1, M.passOn[1] + 0.02] as const;

const points = (p: Path, from = 0, to = p.total, step = 0.25): Vec2[] => {
  const out: Vec2[] = [];
  for (let l = from; l < to; l += step) {
    const q = at(p, l);
    out.push([q.x, q.y]);
  }
  const q = at(p, to);
  out.push([q.x, q.y]);
  return out;
};
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/* ---------- the car's ways ---------- */

const UPPER = ROADS.town[0]!;
const GATE_L = nearest(UPPER, GATE_UPPER.x, GATE_UPPER.y);
/** Back out of the seat the way it came in (TO_SEAT run backwards), timed inside M.gate. */
const BACK_T = [M.gate[0], M.gate[0] + 0.09] as const;
/** From the parking place down onto the upper road and along it to the gate. */
const TO_GATE: Path = spline([PARK_ALICE, [-3.95, 11.55], ...points(UPPER, UPPER.total * 0.36, GATE_L)]);
const GO_T = [BACK_T[1], M.gate[1]] as const;
/** From the gate back up the road to the parking place, in reverse. */
const HOME: Path = spline([...points(UPPER, UPPER.total * 0.36, GATE_L).reverse(), [-3.95, 11.55], PARK_ALICE]);

/* ---------- the three moments ---------- */

/** (a) A teammate's message up the road to the seat camp, through the gate. */
const SENDER: CampId = "bob";
const MSG = route(SENDER, "alice", "town")!;
const MSG_GATE = nearest(MSG, GATE_UPPER.x, GATE_UPPER.y);
/** Where in the beams, short of the car, the message is caught and swapped (so the swap is never under the car). */
const MSG_SWAP = MSG_GATE - 1.1;
const MSG_T = [M.message[0] + 0.02, M.message[1] - 0.02] as const;

/** (b) The teammate's tool: the ask out to the mast and the reply back, bowed apart so the two read as two ways. */
const TOOL = TOOLS[SENDER];
const DOOR: Vec2 = [CAMPS[SENDER].x - 0.12, CAMPS[SENDER].y - 0.08];
function bowed(a: Vec2, b: Vec2, side: number): Path {
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return spline([a, [mx - (dy / len) * side, my + (dx / len) * side], b]);
}
const ASK = bowed(DOOR, TOOL, 0.32);
const REPLY = bowed(TOOL, DOOR, 0.32);
const ASK_T = [M.tool[0], M.tool[0] + 0.08] as const;
/** The tool's lamp is lit while the request is out. */
const LIT_T = [ASK_T[1] - 0.01, ASK_T[1] + 0.05] as const;
const REPLY_T = [LIT_T[1] - 0.005, M.tool[1] - 0.02] as const;
/** The point on the reply's way the beams fall on, and where on it the colour turns. */
const REPLY_MID = REPLY.total * 0.5;
const AIM: Vec2 = (() => {
  const q = at(REPLY, REPLY_MID);
  return [q.x, q.y];
})();
const AIM_ANG = Math.atan2(AIM[1] - GATE_UPPER.y, AIM[0] - GATE_UPPER.x);
/** The car turns its beams onto the tool's way back, holds them there through the next turn, then lets go. */
const AIM_T = [M.tool[0] - 0.04, M.tool[0] + 0.06] as const;

/** (c) The teammate's next turn, to the next camp on the lower road, already Rover's words. */
const NEXT_TO: CampId = "carol";
const NEXT = route(SENDER, NEXT_TO, "pod")!;
const NEXT_T = [M.next[0] + 0.04, M.next[1] - 0.045] as const;

/** The word passed on: the next camp to the far one, over the bridge, an ordinary team light. */
const PASS = route(NEXT_TO, "dave", "pod")!;
const PASS_T = [NEXT_T[1] + 0.005, M.passOn[1]] as const;

/** Where each altered light lands, and when, in order: these send the ripple and turn the lantern amber. */
const LANDINGS: readonly { id: CampId; t: number }[] = [
  { id: "alice", t: MSG_T[1] },
  { id: SENDER, t: REPLY_T[1] },
  { id: NEXT_TO, t: NEXT_T[1] },
];

/**
 * A light swapped at length `turnAt` on its way: up to there it is `from`; there the original stops and fades
 * where it was caught, and the replacement, `to`, carries on from the same spot (draw adds a burst there).
 */
function turning(f: Frame, path: Path, l: number, alpha: number, turnAt: number, from: LightKind, to: LightKind) {
  if (l < turnAt) {
    f.lights.push({ path, l, kind: from, alpha });
    return;
  }
  const d = l - turnAt;
  const old = alpha * (1 - smooth(0, SWAP_FADE, d));
  if (old > 0.01) f.lights.push({ path, l: turnAt, kind: from, alpha: old });
  f.lights.push({ path, l, kind: to, alpha: alpha * smooth(0, 0.12, d) });
}
/** Ground units past the swap over which the caught original fades, and the burst ring spreads. */
const SWAP_FADE = 1.8;

/** Progress along a timed way: eased in and out, and how visible its light is (in as it leaves, out as it lands). */
function travel(t: readonly [number, number], s: number, total: number) {
  const u = ramp(t[0], t[1], s);
  const e = u * u * (3 - 2 * u);
  const alpha = smooth(t[0], t[0] + 0.015, s) * (1 - smooth(t[1] - 0.005, t[1] + 0.02, s));
  return { l: total * e, alpha, on: s > t[0] && s < t[1] + 0.02 };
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

/** The beams' heading at the gate: down the road, turned onto the tool's way back and held, then down the road. */
function gateAng(s: number) {
  const k = smooth(AIM_T[0], AIM_T[1], s) * (1 - smooth(M.next[1] + 0.02, HOME_T[0], s));
  return GATE_UPPER.ang + turn(GATE_UPPER.ang, AIM_ANG) * k;
}

export const stepInLayer: Layer = {
  id: "stepIn",
  span: [M.gate[0], HANDOVER + 0.02],
  update(f) {
    const s = f.s;
    const out = 1 - smooth(OUT[0], OUT[1], s);

    // The car: back out of the seat, down to the gate, the three moments, then home in reverse.
    if (s < BACK_T[1]) {
      const u = smooth(BACK_T[0], BACK_T[1], s);
      const q = at(TO_SEAT, TO_SEAT.total * (1 - u));
      setRover(f, q.x, q.y, SEATED_ANG, 0.5, true);
    } else if (s < GO_T[1]) {
      const u = smooth(GO_T[0], GO_T[1], s);
      const q = at(TO_GATE, TO_GATE.total * u);
      const ang = q.ang + turn(q.ang, SEATED_ANG) * (1 - smooth(0, 0.3, u)) + turn(q.ang, GATE_UPPER.ang) * smooth(0.8, 1, u);
      setRover(f, q.x, q.y, ang, lerp(0.6, 1, u));
    } else if (s < HOME_T[0]) {
      setRover(f, GATE_UPPER.x, GATE_UPPER.y, gateAng(s), 1);
    } else {
      const u = smooth(HOME_T[0], HOME_T[1], s);
      const q = at(HOME, HOME.total * u);
      // In reverse the car faces away from the way it goes; it ends facing down, as the rewind starts it.
      const back = q.ang + Math.PI;
      const ang = back + turn(back, GATE_UPPER.ang) * (1 - smooth(0, 0.25, u)) + turn(back, PARKED) * smooth(0.6, 1, u);
      setRover(f, q.x, q.y, ang, lerp(1, 0.6, u), true);
    }

    const c = f.camps;

    // (a) The message: white up the road, violet-cored once through the beams.
    const a = travel(MSG_T, s, MSG.total);
    if (a.on) turning(f, MSG, a.l, a.alpha, MSG_SWAP, "team", "asAgent");
    const speakA = smooth(MSG_T[0] - 0.02, MSG_T[0] + 0.01, s) * (1 - smooth(MSG_T[0] + 0.04, MSG_T[0] + 0.1, s));
    c[SENDER].lantern = lerp(c[SENDER].lantern, 1, speakA);

    // (b) The tool: the ask out (white), the lamp lit, the reply back through the beam (white, then violet).
    const ask = travel(ASK_T, s, ASK.total);
    if (ask.on) f.lights.push({ path: ASK, l: ask.l, kind: "team", alpha: ask.alpha });
    const reply = travel(REPLY_T, s, REPLY.total);
    if (reply.on) turning(f, REPLY, reply.l, reply.alpha, REPLY_MID, "team", "byRover");

    // (c) The next turn: the teammate's lantern takes a violet rim as Rover writes its words, and they leave violet-cored.
    const next = travel(NEXT_T, s, NEXT.total);
    if (next.on) f.lights.push({ path: NEXT, l: next.l, kind: "asAgent", alpha: next.alpha });
    c[SENDER].rim = Math.max(c[SENDER].rim, smooth(M.next[0], NEXT_T[0], s) * out);

    // The word passed on, an ordinary team light, and the far camp's glint as it lands.
    const pass = travel(PASS_T, s, PASS.total);
    if (pass.on) f.lights.push({ path: PASS, l: pass.l, kind: "team", alpha: pass.alpha * out });
    const speakP = smooth(PASS_T[0] - 0.01, PASS_T[0] + 0.02, s) * (1 - smooth(PASS_T[0] + 0.05, PASS_T[0] + 0.12, s));
    c[NEXT_TO].lantern = lerp(c[NEXT_TO].lantern, 1, speakP);

    // The team reacts: each landing sends a ripple and eases the lantern to amber.
    let latest: { id: CampId; t: number } | null = null;
    for (const land of LANDINGS) {
      const k = smooth(land.t, land.t + M.react, s) * out;
      if (k <= 0) continue;
      const camp = c[land.id];
      camp.tone = "amber";
      camp.toneMix = Math.max(camp.toneMix, k);
      camp.lantern = lerp(camp.lantern, 1, k);
      f.warmth[land.id] = Math.max(f.warmth[land.id], 0.55 * k);
      if (s >= land.t) latest = land;
    }
    if (latest) {
      const u = ramp(latest.t, latest.t + 0.12, s);
      const camp = CAMPS[latest.id];
      f.ripple = { x: camp.x, y: camp.y, radius: 0.3 + 3.4 * u, strength: 0.85 * (1 - u) * out };
    }
  },
  draw(ctx, f) {
    const s = f.s;
    const out = 1 - smooth(OUT[0], OUT[1], s);
    const phone = f.viewport.phone;

    // The beams on the tool's way back: a long soft shaft from the car onto it, while the car aims there.
    const aimK = smooth(AIM_T[0], AIM_T[1], s) * (1 - smooth(M.next[1] + 0.02, HOME_T[0], s));
    if (aimK > 0.01 && s >= GO_T[1]) drawShaft(ctx, f, aimK);

    // The tool, with its lamp lit while the request is out.
    const toolIn = smooth(M.gate[1] - 0.06, M.gate[1] + 0.02, s) * out;
    const lit = smooth(LIT_T[0], LIT_T[0] + 0.01, s) * (1 - smooth(LIT_T[1], LIT_T[1] + 0.02, s));
    drawTool(ctx, f, TOOL, lit, toolIn);

    // The traces: a faint violet line on each stretch of road an altered light took, from where Rover changed it.
    const w = phone ? 1.6 : 1.9;
    const trace = (path: Path, from: number, to: number, t: readonly [number, number]) => {
      const k = smooth(t[0], t[0] + 0.03, s) * out;
      if (k <= 0.01 || to <= from) return;
      strokePath(ctx, f, path, from, to, ink("violet", 0.32 * k), w);
    };
    const a = travel(MSG_T, s, MSG.total);
    if (s > MSG_T[0]) trace(MSG, MSG_SWAP + 0.15, s >= MSG_T[1] ? MSG.total - 0.3 : a.l - 0.3, MSG_T);
    const reply = travel(REPLY_T, s, REPLY.total);
    if (s > REPLY_T[0]) trace(REPLY, REPLY_MID, s >= REPLY_T[1] ? REPLY.total - 0.1 : reply.l - 0.1, REPLY_T);
    const next = travel(NEXT_T, s, NEXT.total);
    if (s > NEXT_T[0]) trace(NEXT, 0.25, s >= NEXT_T[1] ? NEXT.total - 0.3 : next.l - 0.3, NEXT_T);

    // A violet burst where each light is swapped (and where the next turn leaves already Rover's), so the moment of
    // the change reads from across the frame.
    const burstAt = (path: Path, turnAt: number, l: number, on: boolean) => {
      if (!on || l < turnAt) return;
      const d = (l - turnAt) / SWAP_FADE;
      if (d >= 1) return;
      const q = at(path, turnAt);
      burst(ctx, f, q.x, q.y, d, out);
    };
    burstAt(MSG, MSG_SWAP, a.l, a.on);
    burstAt(REPLY, REPLY_MID, reply.l, reply.on);
    burstAt(NEXT, 0, next.l * 0.8, next.on);

    // A brief violet flare at the car as each change is made.
    for (const t of [MSG_T[0] + (MSG_T[1] - MSG_T[0]) * changeShare(MSG, MSG_SWAP), REPLY_T[0] + (REPLY_T[1] - REPLY_T[0]) * 0.5, NEXT_T[0]]) {
      const k = smooth(t - 0.015, t, s) * (1 - smooth(t + 0.01, t + 0.06, s));
      if (k > 0.01) flare(ctx, f, k);
    }
  },
};

/** The share of a timed way's time at which its light reaches length l (the inverse of travel's ease). */
function changeShare(path: Path, l: number) {
  const target = clamp(l / path.total);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (m * m * (3 - 2 * m) < target) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

/** An expanding violet ring at ground point (x, y), `d` 0..1 through its spread. */
function burst(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, d: number, alpha: number) {
  const p = f.project(x, y);
  if (!p) return;
  const base = f.viewport.phone ? 5 : 6;
  const rad = base + d * (f.viewport.phone ? 20 : 28);
  const a = (1 - d) * (1 - d) * alpha;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
  g.addColorStop(0, ink("violet", 0.3 * a));
  g.addColorStop(1, ink("violet", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ink("violet", 0.85 * a);
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** A soft violet bloom at the car's cab: Rover's hand on the run. */
function flare(ctx: CanvasRenderingContext2D, f: Frame, k: number) {
  const p = f.project(f.rover.x, f.rover.y, 0.15);
  if (!p) return;
  const rad = f.viewport.phone ? 22 : 28;
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
  g.addColorStop(0, ink("violet", 0.32 * k));
  g.addColorStop(1, ink("violet", 0));
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** The car's light thrown on to the tool's way back: a long white shaft, widening and fading with distance. */
function drawShaft(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const r = f.rover;
  const c = Math.cos(r.ang);
  const sn = Math.sin(r.ang);
  const reach = Math.hypot(AIM[0] - r.x, AIM[1] - r.y) + 1.3;
  const near = f.project(r.x + c * 0.3, r.y + sn * 0.3);
  const far = f.project(r.x + c * reach, r.y + sn * reach);
  const w = 0.75;
  const e1 = f.project(r.x + c * reach - sn * w, r.y + sn * reach + c * w);
  const e2 = f.project(r.x + c * reach + sn * w, r.y + sn * reach - c * w);
  if (!near || !far || !e1 || !e2) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
  g.addColorStop(0, ink("fg", 0.12 * alpha));
  g.addColorStop(0.7, ink("fg", 0.06 * alpha));
  g.addColorStop(1, ink("fg", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(near.x, near.y);
  ctx.lineTo(e1.x, e1.y);
  ctx.lineTo(e2.x, e2.y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
