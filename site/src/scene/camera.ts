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
import {
  DOWN,
  FIT_JOIN,
  FIT_JOIN_REST_PHONE,
  FIT_REWIND,
  FIT_SEAT,
  FIT_SINGLE,
  FIT_STEP,
  FIT_STEP_CLOSE,
  FIT_VALLEY,
  type FitPoint,
  SEAT,
  STEP,
  VALLEY,
} from "./poses";
import { beatById, MOMENTS, PROBLEM_IN, TAKEOVER } from "./story";

export type { FitPoint } from "./poses";

/* Each beat's rest; the study holds its field from the rise's end until the land falls away (MOMENTS.study.pitch[0]). */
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
  /**
   * Heading, radians, turning the view about the vertical (0 looks along +y, the desktop's view). On a level
   * view it turns the land; looking straight down it turns the map on the screen. Only the phone uses it.
   */
  yaw?: number;
};

export type Projected = { x: number; y: number; /** CSS px per ground unit at this depth. */ k: number };

/** Ground point to CSS pixels for a W x H viewport. Same convention as the shader's ray setup. */
export function project(cam: Camera, w: number, h: number, x: number, y: number, z = 0): Projected | null {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const yaw = cam.yaw ?? 0;
  const ox = x - cam.x;
  const oy = y - cam.y;
  // Into the camera's heading (the shader turns its rays back by the same angle).
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const rx = ox * cy + oy * sy;
  const ry = -ox * sy + oy * cy;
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
/** A pose `z` high at `pitch`, its centre ray on (tx, ty) (poses.ts look, as a key). */
const lookAt = (tx: number, ty: number, z: number, pitch: number): Pose => ({ x: tx, y: ty - z / Math.tan(pitch), z, pitch });

/**
 * The study's view of its field (world.ts VALLEYS, laid out for exactly this camera): 60 high, about 34 degrees
 * below the horizon, its centre ray on the middle band, so the thirteen valleys fill the frame in perspective
 * with the horizon just above its top. Desktop draws it with the optical centre at STUDY_SX (the copy sits over
 * the dark left side of the field); phone with its own height and shift (PHONE_STUDY, PHONE_STUDY_RISE).
 */
const STUDY_LOOK = { x: -15, y: 29.4, z: 60, pitch: 0.6 } as const;
const STUDY: Pose = lookAt(STUDY_LOOK.x, STUDY_LOOK.y, STUDY_LOOK.z, STUDY_LOOK.pitch);
/** Where REWIND's centre ray lands (it looks straight down). */
const REWIND_LOOK = { x: REWIND.x, y: REWIND.y, z: REWIND.z, pitch: REWIND.pitch } as const;

/**
 * The rise, as poses between REWIND and STUDY at fractions of its span. Each component has its own progress:
 * the height climbs first and on a log scale (a steady lift, not a zoom that rushes at the end); the tilt lags
 * a little behind the climb, so the plain gains its depth as the camera clears the valley; the centre ray
 * drifts over to the field last. Through these the monotone cubic gives a slow start and a long settle.
 */
const RISE_STEPS: readonly { u: number; look: number; z: number; tilt: number }[] = [
  { u: 0.18, look: 0.06, z: 0.24, tilt: 0.1 },
  { u: 0.42, look: 0.38, z: 0.72, tilt: 0.46 },
  { u: 0.7, look: 0.74, z: 0.86, tilt: 0.78 },
];
function risePose(look: number, zu: number, tilt: number): Pose {
  const z = REWIND_LOOK.z * Math.pow(STUDY_LOOK.z / REWIND_LOOK.z, zu);
  return lookAt(
    lerp(REWIND_LOOK.x, STUDY_LOOK.x, look),
    lerp(REWIND_LOOK.y, STUDY_LOOK.y, look),
    z,
    lerp(REWIND_LOOK.pitch, STUDY_LOOK.pitch, tilt),
  );
}
/** Phone: the study's height against the valley's (with the phone's own 1.4): 60 high, as on desktop. */
const PHONE_STUDY = 1 / 1.4;
/**
 * (e) The land falls away: where it stands, the camera pitches up toward the horizon and climbs a little, so the
 * plain tilts away and drops out of the foot of the frame while the horizon comes down to just above its top, so
 * no second band of sky shows over the night. (The valleys' points do not fall with it: study.ts lifts them.)
 */
const FALLEN: Pose = { x: STUDY.x, y: STUDY.y, z: STUDY.z * 1.25, pitch: 0.44 };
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
  // study (a): the lift, with weight; (b, c) held over the field for the route and the drive.
  ...RISE_STEPS.map((k) => ({
    s: lerp(MOMENTS.study.rise[0], MOMENTS.study.rise[1], k.u),
    ...risePose(k.look, k.z, k.tilt),
  })),
  { s: MOMENTS.study.rise[1], ...STUDY },
  ...rest(BEAT_REST.study, STUDY),
  { s: MOMENTS.study.pitch[0], ...STUDY },
  // (e) the land falls away: the camera pitches up where it stands, so the plain tilts away and drops out of the
  // frame under a horizon coming down from the top, while the points are carried up. Held through the example.
  { s: MOMENTS.study.pitch[1], ...FALLEN },
  { s: MOMENTS.night.rest, ...FALLEN },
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

/**
 * The points fitMap keeps whole in the room, as sets and a mix between neighbours (the stage fits both and
 * blends the two cameras), so a change of set is a move, never a pop.
 */
export type FitSet = {
  pts: readonly FitPoint[];
  /** Story time it hands over to the next set over. */
  until: readonly [number, number];
  /** The set's still (the pose desktop grows the picture at: Stage.tsx growDesktop). */
  rest: number;
  /** Phone: its own points, where the tall room wants a different picture. */
  phonePts?: readonly FitPoint[];
  /** How close it may come, as a share of the pose's height (default Stage.tsx MAX_ZOOM_IN). */
  close?: number;
  /** Desktop: whether the picture may grow past the room beside the copy into the free corners (Stage.tsx). */
  grow?: boolean;
};
const FIT_SETS: readonly FitSet[] = [
  // The one agent, close; the camera draws back to the whole valley as the lamp lifts and the team comes in.
  { pts: FIT_SINGLE, until: [0.66, 0.96], rest: 0.5, close: 0.32 },
  { pts: FIT_VALLEY, until: [1.72, 1.9], rest: 1.5, grow: true },
  // The car comes down the switchbacks with the whole team in view, then the camera comes in on the seat while
  // the tent becomes the car, and eases back out to the still: the car in the seat, taking its turn.
  { pts: FIT_JOIN, until: [2.02, 2.13], rest: 2.0, grow: true },
  { pts: FIT_SEAT, until: [2.25, 2.36], rest: 2.2, close: 0.34 },
  { pts: FIT_JOIN_REST_PHONE, until: [2.7, 2.94], rest: BEAT_REST.join, grow: true },
  { pts: FIT_STEP_CLOSE, until: [3.32, 3.46], rest: 3.1, grow: true },
  { pts: FIT_STEP, until: [3.84, 4.04], rest: BEAT_REST.stepIn, grow: true },
  { pts: FIT_REWIND, until: [Infinity, Infinity], rest: BEAT_REST.rewind, grow: true },
];
export function fitPlan(s: number): { a: FitSet; b: FitSet; mix: number } {
  for (let i = 0; i < FIT_SETS.length - 1; i++) {
    const set = FIT_SETS[i]!;
    if (s < set.until[1]) return { a: set, b: FIT_SETS[i + 1]!, mix: smooth(set.until[0], set.until[1], s) };
  }
  const last = FIT_SETS[FIT_SETS.length - 1]!;
  return { a: last, b: last, mix: 0 };
}

/** Phone: how far the valley's view turns (radians), and when it turns in (as the tilt settles) and back out. */
const PHONE_YAW = 0.35;
const PHONE_YAW_IN = [0.36, 0.8] as const;
const PHONE_YAW_OUT = [6.3, 6.62] as const;
/** Phone: the rewind and the record turn further, so the fork, both roads and the team stand up the tall room. */
const PHONE_YAW_FORK = 0.75;
const PHONE_YAW_FORK_IN = [3.86, 4.06] as const;

/** Phone: where the optical centre sits when nothing is being fitted, so a close view lands under the copy. */
const PHONE_SY = -0.17;
/** Phone: how far the study's field moves up toward the copy (viewport heights). */
const PHONE_STUDY_RISE = 0.08;
/** Desktop: the optical centre right of the copy column. */
const DESK_SX = 0.36;
/** Desktop, the study: the optical centre nearer the middle, so the field spans the whole width (world.ts VALLEYS). */
const STUDY_SX = 0.12;

/** The home valley's middle (study.ts MID): the point the rise keeps on a steady path across the screen. */
const HOME_MID = [0.3, 7.1] as const;

/** The ground point (gx, gy) at screen offset (u, v) (viewport heights, as project's) seen from `c`: c's x and y. */
function placeOver(c: Camera, gx: number, gy: number, u: number, v: number): Camera {
  const cp = Math.cos(c.pitch);
  const sp = Math.sin(c.pitch);
  const vv = (v - c.sy) * c.fov;
  const ry = (c.z * (cp + vv * sp)) / Math.max(1e-3, sp - vv * cp);
  const zc = ry * cp + c.z * sp;
  const rx = (u - c.sx) * c.fov * zc;
  return { ...c, x: gx - rx, y: gy - ry };
}

/** Screen offset (viewport heights from the centre, up positive) of the home valley's middle under `c`. */
function homeOffset(c: Camera) {
  const cp = Math.cos(c.pitch);
  const sp = Math.sin(c.pitch);
  const ry = HOME_MID[1] - c.y;
  const zc = ry * cp + c.z * sp;
  const yc = ry * sp - c.z * cp;
  return { u: (HOME_MID[0] - c.x) / zc / c.fov + c.sx, v: yc / zc / c.fov + c.sy };
}

/**
 * The camera at story time s. Through the study's rise the height, the tilt and the shift follow the keys, but
 * where the home valley sits on screen is eased on its own, from where the fork's view has it to where the
 * field's view has it, so it drifts once across the frame and never dips out of it and back (each device's
 * shift and height differ, so this is solved here, per device, rather than in the keys).
 */
export function cameraAt(s: number, phone: boolean, aspect = 1.6, lead: Lead = NO_LEAD): Camera {
  const [r0, r1] = MOMENTS.study.rise;
  const c = rawCamera(s, phone, aspect, lead);
  if (s <= r0 || s >= r1) return c;
  const a = homeOffset(rawCamera(r0, phone, aspect, lead));
  const b = homeOffset(rawCamera(r1, phone, aspect, lead));
  const e = smooth(r0, r1, s);
  return placeOver(c, HOME_MID[0], HOME_MID[1], lerp(a.u, b.u, e), lerp(a.v, b.v, e));
}

function rawCamera(s: number, phone: boolean, aspect: number, lead: Lead): Camera {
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
  if (phone) z *= lerp(1, 1.4, settle) * lerp(1, PHONE_STUDY, smooth(MOMENTS.study.rise[0], MOMENTS.study.rise[1], s));
  // Desktop windows narrower than 16:10 stand a little higher, so the whole team still fits beside the copy.
  if (!phone) z *= lerp(1, clamp(1.6 / aspect, 1, 1.45), smooth(TAKEOVER + 0.06, tiltEnd, s));

  const field = smooth(MOMENTS.study.rise[0], MOMENTS.study.rise[1], s);
  const sx = phone ? 0 : DESK_SX * aside + (STUDY_SX - DESK_SX) * field;
  // (On phone the shift moves the horizon, so it waits until the hero has gone: its horizon is the stage's.)
  // On phone the study's field rises into the room under the copy, so no empty band opens between them.
  const sy = phone
    ? PHONE_SY * smooth(Math.max(0.05, lead.s0), 0.5, s) + PHONE_STUDY_RISE * smooth(MOMENTS.study.rise[0], MOMENTS.study.rise[1], s)
    : 0;
  // Phone: the valley lies corner to corner (the seat camp up at the left, the far camp down at the right), and
  // the room under the copy is tall, so the view turns a little as the camera settles over it and the team stands
  // up the screen, filling the room instead of a band across it. Over the fork it turns further (the rewind and
  // the record lie wider still), and back as the study rises, so the study is seen as on desktop.
  const yaw = phone
    ? lerp(PHONE_YAW, PHONE_YAW_FORK, smooth(PHONE_YAW_FORK_IN[0], PHONE_YAW_FORK_IN[1], s)) *
      smooth(PHONE_YAW_IN[0], PHONE_YAW_IN[1], s) *
      (1 - smooth(PHONE_YAW_OUT[0], PHONE_YAW_OUT[1], s))
    : 0;
  return { x, y, z, pitch: clamp(pitch, -1.2, DOWN), fov, sx, sy, yaw };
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
