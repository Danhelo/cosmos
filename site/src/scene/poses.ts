/*
 * The valley's camera poses and fit sets for the first three pictures (problem, join, stepIn). camera.ts
 * imports these and keys them over story time; unit A tunes the values here without touching camera.ts.
 */
import { APPROACH_BEND, CAMP_ORDER, CAMPS, GATE_UPPER, JUNCTION, TOOLS, type Vec2 } from "./world";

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
/** Steps in: lower over the upper road, the seat camp and the junction both in view (tilted a touch, as SEAT). */
export const STEP: CamPose = look(GATE_UPPER.x + 0.9, GATE_UPPER.y - 0.9, 11, 1.32);

/** A point fitMap keeps in the room; a camp brings its own marks (camp: true) as padding. */
export type FitPoint = { p: Vec2; camp?: (typeof CAMP_ORDER)[number] };

/** The problem: the four camps. */
export const FIT_VALLEY: readonly FitPoint[] = CAMP_ORDER.map((id) => ({ p: [CAMPS[id].x, CAMPS[id].y] as const, camp: id }));
/** The join: the camps and the approach's last bend, so the car's way down is in frame with the whole team. */
export const FIT_JOIN: readonly FitPoint[] = [
  ...FIT_VALLEY,
  { p: APPROACH_BEND },
  // The car in the seat camp stands wider than the tent: room for it left of the camp, so it is never cut by the frame.
  { p: [CAMPS.alice.x - 1.1, CAMPS.alice.y] },
];
/** Step in: the upper road, the junction, the car's place, bob and bob's tool. */
export const FIT_STEP: readonly FitPoint[] = [
  { p: [CAMPS.alice.x, CAMPS.alice.y], camp: "alice" },
  { p: [CAMPS.bob.x, CAMPS.bob.y], camp: "bob" },
  { p: [CAMPS.carol.x, CAMPS.carol.y], camp: "carol" },
  { p: JUNCTION },
  { p: [GATE_UPPER.x, GATE_UPPER.y] },
  { p: TOOLS.bob },
];
