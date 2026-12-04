/*
 * One camera for the whole world. The shader ray-casts with it and the overlay projects with the
 * same maths, so lines drawn in 2D sit exactly on the shaded ground.
 *
 * pitch: the angle below the horizon the camera looks at. -0.3 looks a little up into the sky,
 * 0 at the horizon, PI/2 straight down onto the map.
 */
import { clamp, lerp, smooth } from "./math";
import { MOMENTS } from "./story";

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
 * How the stage takes over from the hero. Story time runs below 0 while the stage slides in under the
 * hero (s = -1 when its top reaches the viewport's foot); s0 is where the hero has fully gone.
 * - pitch: while s < s0, the pitch that puts this camera's horizon exactly where the hero's horizon is
 *   on screen (Stage measures it every frame), or null to use p0.
 * - p0: that pitch at s0, where the tilt down onto the valley starts.
 * - prog: the hero's camera lift (its u_progress), eased the way the hero eases it, carried on past
 *   the hero toward 1 as this camera climbs.
 */
export type Lead = { s0: number; p0: number; pitch: number | null; prog: number };

export const NO_LEAD: Lead = { s0: 0, p0: 0.05, pitch: null, prog: 1 };

/** The hero's own smoothstep on its progress (HorizonShader.tsx: lift). */
export function heroLift(prog: number) {
  const p = clamp(prog);
  return p * p * (3 - 2 * p);
}

/** The pitch that puts the horizon at `yh` viewport heights from the top (no vertical shift). */
export function pitchForHorizon(yh: number, fov: number) {
  return Math.atan(fov * (0.5 - yh));
}

export function fovFor(phone: boolean) {
  return phone ? 1.05 : 0.86;
}

/**
 * The camera at story time s. Keyframes, in order:
 * - s < s0: low on the approach road, level with the hero's horizon and locked to it.
 * - s0..0.85: one tilt down onto the valley, climbing as it goes.
 * - team, rumour: hold over the valley.
 * - levels L2: climb to about 2.4x the height (above the runs), then come back for the record.
 * - record, fork: follow the rover a little up the valley.
 * - l2: tilt back up past the horizon into the sky, the land the hero's ridges along the bottom 18%.
 */
export function cameraAt(s: number, phone: boolean, aspect = 1.6, lead: Lead = NO_LEAD): Camera {
  const down = smooth(lead.s0, 0.85, s);
  const climb = smooth(MOMENTS.levelL2[0], MOMENTS.levelL2[1], s) * (1 - smooth(4.6, 5.0, s));
  const follow = smooth(4.7, 5.4, s) * (1 - smooth(7.2, 7.8, s));
  const up = smooth(7.25, 8.2, s);
  const fov = fovFor(phone);

  let y = lerp(-15, 7.6, down);
  let z = lerp(1.6, 24, down);
  let pitch = s < lead.s0 && lead.pitch !== null ? lead.pitch : lerp(lead.p0, Math.PI / 2, down);
  if (phone) z *= lerp(1, 1.5, down);

  z = lerp(z, z * 2.4, climb);
  y = lerp(y, 9.5, follow);
  z = lerp(z, phone ? 26 : 19, follow);

  // The l2 tilt ends with the horizon 18% above the bottom edge: the land a band of ridges, the rest sky.
  pitch = lerp(pitch, -Math.atan(fov * 0.32), up);
  z = lerp(z, 9, up);
  y = lerp(y, 2, up);

  // Desktop windows narrower than 16:10 (a 1024 x 768 laptop, a tablet held sideways) stand a little
  // higher over the map, so the whole team still fits beside the copy column.
  if (!phone) z *= lerp(1, clamp(1.6 / aspect, 1, 1.45), smooth(0.3, MOMENTS.mapDown, s) * (1 - up));

  const side = phone ? 0 : 0.36 * smooth(0.3, MOMENTS.mapDown, s);
  const drop = phone ? -0.17 * smooth(0.3, MOMENTS.mapDown, s) * (1 - up) : 0;
  return { x: 0, y, z, pitch: clamp(pitch, -1.2, Math.PI / 2), fov, sx: side * (1 - up * 0.4), sy: drop };
}

/** 0..1 map visibility (camps, labels), from story time. */
export function landAt(s: number) {
  return smooth(0.35, MOMENTS.mapDown, s) * (1 - smooth(7.4, 8.0, s));
}

/**
 * The hero's landscape carried on: its dusk (the hero's own falloff with its lift, back at a little
 * under half strength for the last horizon), how far the near ridges have sunk, and how much of the
 * ridges shows (all of them at the handoff and the last horizon, none over the map).
 */
export function horizonAt(s: number, lead: Lead) {
  const end = smooth(7.6, 8.4, s);
  const dusk = 1 - smooth(0, 0.7, lead.prog) + 0.42 * end;
  const lift = lerp(heroLift(lead.prog), 0.3, smooth(7.25, 8.2, s));
  // The ridges hand over to the contour map across most of the tilt, so the two line systems overlap.
  const ridge = 1 - smooth(lead.s0 + 0.1, lead.s0 + 0.75, s) * (1 - smooth(7.45, 8.2, s));
  return { dusk, lift, ridge };
}
