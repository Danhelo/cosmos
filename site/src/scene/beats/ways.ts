/*
 * The ways layer (unit C). "Rover can join a team in three ways."
 *
 * Three stops (story.ts WAY_STOPS), each its own picture and its own sentence in the copy:
 * - Take a seat (L0): the rover, home from its tracks beside Alice's tent, rolls into the tent, and the
 *   tent's outline redraws as the car's wireframe (asRover), her lantern with the violet rim. The team takes
 *   one round of turns; the camp still speaks only on Alice's turn, and now her lights are violet (byRover:
 *   Rover wrote them). It is the seat Rover took in the story so far.
 * - Step in (L1): the rover drives out of the tent and stops on the upper road between Alice and the
 *   junction, headlights down the road toward Bob and Carol, every camp still lit and named. A white light
 *   from the junction rolls into the beams and comes out past the car violet, rewritten, and goes on to
 *   Alice; the next one goes out inside the beam and never arrives.
 * - Run the study (L2): the camera rises (camera.ts) and other valleys like this one appear on the dark
 *   plain as small camp clusters (VALLEY_OFFSETS: a picture, with no count). A dashed route is drawn
 *   between them first, then the rover drives it, each dash going solid behind it, and each valley lights
 *   its camps in turn as it arrives. Nothing glows as a final answer.
 *
 * The picture follows story time; a pressed row (WaysList.tsx) scrolls to its stop's rest. Under reduced
 * motion each stop is its rest, held.
 */
import { ink, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, WAY_STOPS } from "../story";
import {
  at,
  CAMP_ORDER,
  CAMPS,
  type CampId,
  GATE_UPPER,
  nearest,
  PARK_ALICE,
  type Path,
  type Pose,
  ROADS,
  SEAT_ALICE,
  spline,
  VALLEY_OFFSETS,
  type Vec2,
} from "../world";
import { speakTurn } from "./imagine";
import { TRACKS_HOME } from "./tracks";

const BEAT = beatById("ways");
const [SEAT, STEP, STUDY] = WAY_STOPS as unknown as [
  (typeof WAY_STOPS)[number],
  (typeof WAY_STOPS)[number],
  (typeof WAY_STOPS)[number],
];

/** The heading the base layer parks the rover with beside Alice. */
const PARKED = -Math.PI / 2;
/** The heading the camp-as-rover is drawn with (draw.ts drawCamp). */
const SEATED = SEAT_ALICE.ang;

/** Story times inside the stops (each stop's rest is its complete still). */
const T = {
  /** Take a seat: the drive in, the tent becoming the car, the round of turns, and the car stepping out. */
  seatDrive: [SEAT.from + 0.04, SEAT.from + 0.3] as const,
  morph: [SEAT.from + 0.26, SEAT.from + 0.4] as const,
  turns: [SEAT.rest - 0.3, SEAT.rest + 0.18] as const,
  unmorph: [SEAT.to - 0.09, SEAT.to + 0.01] as const,
  /** Step in: the drive to the gate, the camps going dark and back, the two lights. */
  gateDrive: [STEP.from + 0.01, STEP.from + 0.42] as const,
  /** Dave goes quiet before the camera narrows onto the upper road, so his name never meets the frame's edge. */
  dark: [SEAT.to - 0.22, STEP.from + 0.06] as const,
  light: [STEP.from + 0.1, STEP.rest + 0.15] as const,
  lightOut: [STEP.rest + 0.1, STEP.rest + 0.17] as const,
  dropped: [STEP.from + 0.33, STEP.rest + 0.07] as const,
  back: [STUDY.from + 0.0, STUDY.from + 0.25] as const,
  /**
   * Ask it a question: the camera rises first (camera.ts); once it has mostly arrived the valleys come in,
   * the route is drawn, the rover drives it, and the valleys sink slowly as the ending rises.
   */
  home: [STUDY.from + 0.0, STUDY.from + 0.16] as const,
  valleys: [STUDY.from + 0.32, STUDY.from + 0.52] as const,
  dashes: [STUDY.from + 0.42, STUDY.from + 0.62] as const,
  drive: [STUDY.from + 0.58, STUDY.to - 0.04] as const,
  fade: [STUDY.to - 0.02, STUDY.to + 0.5] as const,
} as const;

/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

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

/* ---------- take a seat ---------- */

/** From beside Alice's tent, where the tracks beat left it, into her tent. */
const TO_SEAT: Path = spline([[TRACKS_HOME.x, TRACKS_HOME.y], [-4.55, 12.45], [CAMPS.alice.x, CAMPS.alice.y]]);

/** One round in the schedule's order (Alice's turn, Rover in her seat, comes first). */
const ROUND: readonly CampId[] = ["alice", "bob", "carol", "dave"];
const TURN_LEN = (T.turns[1] - T.turns[0]) / ROUND.length;

/* ---------- step in ---------- */

/** Alice's piece of the upper road (Alice to the junction), and where the car stands on it. */
const UPPER = ROADS.town[0]!;
const GATE_L = nearest(UPPER, GATE_UPPER.x, GATE_UPPER.y);
/** From Alice's tent down the upper road to the gate. */
const TO_GATE: Path = spline(points(UPPER, 0, GATE_L));
/** From the gate back up the road to beside Alice's tent. */
const GATE_HOME: Path = spline([...points(UPPER, 0.6, GATE_L).reverse(), PARK_ALICE]);

/* ---------- run the study ---------- */

type Valley = {
  /** The valley's roads, as this valley's pieces moved over. */
  roads: Path[];
  /** Its four camps. */
  camps: Vec2[];
  /** Length along ROUTE where the rover reaches it. */
  at: number;
};

const shift = (p: Path, [dx, dy]: Vec2): Path => ({ p: p.p.map(([x, y]) => [x + dx, y + dy] as const), len: p.len, total: p.total });
const stopOf = ([dx, dy]: Vec2): Vec2 => [PARK_ALICE[0] + dx, PARK_ALICE[1] + dy];

/**
 * The route: from beside Alice's tent round every other valley and home again, visiting each at its own
 * Alice's spot, in the order that makes one loop without crossing itself.
 */
const ORDER: readonly Vec2[] = (() => {
  const angle = ([x, y]: Vec2) => Math.atan2(y - PARK_ALICE[1], x - PARK_ALICE[0]);
  // Round the home valley, counter-clockwise, starting with the valley furthest up and to the left.
  const sorted = VALLEY_OFFSETS.slice().sort((a, b) => {
    const wrap = (v: number) => (v < 1.2 ? v + Math.PI * 2 : v);
    return wrap(angle(stopOf(a))) - wrap(angle(stopOf(b)));
  });
  return sorted;
})();
const ROUTE: Path = spline([PARK_ALICE, ...ORDER.map(stopOf), PARK_ALICE], 0.1);

const VALLEYS: readonly Valley[] = ORDER.map((o) => ({
  roads: [...ROADS.town, ...ROADS.pod].map((p) => shift(p, o)),
  camps: CAMP_ORDER.map((id) => [CAMPS[id].x + o[0], CAMPS[id].y + o[1]] as Vec2),
  at: nearest(ROUTE, ...stopOf(o)),
}));
/** Route length between one camp lighting and the next in a valley (the schedule's order). */
const CAMP_STEP = 1.6;

/** The route as dashes ahead of the rover and a solid line behind it. */
const DASH = [3, 6];

/* ---------- the pose ---------- */

function setPose(f: Frame, p: Pose & { path?: Path | null; l?: number }, extra: { alpha?: number; beam?: number } = {}) {
  const r = f.rover;
  r.path = p.path ?? null;
  r.l = p.l ?? 0;
  r.x = p.x;
  r.y = p.y;
  r.ang = p.ang;
  r.lift = 0;
  r.alpha = extra.alpha ?? 1;
  r.live = true;
  r.reverse = false;
  r.beam = extra.beam ?? 0.6;
}

/** The pose `u` (0..1, eased) along `path`, turning from `from` at the start and onto `to` at the end. */
function drive(path: Path, u: number, from: number, to: number, ease = 0.14): Pose & { path: Path; l: number } {
  const e = u * u * (3 - 2 * u);
  const l = path.total * e;
  const q = at(path, l);
  let ang = q.ang;
  ang += turn(ang, from) * (1 - smooth(0, ease, e));
  ang += turn(ang, to) * smooth(1 - ease, 1, e);
  return { x: q.x, y: q.y, ang, path, l };
}

const span = (a: readonly [number, number], s: number) => clamp((s - a[0]) / (a[1] - a[0]));

/* ---------- the layer ---------- */

export const waysLayer: Layer = {
  id: "ways",
  span: [BEAT.from, T.fade[1]],
  update(f) {
    const s = f.s;

    // The rover, stop by stop.
    // One car the whole way, at one size: it rolls into Alice's tent and sits where the tent stood (the tent
    // fades from under it), then rolls out again. It turns over the long middle of each drive, never at once.
    if (s < T.seatDrive[1]) {
      setPose(f, drive(TO_SEAT, span(T.seatDrive, s), TRACKS_HOME.ang, SEATED, 0.45), { beam: 0.75 });
    } else if (s < T.unmorph[0]) {
      setPose(f, { ...SEAT_ALICE }, { beam: 0.6 });
    } else if (s < T.back[0]) {
      const p = drive(TO_GATE, span(T.gateDrive, s), SEATED, GATE_UPPER.ang, 0.4);
      setPose(f, p, { beam: lerp(0.6, 1, span(T.gateDrive, s)) });
    } else if (s < T.drive[0]) {
      setPose(f, drive(GATE_HOME, span(T.back, s), GATE_UPPER.ang, PARKED), { beam: 0.6 });
    } else {
      setPose(f, drive(ROUTE, span(T.drive, s), PARKED, PARKED), { beam: 0.6 });
    }

    // Take a seat: Alice's tent becomes the car, her lantern keeps the violet rim.
    const alice = f.camps.alice;
    const seated = smooth(T.morph[0], T.morph[1], s) * (1 - smooth(T.unmorph[0], T.unmorph[1], s));
    alice.asRover = seated;
    alice.rim = Math.max(alice.rim, seated);

    // One round of turns: the team's lights white, Alice's (Rover in her seat) violet.
    if (s >= T.turns[0] && s < T.turns[1]) {
      const i = Math.min(ROUND.length - 1, Math.floor((s - T.turns[0]) / TURN_LEN));
      const p = (s - T.turns[0]) / TURN_LEN - i;
      const who = ROUND[i]!;
      const ends = smooth(T.turns[0], T.turns[0] + 0.03, s) * (1 - smooth(T.turns[1] - 0.03, T.turns[1], s));
      speakTurn(f, who, f.reduced ? 0.5 : p, who === "alice" ? "byRover" : "team", f.reduced ? 1 : ends, f.reduced);
    }

    // Step in: the camps on the upper road stay lit and named; Dave, out of this picture, goes quiet so his
    // name is never cut by the frame's edge.
    const dim = smooth(T.dark[0], T.dark[1], s) * (1 - smooth(T.home[0], T.home[1], s));
    if (dim > 0.001) {
      f.camps.dave.shown *= 1 - dim;
      f.camps.dave.lantern *= 1 - dim;
    }
    // A white light from the junction rolls into the beams and comes out past the car violet, on to Alice.
    const [la, lb] = T.light;
    if (s > la && s < T.lightOut[1]) {
      const l = lerp(UPPER.total * 0.95, UPPER.total * 0.1, smooth(la, lb, s));
      const alpha = smooth(la, la + 0.04, s) * (1 - smooth(T.lightOut[0], T.lightOut[1], s));
      const k = 1 - smooth(GATE_L - 0.12, GATE_L + 0.12, l);
      if (k < 0.999) f.lights.push({ path: UPPER, l, kind: "team", alpha: alpha * (1 - k) });
      if (k > 0.001) f.lights.push({ path: UPPER, l, kind: "byRover", alpha: alpha * k });
    }
    // The next goes out inside the beam and never reaches the car.
    const [da, db] = T.dropped;
    if (s > da && s < db + 0.08) {
      const stop = GATE_L + (UPPER.total - GATE_L) * 0.25;
      const l = lerp(UPPER.total * 0.95, stop, smooth(da, db, s));
      const alpha = smooth(da, da + 0.04, s) * (1 - smooth(stop + 0.5, stop + 0.05, l));
      if (alpha > 0.01) f.lights.push({ path: UPPER, l, kind: "team", alpha });
    }
  },
  draw(ctx, f) {
    const s = f.s;
    if (s < STUDY.from - 0.02) return;
    const shown = smooth(T.valleys[0], T.valleys[1], s) * (1 - smooth(T.fade[0], T.fade[1], s));
    if (shown < 0.01) return;
    // From story time, never from the rover (the ending moves the rover on, and the route must not jump).
    const du = span(T.drive, s);
    const roverL = ROUTE.total * du * du * (3 - 2 * du);
    const quiet = quietFade(f);

    // The other valleys: their roads faint, their camps small, each lighting in turn as the rover arrives.
    const phone = f.viewport.phone;
    for (const v of VALLEYS) {
      const p0 = f.project(v.camps[0]![0], v.camps[0]![1]);
      if (!p0) continue;
      const q = quiet(p0.x, p0.y);
      if (q < 0.01) continue;
      for (const road of v.roads) strokePath(ctx, f, road, 0, road.total, ink("fg", 0.3 * shown * q), 1);
      v.camps.forEach(([x, y], i) => {
        const p = f.project(x, y);
        if (!p) return;
        const lit = smooth(v.at + i * CAMP_STEP, v.at + i * CAMP_STEP + 1.2, roverL);
        miniCamp(ctx, p.x, p.y, phone ? 4 : 5, shown * q, lit);
      });
    }

    // The route: drawn first as dashes, then solid behind the rover as it drives it.
    const drawn = ROUTE.total * smooth(T.dashes[0], T.dashes[1], s);
    const a = shown;
    const [w, dashA, solidA] = [1.1, 0.42, 0.62];
    strokeQuiet(ctx, f, ROUTE, roverL, drawn, ink("fg", dashA * a), w, quiet, DASH);
    strokeQuiet(ctx, f, ROUTE, 0, Math.min(roverL, drawn), ink("fg", solidA * a), w, quiet);
  },
};

/**
 * A soft mask for marks that would cross the copy column on desktop (on phone the scrim covers it): 1 out
 * in the open, easing to 0 inside the column's box.
 */
function quietFade(f: Frame) {
  const q = f.viewport.quiet;
  if (f.viewport.phone || q.w < 2) return () => 1;
  const pad = 48;
  return (x: number, y: number) => {
    const dx = Math.max(q.x - x, x - (q.x + q.w), 0);
    const dy = Math.max(q.y - y, y - (q.y + q.h), 0);
    const d = Math.max(dx, dy);
    return x < q.x + q.w + pad && y > q.y - pad && y < q.y + q.h + pad ? smooth(0, pad, d) : 1;
  };
}

/** Strokes `path` from a to b in short pieces, each faded by the quiet mask at its middle. */
function strokeQuiet(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  a: number,
  b: number,
  style: string,
  width: number,
  quiet: (x: number, y: number) => number,
  dash?: number[],
) {
  if (b <= a) return;
  const piece = 2.4;
  ctx.save();
  for (let l = a; l < b; l += piece) {
    const m = at(path, Math.min(b, l + piece / 2));
    const p = f.project(m.x, m.y);
    if (!p) continue;
    const k = quiet(p.x, p.y);
    if (k < 0.01) continue;
    ctx.globalAlpha = k;
    strokePath(ctx, f, path, l, Math.min(b, l + piece), style, width, dash);
  }
  ctx.restore();
}

/** A small camp seen from high above: an A-frame in a few strokes, and its lantern once lit (white). */
function miniCamp(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, lit: number) {
  if (lit > 0.01) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3.2);
    g.addColorStop(0, ink("fg", 0.3 * lit * alpha));
    g.addColorStop(0.4, ink("fg", 0.1 * lit * alpha));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.moveTo(x - r, y + 0.6 * r);
  ctx.lineTo(x, y - r);
  ctx.lineTo(x + r, y + 0.6 * r);
  ctx.strokeStyle = ink("fg", (0.45 + 0.4 * lit) * alpha);
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y + 0.15 * r, 1.3 + 0.6 * lit, 0, Math.PI * 2);
  ctx.fillStyle = ink("fg", (0.2 + 0.8 * lit) * alpha);
  ctx.fill();
}
