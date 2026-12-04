/*
 * One camera for the whole world. The ground shader ray-casts with it, the overlay projects with the
 * same maths, and the sky is told where its horizon is (horizonShare), so lines drawn in 2D sit exactly
 * on the shaded ground and the ground's horizon is the sky's.
 *
 * pitch: the angle below the horizon the camera looks at. 0 looks at the horizon, PI/2 straight down
 * onto the map. The camera has no yaw: it always faces +y.
 *
 * The pose is a table of keys over story time (POSE_KEYS) with one monotone cubic through them per
 * component, so it moves continuously, never overshoots, and holds still around every rest.
 */
import { clamp, lerp, smooth } from "./math";
import { beatById, MOMENTS, PROBLEM_IN, TAKEOVER } from "./story";
import { APPROACH_BEND, APPROACH_RIDGE, CAMP_ORDER, type CampId, CAMPS, FORK_POINT, ROADS, type Vec2 } from "./world";

const BEAT_REST = {
  rover: beatById("rover").rest,
  claim: beatById("claim").rest,
  spread: beatById("spread").rest,
  rewind: beatById("rewind").rest,
  record: beatById("record").rest,
};

export type Camera = {
  x: number;
  y: number;
  /** Height above the ground. */
  z: number;
  pitch: number;
  /** Half-height of the view at distance 1 (tan of half the vertical field of view). */
  fov: number;
  /** Screen shift of the optical centre, in viewport heights (desktop pushes the world right of the copy). */
  sx: number;
  sy: number;
};

export type Projected = { x: number; y: number; /** CSS px per ground unit at this depth. */ k: number };

/** Ground point to CSS pixels for a W x H viewport. Same convention as the shader's ray setup. */
export function project(cam: Camera, w: number, h: number, x: number, y: number, z = 0): Projected | null {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const rx = x - cam.x;
  const ry = y - cam.y;
  const rz = z - cam.z;
  // forward (0, cp, -sp), up (0, sp, cp), right (1, 0, 0)
  const zc = ry * cp - rz * sp;
  if (zc < 0.05) return null;
  const yc = ry * sp + rz * cp;
  const u = rx / zc / cam.fov + cam.sx;
  const v = yc / zc / cam.fov + cam.sy;
  return { x: w / 2 + u * h, y: h / 2 - v * h, k: h / (zc * cam.fov) };
}

/**
 * Where the horizon is on screen, as a share of the view's height from its bottom (the shader's
 * `0.5 + shift + tan(pitch) / fov`, clamped like the shader's). Far above 1 when looking down.
 */
export function horizonShare(cam: Camera) {
  return 0.5 + cam.sy + clamp(Math.tan(cam.pitch) / cam.fov, -50, 50);
}

/**
 * How the stage takes over from the hero. Story time runs below 0 while the stage slides in under the
 * hero (s = -1 when its top reaches the viewport's foot); s0 is the takeover (story.ts TAKEOVER), when the
 * hero's words have gone and only its lower sky is left.
 * - pitch: while s < s0, the pitch that puts this camera's horizon exactly where the hero's horizon is
 *   on screen (Stage measures it every frame), or null to use p0.
 * - p0: that pitch at s0, where the tilt down onto the valley starts.
 * - prog: the hero's camera progress, carried on past the hero toward 1 as this camera climbs.
 */
export type Lead = { s0: number; p0: number; pitch: number | null; prog: number };

export const NO_LEAD: Lead = { s0: 0, p0: 0.05, pitch: null, prog: 1 };

/** The pitch that puts the horizon at `yh` viewport heights from the top (no vertical shift). */
export function pitchForHorizon(yh: number, fov: number) {
  return Math.atan(fov * (0.5 - yh));
}

export function fovFor(phone: boolean) {
  return phone ? 1.05 : 0.86;
}

type Key = { s: number; x: number; y: number; z: number; pitch: number };
type Pose = Omit<Key, "s">;

const DOWN = Math.PI / 2;
/** The valley seen from above: centred on the camps. */
const VALLEY: Pose = { x: 0, y: 7.2, z: 24, pitch: DOWN };

/** A pose `z` high, pitched `pitch` below the horizon, whose centre ray lands on the ground at (tx, ty). */
function look(tx: number, ty: number, z: number, pitch: number): Pose {
  return { x: tx, y: ty - z / Math.tan(pitch), z, pitch };
}

/** How the pitch eases over the tilt: a little slow at first, so the horizon leaves the top unhurried. */
const TILT_EASE = 1.25;

/** Every rest (story.ts) is held still for this long on either side. */
const HOLD = 0.1;

/** The rewind and the tracks, from above: the trunk, the stone, both branches and the camps (fitMap frames them). */
const REWIND: Pose = { x: -1.6, y: 6.6, z: 26, pitch: DOWN };
/** A rest held still for HOLD either side. */
const rest = (s: number, pose: Pose): Key[] => [
  { s: s - HOLD, ...pose },
  { s: s + HOLD, ...pose },
];

const [, tiltEnd] = MOMENTS.problem.tilt;

/**
 * The poses after the tilt, in story-time order: one monotone cubic runs through them per component, so
 * the camera never overshoots a key and every pair of equal keys is a hold. Each rest (story.ts) is held
 * still for HOLD on either side, and every move between two rests takes at least half a viewport.
 */
export const POSE_KEYS: readonly Key[] = [
  // problem: the valley.
  { s: tiltEnd, ...VALLEY },
  { s: 1.95, ...VALLEY },
  // rover: a tilt toward the far ridge to see the beams come over it, with the camps still in view at the
  // foot of the picture, then back down as it parks.
  { s: 2.25, ...look(-0.6, 11, 22, 0.99) },
  { s: 2.82, ...VALLEY },
  ...rest(BEAT_REST.rover, VALLEY),
  // claim and spread: the valley.
  ...rest(BEAT_REST.claim, VALLEY),
  ...rest(BEAT_REST.spread, VALLEY),
  { s: 5.45, ...VALLEY },
  // rewind and record: top-down over the fork, held while the rover drives back up its tracks.
  { s: 5.75, ...REWIND },
  ...rest(BEAT_REST.rewind, REWIND),
  ...rest(BEAT_REST.record, REWIND),
  { s: MOMENTS.night.rise[0], ...REWIND },
  // night: straight up, rising to the end of the track.
  { s: MOMENTS.night.rest, ...REWIND, z: 70 },
];

/**
 * Fritsch-Carlson tangents for a monotone cubic through (xs, ys): zero at every local extremum and on
 * every flat stretch, so the curve never overshoots its keys.
 */
function monotoneTangents(xs: readonly number[], ys: readonly number[]) {
  const n = xs.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  const m: number[] = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const a = d[i - 1]!;
    const b = d[i]!;
    if (a * b <= 0) continue;
    const h0 = xs[i]! - xs[i - 1]!;
    const h1 = xs[i + 1]! - xs[i]!;
    const w1 = 2 * h1 + h0;
    const w2 = h1 + 2 * h0;
    m[i] = (w1 + w2) / (w1 / a + w2 / b);
  }
  return m;
}

const COMPONENTS = ["x", "y", "z", "pitch"] as const;
const KEY_S = POSE_KEYS.map((k) => k.s);
const TANGENTS = Object.fromEntries(
  COMPONENTS.map((c) => [c, monotoneTangents(KEY_S, POSE_KEYS.map((k) => k[c]))]),
) as Record<(typeof COMPONENTS)[number], number[]>;

function poseAt(s: number): Pose {
  const keys = POSE_KEYS;
  if (s <= keys[0]!.s) return keys[0]!;
  const lastKey = keys[keys.length - 1]!;
  if (s >= lastKey.s) return lastKey;
  let i = 1;
  while (s >= keys[i]!.s) i++;
  const a = keys[i - 1]!;
  const b = keys[i]!;
  const h = b.s - a.s;
  const t = (s - a.s) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const out = {} as Pose;
  for (const c of COMPONENTS) {
    out[c] = h00 * a[c] + h10 * h * TANGENTS[c][i - 1]! + h01 * b[c] + h11 * h * TANGENTS[c][i]!;
  }
  return out;
}

/**
 * How much the camera keeps the map in the room beside the copy (Stage.tsx fitMap): it comes in over the
 * tilt, holds at 1 through every beat (the rover beat too: its own fit set keeps the camps and the
 * approach's last bend in frame while the beams come over the ridge), and lets go as the night rises.
 */
export function fitWeight(s: number, _phone = false) {
  const rise = MOMENTS.night.rise[0];
  return smooth(FIT_IN[0], FIT_IN[1], s) * (1 - smooth(rise - 0.05, rise + 0.15, s));
}
/** The fit comes in over the tilt (it must be whole by the time the first copy is: story.ts PROBLEM_IN). */
const FIT_IN = [TAKEOVER, TAKEOVER + 0.26] as const;

/** A point fitMap keeps in the room; a camp brings its own marks (its name, its stones) as padding. */
export type FitPoint = { p: Vec2; camp?: CampId };

const VALLEY_POINTS: readonly FitPoint[] = CAMP_ORDER.map((id) => ({ p: [CAMPS[id].x, CAMPS[id].y] as const, camp: id }));
/** The rover beat: the camps and the approach's last bend, so the car's way down is in frame with the team. */
const ROVER_POINTS: readonly FitPoint[] = [...VALLEY_POINTS, { p: APPROACH_BEND }];
const REWIND_POINTS: readonly FitPoint[] = [
  ...VALLEY_POINTS,
  { p: FORK_POINT },
  { p: ROADS.branch0.p[ROADS.branch0.p.length - 1]! },
  { p: ROADS.branch1.p[ROADS.branch1.p.length - 1]! },
];
/**
 * While the beams come over the far ridge: the camps and a point high on the approach, under a camera tilted
 * toward the ridge, so the light is seen arriving with the whole team still in frame.
 */
const RIDGE_POINTS: readonly FitPoint[] = [...VALLEY_POINTS, { p: APPROACH_RIDGE }];
const ROVER = MOMENTS.rover;
/**
 * The points fitMap keeps whole in the room, as sets and a mix between neighbours (the stage fits both and
 * blends the two cameras), so a change of set is a move, never a pop. The rover set is at full weight from
 * the first beams to past the park's rest, and hands back to the valley before the claim's light leaves.
 */
const FIT_SETS: readonly { pts: readonly FitPoint[]; until: readonly [number, number] }[] = [
  { pts: VALLEY_POINTS, until: [ROVER.beams[0] - 0.12, ROVER.beams[0]] },
  { pts: RIDGE_POINTS, until: [ROVER.drive[0] + 0.1, ROVER.drive[0] + 0.36] },
  { pts: ROVER_POINTS, until: [BEAT_REST.rover + HOLD, BEAT_REST.rover + HOLD + 0.32] },
  { pts: VALLEY_POINTS, until: [5.45, 5.75] },
  { pts: REWIND_POINTS, until: [Infinity, Infinity] },
];
export function fitPlan(s: number): { a: readonly FitPoint[]; b: readonly FitPoint[]; mix: number } {
  for (let i = 0; i < FIT_SETS.length - 1; i++) {
    const set = FIT_SETS[i]!;
    if (s < set.until[1]) return { a: set.pts, b: FIT_SETS[i + 1]!.pts, mix: smooth(set.until[0], set.until[1], s) };
  }
  const last = FIT_SETS[FIT_SETS.length - 1]!.pts;
  return { a: last, b: last, mix: 0 };
}

/** Phone: where the optical centre sits when nothing is being fitted, so a close view lands under the copy. */
const PHONE_SY = -0.17;
/** Desktop: the optical centre right of the copy column. */
const DESK_SX = 0.36;

/** The camera at story time s. */
export function cameraAt(s: number, phone: boolean, aspect = 1.6, lead: Lead = NO_LEAD): Camera {
  const fov = fovFor(phone);
  let x: number;
  let y: number;
  let z: number;
  let pitch: number;
  if (s < tiltEnd) {
    // One tilt from the hero's horizon down onto the valley, climbing as it goes. The camera swings round
    // the valley's middle (its centre ray stays on it), so the camps rise out of the horizon into place and
    // never pass under the camera.
    const down = smooth(lead.s0, tiltEnd, s);
    z = lerp(1.6, VALLEY.z, down);
    pitch = s < lead.s0 && lead.pitch !== null ? lead.pitch : lerp(lead.p0, DOWN, Math.pow(down, TILT_EASE));
    x = VALLEY.x;
    y = VALLEY.y - z / Math.tan(clamp(pitch, 0.04, DOWN));
  } else {
    ({ x, y, z, pitch } = poseAt(s));
  }
  const settle = smooth(lead.s0, tiltEnd, s);
  // The world moves out from under the copy as the copy comes in (story.ts PROBLEM_IN).
  const aside = smooth(TAKEOVER, PROBLEM_IN[1], s);
  if (phone) z *= lerp(1, 1.4, settle);
  // Desktop windows narrower than 16:10 stand a little higher, so the whole team still fits beside the copy.
  if (!phone) z *= lerp(1, clamp(1.6 / aspect, 1, 1.45), smooth(TAKEOVER + 0.06, tiltEnd, s));

  const sx = phone ? 0 : DESK_SX * aside;
  // (On phone the shift moves the horizon, so it waits until the hero has gone: its horizon is the stage's.)
  const sy = phone ? PHONE_SY * smooth(Math.max(0.05, lead.s0), 0.5, s) : 0;
  return { x, y, z, pitch: clamp(pitch, -1.2, DOWN), fov, sx, sy };
}

/** 0..1 map visibility (camps, labels), from story time. */
export function landAt(s: number) {
  return smooth(FIT_IN[0], FIT_IN[1], s) * (1 - smooth(MOMENTS.night.darken[0], MOMENTS.night.darken[1], s));
}

/**
 * The hero's landscape carried on into the tilt: its dusk (the hero's own falloff with its progress),
 * its lift, and how much of the ridges shows (all of them at the handoff, none once the ground is in).
 */
export function horizonAt(s: number, lead: Lead) {
  const p = clamp(lead.prog);
  const lift = p * p * (3 - 2 * p);
  const dusk = 1 - smooth(0, 0.7, lead.prog);
  // The ridges hand over to the ground as it comes in (groundInAt), and are gone before the first copy is
  // whole (story.ts PROBLEM_IN), so no words ever sit on them and no frame is left with neither.
  const ridge = 1 - smooth(lead.s0 - 0.14, lead.s0 + 0.06, s);
  return { dusk, lift, ridge };
}

/** 0..1 the ground canvas comes in: none while the stage slides in under the hero, all once the tilt is under way. */
export function groundInAt(s: number, lead: Lead) {
  // Never below story time 0: until the stage is pinned its canvas must stay clear (its top edge is a line).
  return s <= 0 ? 0 : smooth(Math.max(0, lead.s0 - 0.12), lead.s0 + 0.12, s);
}
