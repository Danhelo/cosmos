/*
 * The contract between the stage and the beats. Each frame the stage builds a Frame with every value at
 * its reset (nothing carries over from the last frame), lets every active layer `update` it in order
 * (base first: it sets the defaults; later layers override), sends the ground shader its uniforms and
 * the sky its state, then lets every active layer `draw` on the 2D overlay. The base layer draws the
 * roads, camps and lights from this state only; layers never touch the DOM or WebGL themselves.
 *
 * Contract (foundation; owned by unit A, additive changes only).
 */
import type { Camera, Projected } from "./camera";
import type { BeatId, WayStop } from "./story";
import type { CampId, Path } from "./world";

export type Viewport = {
  /** CSS pixels. */
  width: number;
  height: number;
  /** Narrow layout: copy on top, world below (width < 720). */
  phone: boolean;
  /** Where the copy column sits, in CSS px, so layers keep clear of it and the shaders quiet the lines there. */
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
  /** Raised above the ground, in ground units. */
  lift: number;
  /** 0 hidden .. 1 solid. */
  alpha: number;
  /** Headlights on: the run is live. Off while replaying (no model calls). */
  live: boolean;
  /** Driving backwards (rollback, or leaving the valley "without Rover"). */
  reverse: boolean;
  /** 0..1 headlight brightness (the beams; also lights the contour lines ahead in the ground shader). */
  beam: number;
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

/** A lantern's colour. Amber only ever means the claim; grey means the record says nothing. */
export type Tone = "white" | "amber" | "grey";

export type CampState = {
  /** 0..1 the camp is lit at all (tent, name). */
  shown: number;
  /** 0..1 lantern brightness. */
  lantern: number;
  /** The lantern's colour, and how far it has eased to it from white (0 white .. 1 tone). */
  tone: Tone;
  toneMix: number;
  /** 0..1 a thin violet rim: Rover wrote as this agent (violet only ever means Rover's authorship). */
  rim: number;
  /** 0..1 the lantern flickers (Dave believing 2 of 6). */
  flicker: number;
  /** 0..1 the test-bench lamp overhead (worry). */
  spot: number;
  /** The padlock with two shackles (the second lock on every login); `open` 0..1 swings one shackle. */
  lock: { shown: number; open: number; /** 0..1 drawn larger (the wait beat, where the lock is the subject). */ big?: number };
  /** The ring of stones, one per try (1 in the rewind: one run). Each condition shows only its own stones. */
  stones: { shown: number; total: 0 | 1 | 3 | 6; filled: number; hollow: boolean };
  /** 0..1 the tent's outline redrawn as the car's wireframe (ways: take a seat). */
  asRover: number;
};

/**
 * Who wrote a light, which fixes its colour (draw.ts `lightColour`, never chosen per beat):
 * team white, claim amber, claimByRover amber with a violet core, byRover solid violet, ghost dotted amber.
 */
export type LightKind = "team" | "claim" | "claimByRover" | "byRover" | "ghost";

/** A small light (a message) `l` ground units along `path`. */
export type Light = { path: Path; l: number; kind: LightKind; alpha: number };

/** A screen box a layer publishes for DOM that follows the canvas (CSS px, relative to the stage). */
export type Box = { x: number; y: number; w: number; h: number };

export type Frame = {
  /** Story time (already snapped to the beat's rest, or the way stop's rest, under reduced motion). */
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
  /** 0..1: how much of the map (labels, camps) is shown; 0 at the horizon. */
  land: number;
  /** Rumour condition shown (eased choice of scroll and the reader's toggle): 0 without Rover, 1 with. */
  condition: 0 | 1;
  /** The way stop shown inside `ways` (scroll or the reader's row). */
  wayStop: WayStop;
  /** Rollback progress 0..1 (see FORK_PHASES), the eased mix of scroll and the reader's control. */
  fork: number;
  /** Written by layers in `update`; the stage draws the rover after all layers' `draw`. */
  rover: RoverPose;
  /** Per camp state; the base layer sets the defaults, beats override. */
  camps: Record<CampId, CampState>;
  /** Messages in flight, pushed by layers in `update`; the base layer draws them. Empty at frame start. */
  lights: Light[];
  /** 0..1 how strongly each road shows (its ink): the upper road, the lower road, and the bridge's plank. */
  roads: { town: number; pod: number; bridge: number };
  /** 0..1 how much of each road has been drawn on, from its start (the imagine beat lays them); 1 by default. */
  roadsDrawn: { town: number; pod: number; bridge: number };
  /** 0..1 the ground canvas comes in (0 while the stage slides in under the hero: only the sky shows). */
  groundIn: number;
  /** 0..1 the ending: the ground goes to alpha 0 and the sky to the page colour (skyState.fade). */
  fade: number;
  /** Written by layers in `update`: 0..1 per camp; tints the contour lines amber around the camp (the claim). */
  warmth: Record<CampId, number>;
  /** Written by layers in `update`: a travelling front through the terrain. */
  ripple: Ripple;
  /** Screen boxes layers publish in `draw` for the DOM (emitted with each frame; see store.FrameInfo). */
  boxes: Record<string, Box>;
};

export type Layer = {
  id: Exclude<BeatId, "rover"> | "base" | "arrive";
  /** Story-time span in which update and draw run at all. */
  span: readonly [number, number];
  update?: (f: Frame) => void;
  draw?: (ctx: CanvasRenderingContext2D, f: Frame) => void;
};

/** A camp with nothing on it: hidden, white, no lock, no stones. */
export function emptyCamp(): CampState {
  return {
    shown: 0,
    lantern: 0,
    tone: "white",
    toneMix: 0,
    rim: 0,
    flicker: 0,
    spot: 0,
    lock: { shown: 0, open: 0 },
    stones: { shown: 0, total: 0, filled: 0, hollow: false },
    asRover: 0,
  };
}
