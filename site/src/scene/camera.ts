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
import { DOWN, FIT_JOIN, FIT_STEP, FIT_VALLEY, type FitPoint, SEAT, STEP, VALLEY } from "./poses";
import { beatById, MOMENTS, PROBLEM_IN, TAKEOVER } from "./story";
import { CAMP_ORDER, CAMPS, FORK_POINT, ROADS, VALLEYS } from "./world";

export type { FitPoint } from "./poses";

/* The study's rest is held until the pitch starts (MOMENTS.study.pitch[0] = rest + HOLD). */
const BEAT_REST = {
  join: beatById("join").rest,
  stepIn: beatById("stepIn").rest,
  rewind: beatById("rewind").rest,
  record: beatById("record").rest,
  study: beatById("study").rest,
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

/** How the pitch eases over the tilt: a little slow at first, so the horizon leaves the top unhurried. */
const TILT_EASE = 1.25;

/** Every rest (story.ts) is held still for this long on either side. */
const HOLD = 0.1;

/** The rewind and the tracks, from above: the trunk, the stone, both branches and the camps (fitMap frames them). */
const REWIND: Pose = { x: -1.6, y: 6.6, z: 26, pitch: DOWN };
/**
 * The study's field: the bounding box of every valley's camps (world.ts VALLEYS), in ground units. The camera
 * centres on it, high enough that all thirteen fit the room beside (desktop) or under (phone) the copy.
 */
const FIELD = (() => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [ox, oy] of VALLEYS) {
    for (const id of CAMP_ORDER) {
      xs.push(CAMPS[id].x + ox);
      ys.push(CAMPS[id].y + oy);
    }
  }
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
})();
/** A pose `z` high at `pitch`, its centre ray on (tx, ty) (poses.ts look, as a key). */
const lookAt = (tx: number, ty: number, z: number, pitch: number): Pose => ({ x: tx, y: ty - z / Math.tan(pitch), z, pitch });
/**
 * (a) Up off the fork, tilting as it climbs: the home valley shrinks to its sheet while the plain round it gains
 * depth, so the move reads as the camera rising over a landscape, not as the picture getting small.
 */
const RISEN: Pose = lookAt(REWIND.x + 1.2, REWIND.y + 3.5, 58, 1.2);
/** (b, c) The thirteen valleys and the route, seen at a slant: the near ones larger, the far ones smaller. */
const STUDY: Pose = lookAt(FIELD.x, FIELD.y + 1, 150, 1.1);
/** Phone: the study's height against the valley's (with the phone's own 1.4), so the field fills the width under the copy. */
const PHONE_STUDY = 0.86;
/** (e) Where the lift ends: higher, the pitch eased from straight down toward the horizon. */
const SKY_PITCH = 0.32;
/** (e) The plain tilted away: about 38 degrees below the horizon, the ground still in. */
const TILTED = 0.66;
/** A rest held still for HOLD either side. */
const rest = (s: number, pose: Pose): Key[] => [
  { s: s - HOLD, ...pose },
  { s: s + HOLD, ...pose },
];

const [, tiltEnd] = MOMENTS.problem.tilt;

/**
 * The poses after the tilt, in story-time order: one monotone cubic runs through them per component, so
 * the camera never overshoots a key and every pair of equal keys is a hold. Each rest (story.ts) is held
 * still for HOLD on either side.
 */
export const POSE_KEYS: readonly Key[] = [
  // problem: the valley.
  { s: tiltEnd, ...VALLEY },
  { s: 1.75, ...VALLEY },
  // join: lower and tilted, so the car in the seat camp reads as a car.
  ...rest(BEAT_REST.join, SEAT),
  { s: 2.8, ...SEAT },
  // stepIn: over the upper road, the car at the gate.
  { s: 2.98, ...STEP },
  { s: BEAT_REST.stepIn + HOLD, ...STEP },
  { s: 3.85, ...STEP },
  // rewind and record: top-down over the fork, held while the rover drives back up its tracks.
  { s: 4.05, ...REWIND },
  ...rest(BEAT_REST.rewind, REWIND),
  ...rest(BEAT_REST.record, REWIND),
  { s: MOMENTS.study.rise[0] - 0.05, ...REWIND },
  // study (a): straight up off the fork; (b) over the whole field as the valleys open; (c) held for the drive.
  { s: MOMENTS.study.rise[1], ...RISEN },
  { s: MOMENTS.study.valleys[1] + 0.05, ...STUDY },
  ...rest(BEAT_REST.study, STUDY),
  // (e) the many become the sky: the camera pitches up off the field (its centre ray kept on it), so the plain
  // and its valleys tilt away under a rising horizon while the ground is still there to see; then higher, the
  // pitch eased to the horizon, as the points are carried up. Held through the example.
  { s: MOMENTS.study.pitch[1], ...lookAt(FIELD.x, FIELD.y, STUDY.z * 1.05, TILTED) },
  { s: MOMENTS.study.lift[1], ...lookAt(FIELD.x, FIELD.y, STUDY.z * 1.3, SKY_PITCH) },
  { s: MOMENTS.night.rest, ...lookAt(FIELD.x, FIELD.y, STUDY.z * 1.3, SKY_PITCH) },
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
 * tilt, holds at 1 through the valley's beats, and lets go as the study rises, because the study frames itself.
 */
export function fitWeight(s: number, _phone = false) {
  const rise = MOMENTS.study.rise[0];
  return smooth(FIT_IN[0], FIT_IN[1], s) * (1 - smooth(rise, rise + 0.2, s));
}
/** The fit comes in over the tilt (it must be whole by the time the first copy is: story.ts PROBLEM_IN). */
const FIT_IN = [TAKEOVER, TAKEOVER + 0.26] as const;

const REWIND_POINTS: readonly FitPoint[] = [
  ...FIT_VALLEY,
  { p: FORK_POINT },
  { p: ROADS.branch0.p[ROADS.branch0.p.length - 1]! },
  { p: ROADS.branch1.p[ROADS.branch1.p.length - 1]! },
];
/**
 * The points fitMap keeps whole in the room, as sets and a mix between neighbours (the stage fits both and
 * blends the two cameras), so a change of set is a move, never a pop.
 */
const FIT_SETS: readonly { pts: readonly FitPoint[]; until: readonly [number, number] }[] = [
  { pts: FIT_VALLEY, until: [1.72, 1.9] },
  { pts: FIT_JOIN, until: [2.74, 2.96] },
  { pts: FIT_STEP, until: [3.84, 4.04] },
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
/** Phone: how far the study's field moves up toward the copy (viewport heights). */
const PHONE_STUDY_RISE = 0.08;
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
  if (phone) z *= lerp(1, 1.4, settle) * lerp(1, PHONE_STUDY, smooth(MOMENTS.study.rise[0], MOMENTS.study.valleys[1], s));
  // Desktop windows narrower than 16:10 stand a little higher, so the whole team still fits beside the copy.
  if (!phone) z *= lerp(1, clamp(1.6 / aspect, 1, 1.45), smooth(TAKEOVER + 0.06, tiltEnd, s));

  const sx = phone ? 0 : DESK_SX * aside;
  // (On phone the shift moves the horizon, so it waits until the hero has gone: its horizon is the stage's.)
  // On phone the study's field rises into the room under the copy, so no empty band opens between them.
  const sy = phone
    ? PHONE_SY * smooth(Math.max(0.05, lead.s0), 0.5, s) + PHONE_STUDY_RISE * smooth(MOMENTS.study.rise[0], MOMENTS.study.valleys[1], s)
    : 0;
  return { x, y, z, pitch: clamp(pitch, -1.2, DOWN), fov, sx, sy };
}

/** 0..1 map visibility (camps, labels), from story time. */
export function landAt(s: number) {
  return smooth(FIT_IN[0], FIT_IN[1], s) * (1 - smooth(MOMENTS.study.darken[0], MOMENTS.study.darken[1], s));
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
  const ridge = 1 - smooth(lead.s0 - 0.16, lead.s0 - 0.01, s);
  return { dusk, lift, ridge };
}

/** 0..1 the ground canvas comes in: none while the stage slides in under the hero, all once the tilt is under way. */
export function groundInAt(s: number, lead: Lead) {
  // Never below story time 0: until the stage is pinned its canvas must stay clear (its top edge is a line).
  // It comes in only as the hero's ridges finish going, so the two sets of lines are never drawn across each other.
  return s <= 0 ? 0 : smooth(Math.max(0, lead.s0 - 0.03), lead.s0 + 0.16, s);
}
