/*
 * The contract between the stage and the beats. Each frame the stage builds a Frame, lets every
 * active layer `update` it (rover pose, camp warmth, ripple), sends the shader its uniforms, then
 * lets every active layer `draw` on the 2D overlay. Layers never touch the DOM or WebGL themselves.
 */
import type { Camera, Projected } from "./camera";
import type { BeatId } from "./story";
import type { CampId, Path } from "./world";

export type Viewport = {
  /** CSS pixels. */
  width: number;
  height: number;
  /** Narrow layout: copy on top, world below (width < 720). */
  phone: boolean;
  /** Where the copy column sits, in CSS px, so layers keep clear of it and the shader quiets the lines there. */
  quiet: { x: number; y: number; w: number; h: number };
};

export type RoverPose = {
  /** The road and the length along it, or a free ground point when `path` is null. */
  path: Path | null;
  l: number;
  x: number;
  y: number;
  /** Heading in ground space, radians. */
  ang: number;
  /** Raised above the ground (L2 lift), in ground units. */
  lift: number;
  /** 0 hidden .. 1 solid. 0.3 is the grey outline of "no auditor". */
  alpha: number;
  /** Headlights on: the run is live. Off while replaying (no model calls). */
  live: boolean;
  /** Driving backwards (rollback). */
  reverse: boolean;
};

export type Ripple = {
  /** Centre in ground units. */
  x: number;
  y: number;
  /** Radius of the travelling front, ground units. */
  radius: number;
  /** 0..1 brightness of the front; 0 turns it off. */
  strength: number;
};

export type Frame = {
  /** Story time (already snapped to the beat's rest under reduced motion). */
  s: number;
  /** Seconds of animation clock; frozen under reduced motion. */
  t: number;
  reduced: boolean;
  /** The beat whose span holds s. */
  beat: BeatId;
  viewport: Viewport;
  cam: Camera;
  /** Ground (x, y, z) to CSS px; null when behind the camera. `k` is px per ground unit at that depth. */
  project: (x: number, y: number, z?: number) => Projected | null;
  /** 0..1: how much of the map (labels, camps) is shown; 0 in the sky. */
  land: number;
  /** 0..1: the dusk glow on the horizon. */
  dusk: number;
  /** Rollback progress 0..1 (see FORK_PHASES), the eased mix of scroll and the reader's control. */
  fork: number;
  /** Rumour condition shown: 0 no auditor, 1 the auditor speaks through Alice. */
  rumour: 0 | 1;
  /** Written by layers in `update`; the stage draws the rover after all layers' `draw`. */
  rover: RoverPose;
  /** Written by layers in `update`: 0..1 per camp; tints the contour lines amber around the camp. */
  warmth: Record<CampId, number>;
  /** Written by layers in `update`: the rumour's travelling front through the terrain. */
  ripple: Ripple;
  /** Fill of each camp's centre: 0 open ring, 1 filled amber (reached). Written by layers. */
  reached: Record<CampId, number>;
};

export type Layer = {
  id: BeatId | "base";
  /** Story-time span in which update and draw run at all. */
  span: readonly [number, number];
  update?: (f: Frame) => void;
  draw?: (ctx: CanvasRenderingContext2D, f: Frame) => void;
};
