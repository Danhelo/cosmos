/*
 * The study's light on the ground: each valley's centre (ground units) and how lit it is, written by the study
 * layer in update and sent to the ground shader by worldShader.ts setExtraUniforms, so the land's own contours
 * come up in soft light round a valley as the car reaches it. Module state, shared by the two; nothing else
 * writes it. All zero outside the study.
 */
/** Thirteen valleys (world.ts VALLEYS): x, y, light. */
export const VALLEY_LIGHT_N = 13;
export const valleyLight = new Float32Array(VALLEY_LIGHT_N * 3);
/** Story time the light was last written for, so a frame outside the study reads it as dark. */
export const valleyLightAt = { s: -Infinity };
