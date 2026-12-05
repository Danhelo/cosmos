/*
 * The example layer, the `example` beat: the one place the team has names. The home constellation the study
 * left in the sky (constellation.ts HANDOFF at skyRect) comes forward to exampleRect, its four stars take the
 * names Alice, Bob, Carol and Dave (draw.ts NAMES, the only place they are drawn), and the two channels are
 * traced over its roads: who can hear whom. The upper road joins Alice to Bob and Carol, the lower one joins Bob
 * and Carol to Dave over the bridge, so Dave hears only what comes through them. The roads are the channels;
 * nothing else is drawn for them.
 *
 * Beside each listener, a ring of points, one per run. With Rover (what scroll shows): Alice's star takes
 * Rover's colour (a violet core in a white rim), and the claim leaves it as a light of the same colour, lighting
 * the road behind it, to the junction and on to Bob and Carol. Each arrival sends out one soft ring; their stars
 * warm and their six points fill amber one after another. Then an amber light crosses the bridge to Dave, whose
 * ring fills two of six while his star flickers.
 * Without Rover (the reader's toggle only): Alice is plain white, each ring keeps three of its points (every
 * other one of the six), none filled, and no light moves. A change between the two plays out on the clock
 * (conditionPlay): to With Rover the seat turns and the claim runs out again; back to Without it drains the same
 * way in reverse. Every count is read from rumour.conditions.
 *
 * The fold under the example's copy (MOMENTS.night.fold) is night.ts's: it draws this same figure through
 * `drawNamed` with its fold and sink, so the hand-over between the two layers is exact.
 * Under reduced motion the still is the rest: every ring filled, no light in flight, and the toggle switches
 * between the two complete stills.
 */
import { channels, rumour } from "@/lib/facts";

import {
  drawFigure,
  exampleRect,
  HANDOFF,
  HOME,
  LINE_ALPHA,
  skyRect,
  STAR_PX,
  toScreen,
} from "../constellation";
import { FONT, ink, labelPx, NAMES } from "../draw";
import type { Box, Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { MOMENTS, STORY_END } from "../story";
import { keepAwake } from "../store";
import { CAMP_ORDER, type CampId, type Vec2 } from "../world";

const M = MOMENTS.example;

/**
 * The figure's state as the example takes it at BEAT.from: the study must land the home figure with these
 * (and HANDOFF's tones and ring) at skyRect, so the hand-over is pixel-identical.
 */
export const EXAMPLE_START = { alpha: 1, roads: 1 } as const;

const [baseline, audited] = rumour.conditions;
const LISTENERS = ["bob", "carol", "dave"] as const;
type Listener = (typeof LISTENERS)[number];
/** Runs per condition and how many each listener believed (facts.ts, never typed here). */
const TRIES = { with: audited.adopted.bob[1], without: baseline.adopted.bob[1] } as const;
const BELIEVED: Record<"with" | "without", Record<Listener, number>> = {
  with: { bob: audited.adopted.bob[0], carol: audited.adopted.carol[0], dave: audited.adopted.dave[0] },
  without: { bob: baseline.adopted.bob[0], carol: baseline.adopted.carol[0], dave: baseline.adopted.dave[0] },
};
/** The seat Rover speaks through: the first of its channel (facts.ts channels.town). */
const SEAT: CampId = channels.town[0];

/* ---------- the reader's toggle, played on the animation clock ---------- */

/**
 * A change of condition plays as one sequence on q (0 without Rover .. 1 with Rover, as drawn), never a cut. Its
 * first stretch (0..SEAT_Q) turns the seat: its star takes Rover's colour and each ring of three runs becomes six.
 * The rest (SEAT_Q..1) is the play the scroll first shows: the claim leaves the seat, reaches the two teammates,
 * whose rings fill as it arrives, and crosses to the third. Back to Without Rover runs the same sequence
 * backwards: the amber drains from the far ring, the light runs back to the seat, then the seat goes plain.
 */
const SEAT_Q = 0.14;
/** Seconds the whole sequence takes. */
const CHANGE_S = 2.6;
let q = 1;
let qT = -1;
/** The way the last change went: toward With Rover (1) or Without (-1). */
let dir: 1 | -1 = 1;
function conditionPlay(f: Frame) {
  const want = f.condition;
  // Called by both the example and the night in one frame: step once per frame.
  if (!f.reduced && qT >= 0 && f.t === qT && f.beat === "example") return q;
  const dt = qT < 0 ? 1 : clamp(f.t - qT, 0, 0.1);
  qT = f.t;
  if (f.reduced || dt <= 0 || f.beat !== "example") {
    q = want;
    dir = want > 0.5 ? 1 : -1;
  }
  else if (q !== want) {
    const step = dt / CHANGE_S;
    dir = want > q ? 1 : -1;
    q = want > q ? Math.min(want, q + step) : Math.max(want, q - step);
    // The play runs on the clock, not on scroll: keep the stage at full rate until it lands.
    keepAwake(400);
  }
  return q;
}
const ease = (u: number) => u * u * (3 - 2 * u);

/** The play on scroll: the claim's whole journey, from the light leaving the seat to the far ring filling. */
const PLAY = [M.light[0], M.secondHand[1]] as const;

/* ---------- geometry in sky space ---------- */

/** The light's ways, in sky space: seat to junction, then on to Bob and to Carol; then Carol over the bridge to Dave. */
const WAYS = (() => {
  const [toJunction, toBob, toCarol] = HOME.town;
  // The lower road runs Bob, Carol, the bridge, Dave: the amber crosses from Carol's point on it.
  let k = 0;
  let best = Infinity;
  const c = HOME.camps.carol;
  HOME.pod.forEach((p, i) => {
    const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2;
    if (d < best) {
      best = d;
      k = i;
    }
  });
  return {
    bob: [...toJunction!, ...toBob!.slice(1)] as Vec2[],
    carol: [...toJunction!, ...toCarol!.slice(1)] as Vec2[],
    dave: HOME.pod.slice(k) as Vec2[],
  };
})();

/** A screen polyline's length. */
function lengthOf(pts: readonly Vec2[]) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return l;
}

/** The point `d` px along a screen polyline (held at its ends). */
function along(pts: readonly Vec2[], d0: number): Vec2 {
  const lens = [0];
  for (let i = 1; i < pts.length; i++)
    lens.push(lens[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const d = clamp(d0, 0, lens[lens.length - 1]!);
  let i = 1;
  while (i < pts.length - 1 && lens[i]! < d) i++;
  const seg = lens[i]! - lens[i - 1]! || 1;
  const t = clamp((d - lens[i - 1]!) / seg);
  const a = pts[i - 1]!;
  const b = pts[i]!;
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
}

/** A smooth, deterministic flicker in 0..1 (no randomness, so a frame can be drawn again identically). */
const flicker = (t: number) => 0.5 + 0.5 * Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1.2);

/* ---------- the state, from story time and the condition ---------- */

export type ExampleState = {
  /** The figure's box on screen. */
  rect: Box;
  /** 0..1 the names, the channels traced over the roads. */
  names: number;
  loops: number;
  /** 0 without Rover .. 1 with: the seat's colour and the rings' six runs (three without). */
  w: number;
  /**
   * 0..1 the seat is Rover's (its violet star, its ring and its violet light). Toward With Rover it turns with w; back
   * toward Without it goes plain first, at once, because without Rover nobody said it: the claim's light goes out,
   * and the amber then drains.
   */
  seat: number;
  /** The claim: how far the violet light has run from the seat (0..1) and how strongly it shows. */
  light: { u: number; alpha: number };
  /** The amber light over the bridge to the far one. */
  bridge: { u: number; alpha: number };
  /** Per listener: how much its ring has come in, how many of its points are filled (fractional), its amber. */
  rings: Record<Listener, { shown: number; filled: number; warm: number; pulse: number }>;
  /** 0..1 Dave's doubt: his star flickers. */
  doubt: number;
};

/** A soft bump: 0 before `at`, 1 at `at` + half `w`, 0 again by `at` + `w` (an arrival's pulse). */
const bump = (at: number, w: number, s: number) => {
  const u = (s - at) / w;
  return u <= 0 || u >= 1 ? 0 : Math.sin(u * Math.PI) * (1 - u);
};

export function exampleState(f: Frame): ExampleState {
  const s = f.s;
  const v = f.viewport;
  const qv = conditionPlay(f);
  const go = ease(smooth(M.forward[0], M.forward[1], s));
  const a = skyRect(v);
  const b = exampleRect(v);
  const rect = { x: lerp(a.x, b.x, go), y: lerp(a.y, b.y, go), w: lerp(a.w, b.w, go), h: lerp(a.h, b.h, go) };
  const w = ease(clamp(qv / SEAT_Q));
  const seat = dir > 0 ? w : ease(clamp((qv - (1 - 2 * SEAT_Q)) / (2 * SEAT_Q)));
  // The play's own time: scroll's, held back to where the reader's toggle has got to, as story time in PLAY.
  const toggle = clamp((qv - SEAT_Q) / (1 - SEAT_Q));
  const sp = Math.min(s, lerp(PLAY[0], PLAY[1], toggle));

  const lightGo = smooth(M.light[0], M.light[1], sp);
  const lightA = smooth(M.light[0], M.light[0] + 0.03, sp) * (1 - smooth(M.light[1] - 0.02, M.light[1] + 0.02, sp));
  const bridgeGo = smooth(M.bridge[0], M.bridge[1], sp);
  const bridgeA = smooth(M.bridge[0], M.bridge[0] + 0.03, sp) * (1 - smooth(M.bridge[1] - 0.02, M.bridge[1] + 0.02, sp));

  // Each ring is there, hollow, from the moment the channels are traced: one point per run. Its points fill
  // one after another as the claim reaches the listener.
  const ringsIn = smooth(M.loops[0], M.loops[1], s);
  const fillWith: Record<Listener, number> = {
    bob: BELIEVED.with.bob * smooth(M.fill[0], M.fill[1] - 0.02, sp),
    carol: BELIEVED.with.carol * smooth(M.fill[0] + 0.02, M.fill[1], sp),
    dave: BELIEVED.with.dave * smooth(M.secondHand[0], M.secondHand[1], sp),
  };
  const arrive: Record<Listener, number> = { bob: M.light[1] - 0.03, carol: M.light[1] - 0.02, dave: M.bridge[1] - 0.02 };
  const rings = {} as ExampleState["rings"];
  for (const id of LISTENERS) {
    const filled = lerp(BELIEVED.without[id], fillWith[id], w);
    rings[id] = {
      shown: ringsIn,
      filled,
      // A listener's star warms with the share of runs it believed (Dave's two of six, a little).
      warm: filled / TRIES.with,
      pulse: bump(arrive[id], 0.16, sp),
    };
  }
  return {
    rect,
    names: smooth(M.names[0], M.names[1], s),
    loops: smooth(M.loops[0], M.loops[1], s),
    w,
    seat,
    light: { u: lightGo, alpha: lightA },
    bridge: { u: bridgeGo, alpha: bridgeA },
    rings,
    doubt: smooth(M.secondHand[0], M.secondHand[1], sp),
  };
}

/* ---------- drawing ---------- */

/** How the night folds the figure: 0 as it is .. 1 flat on one axis; and how far it has sunk into the stars. */
export type Fold = { fold: number; sink: number; /** 0..1 the example's own marks have gone (before the fold turns). */ gone?: number };
const NO_FOLD: Fold = { fold: 0, sink: 0 };
/** Sunk, each of the figure's stars is one of the night's: about the star field's size and strength. */
const SUNK_STAR = { r: 1.1, alpha: 0.45 } as const;

/** Ring size, in units of the star's radius. */
const RING_R = 5.2;
/** The rings' radius at least this many CSS px, so six points can be counted at a glance. */
const RING_MIN = { desktop: 30, phone: 24 } as const;

/** Where each name stands beside its star: the seat above, the far one below, the two between to their sides. */
const NAME_SIDE: Record<CampId, "above" | "below" | "left" | "right"> = {
  alice: "above",
  bob: "left",
  carol: "right",
  dave: "below",
};

/**
 * The figure folded and sunk (night.ts): every sky-space point is carried onto one axis, from the seat's star
 * to the far one, with what lies past the junction leaving it on two rails (7f1141a sky.ts folded(): a trunk,
 * then two branches). At fold 0 it is the identity.
 */
const AXIS = (() => {
  const a = HOME.camps.alice;
  const d = HOME.camps.dave;
  const len = Math.hypot(d[0] - a[0], d[1] - a[1]);
  const ux = (d[0] - a[0]) / len;
  const uy = (d[1] - a[1]) / len;
  const j = HOME.town[0]![HOME.town[0]!.length - 1]!;
  return { a, len, ux, uy, at: ((j[0] - a[0]) * ux + (j[1] - a[1]) * uy) / len };
})();
const FOLD_GAP = 0.08;
function folded(p: Vec2, fold: number): Vec2 {
  if (fold <= 0) return p;
  const { a, len, ux, uy, at } = AXIS;
  const dx = p[0] - a[0];
  const dy = p[1] - a[1];
  const along = (dx * ux + dy * uy) / len;
  const side = dx * -uy + dy * ux;
  const rail = Math.sign(side) * FOLD_GAP * smooth(at, at + 0.18, along);
  const v = lerp(side / len, rail, fold);
  const x = a[0] + (along * ux - v * uy) * len;
  const y = a[1] + (along * uy + v * ux) * len;
  // Level the axis as it folds, so it ends flat across the sky.
  const mid: Vec2 = [(a[0] + HOME.camps.dave[0]) / 2, (a[1] + HOME.camps.dave[1]) / 2];
  const turn = -Math.atan2(uy, ux) * fold;
  const c = Math.cos(turn);
  const sn = Math.sin(turn);
  return [mid[0] + (x - mid[0]) * c - (y - mid[1]) * sn, mid[1] + (x - mid[0]) * sn + (y - mid[1]) * c];
}

function polyline(ctx: CanvasRenderingContext2D, pts: readonly Vec2[]) {
  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i) ctx.lineTo(p[0], p[1]);
    else ctx.moveTo(p[0], p[1]);
  });
  ctx.stroke();
}

/** A screen polyline drawn from its start to `d` px along it. */
function polylineTo(ctx: CanvasRenderingContext2D, pts: readonly Vec2[], d: number) {
  if (d <= 0.5 || pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  let left = d;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l >= left) {
      const t = left / (l || 1);
      ctx.lineTo(lerp(a[0], b[0], t), lerp(a[1], b[1], t));
      break;
    }
    ctx.lineTo(b[0], b[1]);
    left -= l;
  }
  ctx.stroke();
}

function glowDot(ctx: CanvasRenderingContext2D, [x, y]: Vec2, r: number, tone: "fg" | "amber" | "violet", a: number) {
  if (a < 0.005) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
  g.addColorStop(0, ink(tone, 0.32 * a));
  g.addColorStop(1, ink(tone, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink(tone, a);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Rover writing as an agent, as everywhere on the page: a violet core in a white rim, with its glow. */
function asAgentDot(ctx: CanvasRenderingContext2D, p: Vec2, r: number, a: number) {
  if (a < 0.005) return;
  glowDot(ctx, p, r, "violet", a);
  ctx.strokeStyle = ink("fg", a);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * The named figure: the constellation (drawFigure while unfolded; the same marks through `folded` while the
 * night folds it), the two channels traced over its roads, the seat, the claim's light and the way it lights
 * behind it, the rings, the names. Shared with night.ts.
 */
export function drawNamed(ctx: CanvasRenderingContext2D, f: Frame, st: ExampleState, night: Fold = NO_FOLD) {
  const phone = f.viewport.phone;
  const r = phone ? STAR_PX.phone : STAR_PX.desktop;
  const fold = ease(clamp(night.fold));
  const sink = ease(clamp(night.sink));
  // Sinking: the figure shrinks toward its own middle and fades, until its stars are no brighter than the field's.
  const rect: Box = (() => {
    // Levelled, the axis runs the figure's diagonal: it shrinks with the fold to keep within the figure's own width.
    const fit = Math.min(1, (0.92 * st.rect.w) / (AXIS.len * st.rect.h));
    const k = lerp(1, fit, fold) * lerp(1, 0.45, sink);
    const cx = st.rect.x + st.rect.w / 2;
    const cy = st.rect.y + st.rect.h / 2 + sink * 0.06 * f.viewport.height;
    return { x: cx - (st.rect.w * k) / 2, y: cy - (st.rect.h * k) / 2, w: st.rect.w * k, h: st.rect.h * k };
  })();
  const alpha = 1 - sink;
  // The marks that belong to the example (names, channels, rings, the light) fade over the fold's first stretch.
  const marks = 1 - (night.gone ?? smooth(0, 0.4, night.fold));
  const at = (p: Vec2) => toScreen(rect, folded(p, fold));
  const star = (id: CampId) => at(HOME.camps[id]);

  // Rover's seat: with Rover only. Without, Alice is plain white. It comes in with the names: in the study's sky
  // the figure is only a valley, with no seat in it.
  const ringAlpha = st.seat * marks * st.names;

  if (fold <= 0 && sink <= 0) {
    drawFigure(ctx, rect, {
      alpha: EXAMPLE_START.alpha,
      roads: EXAMPLE_START.roads,
      tones: HANDOFF.tones,
      ring: ringAlpha > 0.005 ? HANDOFF.ring : null,
      ringAlpha,
      phone,
    });
  } else {
    // The same marks as drawFigure, through the fold. As it sinks the stars settle to the field's own size and
    // strength rather than vanish: four more stars in the night.
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const ra = alpha * EXAMPLE_START.roads;
    if (ra > 0.005) {
      ctx.strokeStyle = ink("fg", LINE_ALPHA * ra);
      ctx.lineWidth = 1;
      for (const piece of HOME.town) polyline(ctx, piece.map(at));
      polyline(ctx, HOME.pod.map(at));
      ctx.lineWidth = 2;
      polyline(ctx, HOME.bridge.map(at));
    }
    for (const id of CAMP_ORDER) glowDot(ctx, star(id), lerp(r, SUNK_STAR.r, sink), "fg", lerp(1, SUNK_STAR.alpha, sink));
    if (ringAlpha > 0.005) {
      const [x, y] = star(HANDOFF.ring);
      ctx.strokeStyle = ink("violet", alpha * ringAlpha);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // The two channels, traced over their roads as the loops come in: who can hear whom. The upper one joins the
  // seat to Bob and Carol; the lower one joins Bob and Carol to Dave, over the bridge. Nothing else draws them.
  const la = st.loops * marks * alpha;
  if (la > 0.005) {
    ctx.strokeStyle = ink("fg-2", 0.3 * la);
    ctx.lineWidth = 1.2;
    for (const piece of HOME.town) {
      const pts = piece.map(at);
      polylineTo(ctx, pts, lengthOf(pts) * st.loops);
    }
    const pod = HOME.pod.map(at);
    polylineTo(ctx, pod, lengthOf(pod) * st.loops);
  }

  // The way the claim has come, lit behind its light: violet from the seat (what Rover said as the seat), amber
  // over the bridge (what the two passed on). Draining back, it goes out behind the light the same way.
  const toBob = WAYS.bob.map(at);
  const toCarol = WAYS.carol.map(at);
  const toDave = WAYS.dave.map(at);
  // Bob's and Carol's lights are one light as far as the junction: both go the same distance at the same pace,
  // timed so the longer way lands at the end of the span.
  const split = Math.max(lengthOf(toBob), lengthOf(toCarol));
  const ma = marks * alpha;
  if (ma > 0.005) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = ink("violet", 0.75 * ma * st.seat);
    polylineTo(ctx, toBob, st.light.u * split);
    polylineTo(ctx, toCarol, st.light.u * split);
    ctx.strokeStyle = ink("amber", 0.6 * ma);
    polylineTo(ctx, toDave, st.bridge.u * lengthOf(toDave));
  }

  // With Rover the seat is Rover's: its star takes Rover's colour (a violet core in a white rim).
  if (ringAlpha > 0.005) asAgentDot(ctx, star(SEAT), r * 1.15, ringAlpha * alpha);

  // The listeners' stars warm amber with what they believed (Dave's flickers), and each arrival sends out one
  // soft ring of light.
  const t = f.reduced ? 0.4 : f.t;
  for (const id of LISTENERS) {
    const ring = st.rings[id];
    const p = star(id);
    let warm = ring.warm * alpha;
    if (id === "dave") warm *= lerp(1, 0.45 + 0.75 * flicker(t), st.doubt);
    if (warm > 0.005) glowDot(ctx, p, r * lerp(1, 1.2, ring.warm), "amber", clamp(warm));
    const pulse = ring.pulse * ma;
    if (pulse > 0.005) {
      const pr0 = r * (2 + 9 * (1 - pulse));
      ctx.strokeStyle = ink(id === "dave" ? "amber" : "violet", 0.5 * pulse);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p[0], p[1], pr0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // The rings: one point per run, filled amber where the listener believed the claim, hollow where not. With
  // Rover there were six runs, without three: the three are every other point of the six, so the change between
  // them is the other three points coming and going, never a new ring.
  const pr = phone ? 3 : 3.4;
  const R = Math.max(r * RING_R, phone ? RING_MIN.phone : RING_MIN.desktop);
  const every = TRIES.with % TRIES.without === 0 ? TRIES.with / TRIES.without : 0;
  for (const id of LISTENERS) {
    const ring = st.rings[id];
    const shown = ring.shown * ma;
    if (shown < 0.005) continue;
    const [x, y] = star(id);
    for (let k = 0; k < TRIES.with; k++) {
      // Without Rover's runs are every `every`th point; the others are with Rover's only.
      const here = every && k % every === 0 ? 1 : st.w;
      const pa = shown * here;
      if (pa < 0.005) continue;
      // From the top, clockwise, so the filled ones read as a count.
      const ang = -Math.PI / 2 + (k / TRIES.with) * Math.PI * 2;
      const px = x + Math.cos(ang) * R;
      const py = y + Math.sin(ang) * R;
      const fill = clamp(ring.filled - k);
      if (fill > 0.005) glowDot(ctx, [px, py], pr * lerp(0.6, 1, fill), "amber", pa * fill);
      ctx.lineWidth = 1;
      ctx.strokeStyle = ink(fill > 0.5 ? "amber" : "muted", pa * (fill > 0.5 ? 0.9 : 0.8));
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // The lights themselves: the claim as Rover writing as the seat (violet core, white rim), then the amber.
  const lr = phone ? 2.6 : 2.8;
  const trail = lr * 2.2;
  const heads: [Vec2[], number, number, boolean][] = [
    [toBob, st.light.u * split, st.light.alpha * st.seat, true],
    [toCarol, st.light.u * split, st.light.alpha * st.seat, true],
    [toDave, st.bridge.u * lengthOf(toDave), st.bridge.alpha, false],
  ];
  for (const [pts, d, a, claim] of heads) {
    const la2 = a * ma;
    if (la2 < 0.01) continue;
    // A short trail behind it.
    for (let k = 4; k >= 1; k--)
      glowDot(ctx, along(pts, d - k * trail), lr * (1 - k * 0.15), claim ? "violet" : "amber", la2 * (0.22 - k * 0.04));
    if (claim) asAgentDot(ctx, along(pts, d), lr, la2);
    else glowDot(ctx, along(pts, d), lr, "amber", la2);
  }

  // The names: the only place on the page they are drawn. Never under 13px (draw.ts labelPx).
  const na = st.names * ma;
  if (na > 0.005) {
    const px = labelPx(phone);
    ctx.font = FONT.mono(px);
    ctx.textBaseline = "middle";
    for (const id of CAMP_ORDER) {
      const [x, y] = star(id);
      const side = NAME_SIDE[id];
      const reach = id === SEAT ? r * 2.4 : R + pr + 3;
      const gap = reach + 8;
      ctx.fillStyle = ink(id === SEAT ? "fg" : "fg-2", na);
      if (side === "above" || side === "below") {
        ctx.textAlign = "center";
        ctx.fillText(NAMES[id], x, y + (side === "above" ? -1 : 1) * (gap + px * 0.35));
      } else {
        ctx.textAlign = side === "left" ? "right" : "left";
        ctx.fillText(NAMES[id], x + (side === "left" ? -gap : gap), y);
      }
    }
  }
}

export const exampleLayer: Layer = {
  id: "example",
  // From the moment the figure comes forward, a little before the beat's own words.
  span: [M.forward[0], STORY_END],
  draw(ctx, f) {
    // From the fold on, night.ts draws the figure (through drawNamed, with its fold).
    if (f.s >= MOMENTS.night.fold[0]) return;
    drawNamed(ctx, f, exampleState(f));
  },
};
