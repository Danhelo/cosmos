/*
 * The valley's camera poses and fit sets for the first three pictures (problem, join, stepIn). camera.ts
 * imports these and keys them over story time; unit A tunes the values here without touching camera.ts.
 */
import { WAIT_POINT } from "./beats/join";
import { RECORD_GATE } from "./beats/tracks";
import {
  APPROACH_BEND,
  BRIDGE_SPAN,
  CAMP_ORDER,
  CAMPS,
  FORK_POINT,
  JUNCTION,
  PARK_ALICE,
  ROADS,
  STAND,
  TOOLS,
  type Vec2,
} from "./world";

/** A camera pose: a point, its height and its pitch below the horizon (PI/2 straight down). */
export type CamPose = { x: number; y: number; z: number; pitch: number };

/** Straight down. */
export const DOWN = Math.PI / 2;

/** A pose `z` high, pitched `pitch` below the horizon, whose centre ray lands on the ground at (tx, ty). */
export function look(tx: number, ty: number, z: number, pitch: number): CamPose {
  return { x: tx, y: ty - z / Math.tan(pitch), z, pitch };
}

/** The valley seen from above: centred on the camps. */
export const VALLEY: CamPose = { x: 0, y: 7.2, z: 24, pitch: DOWN };
/**
 * Joins the run: lower over the valley and tilted a touch, so the car in the seat camp reads as a car. Only a
 * touch: the valley is wider than it is deep, and a stronger tilt flattens it into a band across a phone,
 * leaving an empty band under the copy (the car keeps its height on screen anyway: draw.ts OBLIQUE).
 */
export const SEAT: CamPose = look(-0.6, 8.4, 18, 1.36);
/** Steps in: the whole team in view round the car and its beams (tilted a touch, as SEAT). */
export const STEP: CamPose = look(-0.4, 7.9, 17, 1.34);

/** A point fitMap keeps in the room; a camp brings its own marks (camp: true) as padding. */
export type FitPoint = { p: Vec2; camp?: (typeof CAMP_ORDER)[number] };

/** The problem: the four camps. */
export const FIT_VALLEY: readonly FitPoint[] = CAMP_ORDER.map((id) => ({ p: [CAMPS[id].x, CAMPS[id].y] as const, camp: id }));
/**
 * The one agent under the test-bench lamp: the camera starts close on its camp (with room above it for the lamp),
 * and draws back to the whole valley as the team comes in.
 */
export const FIT_SINGLE: readonly FitPoint[] = [
  { p: [CAMPS.carol.x, CAMPS.carol.y], camp: "carol" },
  { p: [CAMPS.carol.x - 1.6, CAMPS.carol.y + 1.9] },
  { p: [CAMPS.carol.x + 1.6, CAMPS.carol.y - 1.0] },
];
/** The join: the camps and the approach's last bend, so the car's way down is in frame with the whole team. */
export const FIT_JOIN: readonly FitPoint[] = [
  ...FIT_VALLEY,
  { p: APPROACH_BEND },
  // The car in the seat camp stands wider than the tent: room for it left of the camp, so it is never cut by the frame.
  { p: [CAMPS.alice.x - 1.1, CAMPS.alice.y] },
];
/**
 * The seat, close: while the tent's lines redraw as the car and the car rolls into them, the camera comes in on
 * the seat camp alone, so the change is seen at the size of a picture, not a mark.
 */
export const FIT_SEAT: readonly FitPoint[] = [
  { p: [CAMPS.alice.x - 1.5, CAMPS.alice.y + 0.9] },
  { p: [CAMPS.alice.x + 1.3, CAMPS.alice.y - 0.9] },
  { p: WAIT_POINT },
];
/**
 * The join's still: the car in the seat with the two teammates who hear it and the junction its violet lights
 * cross, and the road on toward the bridge, where the far camp's white light comes up. Closer than the whole valley,
 * so the car taking its turn reads at size; the far camp is off to the side, its light seen coming in.
 */
export const FIT_JOIN_REST: readonly FitPoint[] = [
  { p: [CAMPS.alice.x, CAMPS.alice.y], camp: "alice" },
  { p: [CAMPS.alice.x - 1.1, CAMPS.alice.y] },
  { p: [CAMPS.bob.x, CAMPS.bob.y], camp: "bob" },
  { p: [CAMPS.carol.x, CAMPS.carol.y], camp: "carol" },
  { p: JUNCTION },
  { p: BRIDGE_SPAN[0] },
  // Room above the seat for the car's mast and its violet lantern's glow.
  { p: [CAMPS.alice.x, CAMPS.alice.y + 1.4] },
];
/**
 * Phone: the join's still on the seat and the two teammates who hear it, so the car taking its turn stands at the
 * size of a picture in the tall room; the road runs on out of the frame toward the bridge.
 */
export const FIT_JOIN_REST_PHONE: readonly FitPoint[] = FIT_JOIN_REST.filter((pt) => pt.p !== BRIDGE_SPAN[0]);
/**
 * Step in, close: while Rover changes a tool's answer and then writes that camp's next words, the camera is in on
 * the camp, its tool and the car beside the road, so both changes are seen at size; it draws back for the message.
 */
export const FIT_STEP_CLOSE: readonly FitPoint[] = [
  { p: [CAMPS.bob.x, CAMPS.bob.y], camp: "bob" },
  { p: TOOLS.bob },
  { p: [STAND.x, STAND.y + 0.5] },
];
/** Step in: the whole team (all of it sees what Rover changes), the car where it stands and bob's tool. */
export const FIT_STEP: readonly FitPoint[] = [
  ...FIT_VALLEY,
  { p: JUNCTION },
  { p: [STAND.x, STAND.y + 0.5] },
  { p: TOOLS.bob },
];
/**
 * The rewind and the record: the camps, the fork, both branches' ends (each with room for its end stroke and the
 * rover's handle), where the car parks at the record's end and the record's closed gate.
 */
export const FIT_REWIND: readonly FitPoint[] = [
  ...FIT_VALLEY,
  { p: FORK_POINT },
  { p: ROADS.branch0.p[ROADS.branch0.p.length - 1]! },
  { p: ROADS.branch1.p[ROADS.branch1.p.length - 1]! },
  { p: PARK_ALICE },
  { p: RECORD_GATE },
];
