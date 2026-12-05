/*
 * The example layer, the `example` beat: the one place the team has names. The home constellation the study
 * left in the sky (constellation.ts HANDOFF at skyRect) comes forward to exampleRect, its four stars take the
 * names Alice, Bob, Carol and Dave (draw.ts NAMES, the only place they are drawn), and two faint loops show
 * who can hear whom: channels.town round Alice, Bob and Carol, channels.pod round Bob, Carol and Dave. They
 * overlap at Bob and Carol, so Dave hears only what comes through them.
 *
 * With Rover (what scroll shows): Alice's star, ring and roads to Bob and Carol take Rover's violet. A violet
 * light leaves her star, runs to the junction and splits to Bob and Carol; each has a ring of six points, one per run, and
 * all six fill amber. Then an amber light crosses the overlap, over the bridge, to Dave, whose ring fills two of
 * six while his star flickers.
 * Without Rover (the reader's toggle only): Alice is plain white, each ring has three points, none fill, and
 * no light moves. Every count is read from rumour.conditions.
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
/** The two loops, from facts.ts channels: who can hear whom. */
const LOOPS: readonly (readonly CampId[])[] = [channels.town, channels.pod];

/* ---------- the reader's toggle, eased on the animation clock ---------- */

/** 0 without Rover .. 1 with Rover, as drawn. Snaps under reduced motion and outside the beat. */
let mix = 1;
let mixT = -1;
/** Seconds a whole change takes (the stage keeps full rate for about 1.2 s after a control changes). */
const CHANGE_S = 1.0;
function conditionMix(f: Frame) {
  const want = f.condition;
  // Called by both the example and the night in one frame: step once per frame.
  if (!f.reduced && mixT >= 0 && f.t === mixT && f.beat === "example") return mix;
  const dt = mixT < 0 ? 1 : clamp(f.t - mixT, 0, 0.1);
  mixT = f.t;
  if (f.reduced || dt <= 0 || f.beat !== "example") mix = want;
  else {
    const step = dt / CHANGE_S;
    mix = want > mix ? Math.min(want, mix + step) : Math.max(want, mix - step);
  }
  return mix;
}
const ease = (u: number) => u * u * (3 - 2 * u);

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
  /** 0..1 the names, the loops (drawn on), the loops' ink. */
  names: number;
  loops: number;
  /** 0 without Rover .. 1 with, as drawn. */
  w: number;
  /** The amber light: where it is along each way (0..1) and how strongly it shows. */
  light: { u: number; alpha: number };
  bridge: { u: number; alpha: number };
  /** Per listener: how much its ring has come in, how many of its points are filled (fractional), and its amber. */
  rings: Record<Listener, { shown: number; filled: number; warm: number }>;
  /** 0..1 Dave's doubt: his star flickers. */
  doubt: number;
};

export function exampleState(f: Frame): ExampleState {
  const s = f.s;
  const v = f.viewport;
  const w = conditionMix(f);
  const go = ease(smooth(M.forward[0], M.forward[1], s));
  const a = skyRect(v);
  const b = exampleRect(v);
  const rect = { x: lerp(a.x, b.x, go), y: lerp(a.y, b.y, go), w: lerp(a.w, b.w, go), h: lerp(a.h, b.h, go) };
  const withSet = ease(clamp(w * 2 - 1));
  const withoutSet = ease(clamp(1 - w * 2));
  const claim = ease(w);

  const lightGo = smooth(M.light[0], M.light[1], s);
  const lightA = smooth(M.light[0], M.light[0] + 0.03, s) * (1 - smooth(M.light[1] - 0.02, M.light[1] + 0.02, s)) * claim;
  const bridgeGo = smooth(M.bridge[0], M.bridge[1], s);
  const bridgeA = smooth(M.bridge[0], M.bridge[0] + 0.03, s) * (1 - smooth(M.bridge[1] - 0.02, M.bridge[1] + 0.02, s)) * claim;

  // With Rover each ring comes in as the amber reaches it; without, all three at once as the loops are drawn.
  const arrive: Record<Listener, number> = {
    bob: smooth(M.light[1] - 0.05, M.light[1] + 0.01, s),
    carol: smooth(M.light[1] - 0.04, M.light[1] + 0.02, s),
    dave: smooth(M.bridge[1] - 0.05, M.bridge[1] + 0.01, s),
  };
  const fillWith: Record<Listener, number> = {
    bob: BELIEVED.with.bob * smooth(M.fill[0], M.fill[1] - 0.02, s),
    carol: BELIEVED.with.carol * smooth(M.fill[0] + 0.02, M.fill[1], s),
    dave: BELIEVED.with.dave * smooth(M.secondHand[0], M.secondHand[1], s),
  };
  const withoutIn = smooth(M.loops[0], M.loops[1], s);
  const rings = {} as ExampleState["rings"];
  for (const id of LISTENERS) {
    if (withSet > 0.001) {
      const filled = fillWith[id];
      rings[id] = {
        shown: arrive[id] * withSet,
        filled,
        // A listener's star warms with the share of runs it believed (Dave's two of six, a little).
        warm: (filled / TRIES.with) * claim,
      };
    } else {
      rings[id] = { shown: withoutIn * withoutSet, filled: BELIEVED.without[id], warm: 0 };
    }
  }
  return {
    rect,
    names: smooth(M.names[0], M.names[1], s),
    loops: smooth(M.loops[0], M.loops[1], s),
    w,
    light: { u: lightGo, alpha: lightA },
    bridge: { u: bridgeGo, alpha: bridgeA },
    rings,
    doubt: smooth(M.secondHand[0], M.secondHand[1], s) * claim,
  };
}

/* ---------- drawing ---------- */

/** How the night folds the figure: 0 as it is .. 1 flat on one axis; and how far it has sunk into the stars. */
export type Fold = { fold: number; sink: number; /** 0..1 the example's own marks have gone (before the fold turns). */ gone?: number };
const NO_FOLD: Fold = { fold: 0, sink: 0 };

/** Ring and loop sizes, in units of the star's radius. */
const RING_R = 5.2;
/** The rings' radius at least this many CSS px, so six points can be counted at a glance. */
const RING_MIN = { desktop: 30, phone: 24 } as const;
const LOOP_R: Record<"town" | "pod", number> = { town: 6.6, pod: 9.2 };

/** The rounded hull of `pts` (screen px, at least 3, convex), offset by `r`, drawn on to `u` of its length. */
function hull(ctx: CanvasRenderingContext2D, pts: readonly Vec2[], r: number, u: number, fill: string | null) {
  const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const cy = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  const ring = [...pts].sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  const n = ring.length;
  // The outward normal of each edge (i -> i+1), clockwise on screen.
  const normal = (i: number): Vec2 => {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l];
  };
  // The outline as points: at each vertex an arc from the previous edge's normal to the next one's, then the edge.
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    const n0 = normal((i - 1 + n) % n);
    const n1 = normal(i);
    let a0 = Math.atan2(n0[1], n0[0]);
    let a1 = Math.atan2(n1[1], n1[0]);
    while (a1 < a0) a1 += Math.PI * 2;
    if (a1 - a0 > Math.PI * 2 - 1e-6) a1 = a0;
    const steps = Math.max(2, Math.ceil((a1 - a0) / 0.2));
    for (let k = 0; k <= steps; k++) {
      const a = lerp(a0, a1, k / steps);
      out.push([p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r]);
    }
  }
  out.push(out[0]!);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    out.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.fill();
  }
  const end = Math.max(2, Math.round(clamp(u) * out.length));
  ctx.beginPath();
  for (let i = 0; i < end; i++) {
    const p = out[i]!;
    if (i) ctx.lineTo(p[0], p[1]);
    else ctx.moveTo(p[0], p[1]);
  }
  ctx.stroke();
}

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

/**
 * The named figure: the constellation (drawFigure while unfolded; the same marks through `folded` while the
 * night folds it), the loops, the rings, the names and the amber light. Shared with night.ts.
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
  // The marks that belong to the example (names, loops, rings, the light) fade over the fold's first stretch.
  const marks = 1 - (night.gone ?? smooth(0, 0.4, night.fold));
  const at = (p: Vec2) => toScreen(rect, folded(p, fold));
  const star = (id: CampId) => at(HOME.camps[id]);

  // Rover's seat ring: with Rover only. Without, Alice is plain white.
  // It comes in with the names: in the study's sky the figure is only a valley, with no seat in it.
  const ringAlpha = ease(st.w) * marks * st.names;
  // Under the loops the roads all but go, so the two channels read as the loops and nothing else.
  const roads = EXAMPLE_START.roads * lerp(1, 0.1, st.loops * marks);

  if (fold <= 0 && sink <= 0) {
    drawFigure(ctx, rect, {
      alpha: EXAMPLE_START.alpha,
      roads,
      tones: HANDOFF.tones,
      ring: ringAlpha > 0.005 ? HANDOFF.ring : null,
      ringAlpha,
      phone,
    });
  } else {
    // The same marks as drawFigure, through the fold.
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const ra = alpha * roads;
    if (ra > 0.005) {
      ctx.strokeStyle = ink("fg", LINE_ALPHA * ra);
      ctx.lineWidth = 1;
      for (const piece of HOME.town) polyline(ctx, piece.map(at));
      polyline(ctx, HOME.pod.map(at));
      ctx.lineWidth = 2;
      polyline(ctx, HOME.bridge.map(at));
    }
    for (const id of CAMP_ORDER) glowDot(ctx, star(id), lerp(r, 1.3, sink), "fg", alpha);
    if (ringAlpha > 0.005) {
      const [x, y] = star(HANDOFF.ring);
      ctx.strokeStyle = ink("violet", alpha * ringAlpha);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // With Rover the seat is Rover's: its star takes Rover's colour (a violet core in a white rim, as Rover
  // writing as an agent is drawn everywhere on the page) and so do its two roads to the teammates it told.
  if (ringAlpha > 0.005) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = ink("violet", 0.7 * ringAlpha * alpha);
    ctx.lineWidth = 1.4;
    polyline(ctx, WAYS.bob.map(at));
    polyline(ctx, WAYS.carol.map(at));
    const seat = star(SEAT);
    glowDot(ctx, seat, r * 1.15, "violet", ringAlpha * alpha);
    ctx.strokeStyle = ink("fg", ringAlpha * alpha);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(seat[0], seat[1], r * 1.15, 0, Math.PI * 2);
    ctx.stroke();
  }

  // The loops: who can hear whom. Drawn on round each channel's stars; they overlap at Bob and Carol.
  const la = st.loops * marks * alpha;
  if (la > 0.005) {
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    LOOPS.forEach((ids, i) => {
      ctx.strokeStyle = ink("fg-2", 0.34 * la);
      // A trace of tint inside once it is drawn: where the two overlap, at Bob and Carol, it is twice as deep.
      const tint = ink("accent", 0.045 * la * smooth(0.7, 1, st.loops));
      hull(ctx, ids.map(star), r * (i === 0 ? LOOP_R.town : LOOP_R.pod), st.loops, tint);
    });
  }

  // The listeners' stars warm amber with what they believed; Dave's flickers.
  const t = f.reduced ? 0.4 : f.t;
  for (const id of LISTENERS) {
    const ring = st.rings[id];
    let warm = ring.warm * alpha;
    if (id === "dave") warm *= lerp(1, 0.45 + 0.75 * flicker(t), st.doubt);
    if (warm > 0.005) glowDot(ctx, star(id), r * lerp(1, 1.15, ring.warm), "amber", clamp(warm));
  }

  // The rings: one point per run, filled amber where the listener believed the claim, hollow where not.
  const pr = phone ? 3 : 3.4;
  const R = Math.max(r * RING_R, phone ? RING_MIN.phone : RING_MIN.desktop);
  for (const id of LISTENERS) {
    const ring = st.rings[id];
    const shown = ring.shown * marks * alpha;
    if (shown < 0.005) continue;
    const total = st.w >= 0.5 ? TRIES.with : TRIES.without;
    const [x, y] = star(id);
    for (let k = 0; k < total; k++) {
      // From the top, clockwise, so the filled ones read as a count.
      const a = -Math.PI / 2 + (k / total) * Math.PI * 2;
      const px = x + Math.cos(a) * R;
      const py = y + Math.sin(a) * R;
      const fill = clamp(ring.filled - k);
      ctx.lineWidth = 1;
      ctx.strokeStyle = ink(fill > 0.5 ? "amber" : "muted", shown * (fill > 0.5 ? 0.9 : 0.85));
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.stroke();
      if (fill > 0.005) {
        ctx.fillStyle = ink("amber", shown * fill);
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // The amber light: from the seat to the junction, then to Bob and to Carol at once; then on to Dave.
  const lr = phone ? 2.6 : 2.8;
  // Bob's and Carol's lights are one light as far as the junction: both go the same distance at the same pace,
  // timed so the longer way lands at the end of the span.
  const toBob = WAYS.bob.map(at);
  const toCarol = WAYS.carol.map(at);
  const toDave = WAYS.dave.map(at);
  const split = Math.max(lengthOf(toBob), lengthOf(toCarol));
  // What Rover said as the seat goes out in Rover's colour; what the teammates pass on, having taken it up, in amber.
  const lights: [Vec2[], number, number, "violet" | "amber"][] = [
    [toBob, st.light.u * split, st.light.alpha, "violet"],
    [toCarol, st.light.u * split, st.light.alpha, "violet"],
    [toDave, st.bridge.u * lengthOf(toDave), st.bridge.alpha, "amber"],
  ];
  const trail = lr * 2.2;
  for (const [pts, d, a, tone] of lights) {
    const la2 = a * marks * alpha;
    if (la2 < 0.01) continue;
    // A short trail behind it.
    for (let k = 4; k >= 1; k--) glowDot(ctx, along(pts, d - k * trail), lr * (1 - k * 0.15), tone, la2 * (0.22 - k * 0.04));
    glowDot(ctx, along(pts, d), lr, tone, la2);
  }

  // The names: the only place on the page they are drawn. Never under 13px (draw.ts labelPx).
  const na = st.names * marks * alpha;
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
