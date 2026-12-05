/*
 * The contract between the stage and the beats. Each frame the stage builds a Frame with every value at
 * its reset (nothing carries over from the last frame), lets every active layer `update` it in order
 * (base first: it sets the defaults; later layers override), sends the ground shader its uniforms and
 * the sky its state, then lets every active layer `draw` on the 2D overlay. The base layer draws the
 * roads, camps and lights from this state only; layers never touch the DOM or WebGL themselves.
 *
 * Contract (frozen after the foundation).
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
  /** Share of its usual least size on screen (draw.ts ROVER_PX), 1 when unset: seen from high it shrinks with the world. */
  px?: number;
  /** 0..1 how much of the car is drawn, 1 when unset: unlike `alpha` it never turns it into the grey outline. */
  fade?: number;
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

/**
 * A lantern's colour. Amber means the team took up what Rover put in; grey means the record says nothing; violet
 * means Rover's words reached it (or were written for it).
 */
export type Tone = "white" | "amber" | "grey" | "violet";

export type CampState = {
  /** 0..1 the camp is lit at all (tent, name). */
  shown: number;
  /** 0..1 lantern brightness. */
  lantern: number;
  /** The lantern's colour, and how far it has eased to it from white (0 white .. 1 tone). */
  tone: Tone;
  toneMix: number;
  /** 0..1 a thin violet rim on the lantern: Rover writes as this agent (violet only ever means Rover's authorship). */
  rim: number;
  /** 0..1 the lantern flickers (taken up some of the time). */
  flicker: number;
  /** 0..1 the test-bench lamp overhead (worry). */
  spot: number;
  /** 0..1 the tent's outline redraws as the car's wireframe: Rover has taken this seat (join). */
  asRover: number;
};

/**
 * Who wrote a light, which fixes its colour (draw.ts `lightColour`, never chosen per beat), one meaning per
 * colour: team white; asAgent violet core with a white rim (Rover writing as an agent, `auditor-as:<id>`);
 * byRover solid violet (Rover as itself, `auditor`); takenUp amber (the team took up what Rover put in);
 * replay outline only (a recorded output fed back, no model call); refused grey and hollow; ghost dotted.
 */
export type LightKind = "team" | "asAgent" | "byRover" | "takenUp" | "replay" | "refused" | "ghost";

/** A small light (a message) `l` ground units along `path`. */
export type Light = { path: Path; l: number; kind: LightKind; alpha: number };

/** A screen box a layer publishes for DOM that follows the canvas (CSS px, relative to the stage). */
export type Box = { x: number; y: number; w: number; h: number };

export type Frame = {
  /** Story time (already snapped to the still under reduced motion; see story.stillTime). */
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
  /** Rumour condition shown in the example (scroll or the reader's toggle): 0 without Rover, 1 with. */
  condition: 0 | 1;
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
  /** 0..1 how much of each road has been drawn on, from its start (the problem beat lays them); 1 by default. */
  roadsDrawn: { town: number; pod: number; bridge: number };
  /** 0..1 the ground canvas comes in (0 while the stage slides in under the hero: only the sky shows). */
  groundIn: number;
  /** 0..1 the ending: the ground goes to alpha 0 and the sky to the page colour (skyState.fade). */
  fade: number;
  /** 0..1 the ground quiets to a dark plain so the overlay's valleys read (the study writes it, the shader reads it). */
  plain: number;
  /** Written by layers in `update`: 0..1 per camp; tints the contour lines amber around the camp (taken up). */
  warmth: Record<CampId, number>;
  /** Written by layers in `update`: a travelling front through the terrain. */
  ripple: Ripple;
  /** Screen boxes layers publish in `draw` for the DOM (emitted with each frame; see store.FrameInfo). */
  boxes: Record<string, Box>;
};

export type Layer = {
  id:
    | "base"
    | "imagine"
    | "worry"
    | "walker"
    | "arrive"
    | "join"
    | "stepIn"
    | "rewind"
    | "tracks"
    | "study"
    | "example"
    | "night";
  /** Story-time span in which update and draw run at all. */
  span: readonly [number, number];
  update?: (f: Frame) => void;
  draw?: (ctx: CanvasRenderingContext2D, f: Frame) => void;
};

/** A camp with nothing on it: hidden, white, a tent. */
export function emptyCamp(): CampState {
  return {
    shown: 0,
    lantern: 0,
    tone: "white",
    toneMix: 0,
    rim: 0,
    flicker: 0,
    spot: 0,
    asRover: 0,
  };
}
