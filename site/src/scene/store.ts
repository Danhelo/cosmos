/*
 * The reader's controls, shared between DOM components (buttons, the rover handle) and the stage
 * loop without React renders per frame. Plain mutable values plus a subscribe for components that
 * must re-render when a value changes (a button label, the ledger rows).
 */
import { FORK_PHASES } from "./story";

type Listener = () => void;
const listeners = new Set<Listener>();

export const controls = {
  /**
   * Rumour condition chosen by the reader with the phrase in the sentence, or null to follow scroll
   * (first half of the beat: no auditor; second half: the auditor speaks through Alice).
   * Scroll crossing the beat's midpoint, or leaving the beat, resets it to null.
   */
  rumour: null as 0 | 1 | null,
  /**
   * The reader's target for rollback progress f, or null to follow scroll. Set by the
   * "Roll back to revision 17" button, the rover handle (drag or keys). Leaving the fork and record
   * beats resets it to null.
   */
  forkTarget: null as number | null,
  /** The f the stage actually drew last frame (eased). Read-only for components. */
  forkShown: 0,
  /** The rumour condition the stage drew last frame. Read-only for components. */
  rumourShown: 0 as 0 | 1,
  /** Story time the stage drew last frame. Read-only for components. */
  s: 0,
};

export function setControl<K extends "rumour" | "forkTarget">(key: K, value: (typeof controls)[K]) {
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

/** The rollback phase a value of f is in. */
export function forkPhase(f: number): "branch-0" | "replay" | "branch-1" {
  if (f < FORK_PHASES.branch0End) return "branch-0";
  if (f < FORK_PHASES.replayEnd) return "replay";
  return "branch-1";
}

/* Per-frame listeners (for DOM that follows the canvas, like the rover handle). */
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
