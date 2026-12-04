/* Small pure helpers shared by every part of the world. */

export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** 0 before `a`, 1 after `b`, smooth between. */
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Linear 0..1 between `a` and `b`. */
export const ramp = (a: number, b: number, x: number) => clamp((x - a) / (b - a));
/** 1 inside [a, b]: eases in over `fade` before `a` and out over the last `fade` before `b`. */
export const window01 = (a: number, b: number, x: number, fade = 0.3) =>
  smooth(a - fade, a, x) * (1 - smooth(b - fade, b, x));
