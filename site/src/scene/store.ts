/*
 * The reader's controls, shared between DOM components (buttons, the rover handles) and the stage
 * loop without React renders per frame. Plain mutable values plus a subscribe for components that must
 * re-render when a value changes (a button label).
 *
 * Rule: a DOM label reads only the shown values (conditionShown, forkShown, s), which the
 * stage writes every frame from what it drew, so a label can never be stale. Leaving a beat resets its
 * control to null (the stage does it).
 *
 * Contract (frozen after the foundation).
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export const controls = {
  /** example: the reader's "Without Rover / With Rover" choice, or null to follow scroll (with Rover). */
  condition: null as 0 | 1 | null,
  /** rewind: the reader's target for rollback progress f (button, drag, keys), or null to follow scroll. */
  forkTarget: null as number | null,

  /** Shown values: what the stage drew last frame. Read-only for components. */
  conditionShown: 1 as 0 | 1,
  forkShown: 0,
  /** Story time the stage drew last frame (raw scroll, or the still under reduced motion). */
  s: 0,
};

type ControlKey = "condition" | "forkTarget";

export function setControl<K extends ControlKey>(key: K, value: (typeof controls)[K]) {
  if (controls[key] === value) return;
  controls[key] = value;
  emit();
}

/** Called by the stage when a shown value a component may display has changed. */
export function emit() {
  listeners.forEach((l) => l());
}

export function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A layer animating on the clock (not on scroll), such as the example's toggle playing out, keeps the stage's
 * loop at full rate until `until` (performance.now() ms), so its motion never drops to the idle tick.
 */
export const awake = { until: 0 };
export function keepAwake(ms: number) {
  awake.until = Math.max(awake.until, performance.now() + ms);
}

/* Per-frame listeners (for DOM that follows the canvas, like the rover handles). */
export type FrameInfo = {
  s: number;
  /** Rover position in CSS px relative to the stage, or null when off-screen or hidden. */
  rover: {
    x: number;
    y: number;
    /** Unit vector of the rover's facing on screen (CSS px space, y down). */
    hx: number;
    hy: number;
    /** CSS px per ground unit at the rover, to turn a drag into road length. */
    k: number;
  } | null;
  /** The screen boxes layers published this frame (Frame.boxes), e.g. the fork figure for the cosmos frame. */
  boxes: Readonly<Record<string, { x: number; y: number; w: number; h: number }>>;
};
const frameListeners = new Set<(info: FrameInfo) => void>();
export function onFrame(cb: (info: FrameInfo) => void) {
  frameListeners.add(cb);
  return () => {
    frameListeners.delete(cb);
  };
}
export function emitFrame(info: FrameInfo) {
  frameListeners.forEach((cb) => cb(info));
}
