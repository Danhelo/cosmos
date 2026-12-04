/*
 * Story time. The world is one pinned stage; scrolling through its track moves story time `s`,
 * where 1 unit is one viewport of scroll. Every beat owns a span of story time. The camera, the
 * overlay layers, the sky and the copy all read the same `s`, so they can never drift apart.
 *
 * Contract (foundation; owned by unit A, additive changes only): BEATS, WAY_STOPS, MOMENTS, the copy
 * windows, stillTime, conditionFromScroll, forkFromScroll, turnAt and tracksL.
 */
import { schedule } from "@/lib/facts";

import { lerp, ramp, smooth } from "./math";
import { type CampId, ROADS, TRACKS, TRACKS_FORK_L } from "./world";

export type BeatId = "imagine" | "worry" | "wait" | "rover" | "spread" | "rewind" | "tracks" | "ways" | "cosmos";

export type Beat = {
  id: BeatId;
  /** Story time where the beat starts and ends. Beats tile [0, STORY_END] with no gaps. */
  from: number;
  to: number;
  /** The beat's complete still: where an anchor link lands and where reduced motion holds it. */
  rest: number;
};

export const BEATS: readonly Beat[] = [
  { id: "imagine", from: 0, to: 1.9, rest: 1.2 },
  { id: "worry", from: 1.9, to: 3.3, rest: 3.0 },
  { id: "wait", from: 3.3, to: 4.5, rest: 4.2 },
  { id: "rover", from: 4.5, to: 5.9, rest: 5.6 },
  { id: "spread", from: 5.9, to: 7.5, rest: 7.2 },
  { id: "rewind", from: 7.5, to: 9.3, rest: 9.0 },
  { id: "tracks", from: 9.3, to: 10.6, rest: 10.35 },
  { id: "ways", from: 10.6, to: 13.2, rest: 11.12 },
  { id: "cosmos", from: 13.2, to: 14.6, rest: 14.4 },
] as const;

/** The stage unpins one viewport after this, so the track is (STORY_END + 1) viewports tall. */
export const STORY_END = 14.6;

export type WayStop = "seat" | "step" | "study";

/** The three stops inside `ways`, in order. Each has its own rest (an anchor-like still). */
export const WAY_STOPS: readonly { id: WayStop; from: number; to: number; rest: number }[] = [
  { id: "seat", from: 10.6, to: 11.4, rest: 11.12 },
  { id: "step", from: 11.4, to: 12.1, rest: 11.82 },
  { id: "study", from: 12.1, to: 13.2, rest: 13.0 },
] as const;

/* Sub-moments inside beats, named so every unit uses the same numbers ([from, to] spans or points). */
export const MOMENTS = {
  imagine: {
    /** The camera tilts from the hero's horizon down onto the valley. */
    tilt: [0, 0.75] as const,
    /** Each camp lights over 0.12, in schedule order. */
    campLit: { alice: 0.35, bob: 0.47, carol: 0.59, dave: 0.71 } as Record<CampId, number>,
    campLitSpan: 0.12,
    /** The two roads draw. */
    roads: [0.55, 0.9] as const,
    /** One run's turns: 3 rounds of Alice, Bob, Carol, Dave. */
    turns: [0.9, 1.85] as const,
  },
  worry: {
    /** The other camps go dark. */
    dark: [1.95, 2.15] as const,
    /** The test-bench lamp holds on Carol until here. */
    bench: [2.15, 2.55] as const,
    /** The lamp lifts away, the team comes back. */
    lampLifts: [2.55, 2.75] as const,
    /** One light leaves Alice, turns amber halfway, stops at the junction. */
    claim: [2.75, 2.95] as const,
    /** Dotted ghost paths fan out from the junction. */
    ghosts: [2.9, 3.3] as const,
  },
  wait: {
    /** The amber light and its ghosts dissolve. */
    dissolve: [3.16, 3.34] as const,
    /** The padlocks appear on every gate. */
    padlocks: [3.35, 3.55] as const,
    /** The rounds run again and again, quicker each pass. */
    rounds: [3.5, 4.4] as const,
  },
  rover: {
    /** Two beams sweep over the far ridge. */
    beams: [4.5, 4.7] as const,
    /** Down the switchbacks. */
    drive: [4.6, 5.3] as const,
    park: 5.3,
    /** Alice's lantern takes the violet rim. */
    rim: [5.3, 5.4] as const,
    /** Alice's next light: amber with a violet core. */
    light: [5.4, 5.9] as const,
  },
  spread: {
    /** Amber reaches Bob and Carol. */
    reach: [5.95, 6.35] as const,
    stones: 6.2,
    /** Bob's and Carol's six fill. */
    fill: [6.4, 6.7] as const,
    /** Amber on the lower road and over the bridge. */
    bridge: [6.7, 7.0] as const,
    /** Dave's 2 of 6 fill. */
    dave: [6.95, 7.1] as const,
  },
  rewind: {
    /** Scroll drives the rollback progress f from 0 to 1. */
    fork: [7.8, 9.0] as const,
  },
  tracks: {
    /** The rover drives back up its own tracks to Alice's camp (see tracksL), passing each notch. */
    drive: [9.4, 10.25] as const,
  },
  cosmos: {
    /** The camera rises. */
    rise: [13.2, 13.8] as const,
    /** The land darkens. */
    darken: [13.3, 13.75] as const,
    /** The sky goes to the page colour as the cosmos star field comes in (skyState.fade 0 to 1). */
    sky: [13.35, 13.85] as const,
    /** Other runs rise in around the fork's figure. */
    others: [13.5, 14.0] as const,
    /** The cosmos frame opens from the fork's figure, close behind the headline, so the button comes with the words. */
    frame: [13.36, 13.7] as const,
  },
} as const;

/** Rollback progress `f` (0..1) the fork run is at, by phase. Scroll drives f; so can the reader. */
export const FORK_PHASES = {
  /** 0 .. branch0End: live from Alice's camp past the stone and down branch-0 to its end. */
  branch0End: 0.36,
  /** branch0End .. replayEnd: reversing to the stone. The replay makes no model calls: headlights off. */
  replayEnd: 0.58,
  /** replayEnd .. 1: live again on branch-1. */
} as const;

export function beatAt(s: number): Beat {
  for (const beat of BEATS) if (s < beat.to) return beat;
  return BEATS[BEATS.length - 1]!;
}

export function beatById(id: BeatId): Beat {
  return BEATS.find((b) => b.id === id)!;
}

/** The way stop whose span holds s (the first before `ways`, the last after it). */
export function wayStopAt(s: number): (typeof WAY_STOPS)[number] {
  for (const stop of WAY_STOPS) if (s < stop.to) return stop;
  return WAY_STOPS[WAY_STOPS.length - 1]!;
}

/**
 * The first copy rides up with the stage into place as the hero's words leave (Hero.tsx), so there is never
 * more than a short stretch with nothing to read. It is whole just after the stage pins.
 */
export const IMAGINE_IN = [-0.26, -0.04] as const;

/**
 * Where a beat's copy fades: in over [inA, inB], out over [outA, outB]. Each fades out over the last tenth
 * of a viewport of its beat and the next fades in over the first, so two beats' copy are never seen together
 * (they share one place) and the stretch without readable copy at a boundary is under a tenth of a viewport. `imagine` waits for the ridges
 * to sink; `cosmos` never fades out.
 */
export function copyWindow(beat: Beat) {
  const inA = beat.id === "imagine" ? IMAGINE_IN[0] : beat.from + 0.005;
  const inB = beat.id === "imagine" ? IMAGINE_IN[1] : beat.from + 0.09;
  const last = beat.id === "cosmos";
  return { inA, inB, outA: last ? Infinity : beat.to - 0.09, outB: last ? Infinity : beat.to - 0.005 };
}

/** How visible a beat's copy is at s. Under reduced motion it is whole inside its span and gone outside. */
export function copyOpacity(beat: Beat, s: number, reduced = false) {
  if (reduced) return s >= beat.from && (s < beat.to || beat.id === "cosmos") ? 1 : 0;
  const w = copyWindow(beat);
  return smooth(w.inA, w.inB, s) * (w.outA === Infinity ? 1 : 1 - smooth(w.outA, w.outB, s));
}

/**
 * Under reduced motion each beat is one complete still: story time snaps to the beat's rest point, and
 * inside `ways` to the stop's rest. Units must draw from this snapped value when `reduced` is set.
 */
export function stillTime(s: number) {
  const beat = beatAt(s);
  return beat.id === "ways" ? wayStopAt(s).rest : beat.rest;
}

/**
 * The rumour condition scroll shows: 1, with Rover. Scroll never shows "without"; only the reader's
 * toggle in `spread` does (controls.condition).
 */
export function conditionFromScroll(_s: number): 0 | 1 {
  return 1;
}

/** Scroll's own value of the rollback progress f at story time s. */
export function forkFromScroll(s: number) {
  return smooth(MOMENTS.rewind.fork[0], MOMENTS.rewind.fork[1], s);
}

export type Turn = {
  /** Which pass of the schedule (0 in imagine; 0, 1, 2... in wait's time-lapse). */
  pass: number;
  /** 0 .. turnsPerPass - 1. */
  index: number;
  round: number;
  who: CampId;
  /** 0..1 through this turn. */
  p: number;
};

/** One run's schedule: `schedule.rounds` rounds of `schedule.order`. */
export const TURNS_PER_PASS = schedule.rounds * schedule.order.length;
/** How many passes of the schedule the wait beat's time-lapse runs (a picture, not data). */
export const WAIT_PASSES = 4;

/**
 * The turn being taken at s, or null outside the imagine and wait rounds. Imagine plays one run at an even
 * pace; wait plays the schedule again and again, quicker each pass (time warps as u^2).
 */
export function turnAt(s: number): Turn | null {
  const im = MOMENTS.imagine.turns;
  const wt = MOMENTS.wait.rounds;
  let pos: number;
  if (s >= im[0] && s < im[1]) pos = ramp(im[0], im[1], s) * TURNS_PER_PASS;
  else if (s >= wt[0] && s < wt[1]) {
    const u = ramp(wt[0], wt[1], s);
    pos = u * u * TURNS_PER_PASS * WAIT_PASSES;
  } else return null;
  const whole = Math.min(Math.floor(pos), (s >= wt[0] ? WAIT_PASSES : 1) * TURNS_PER_PASS - 1);
  const index = whole % TURNS_PER_PASS;
  return {
    pass: Math.floor(whole / TURNS_PER_PASS),
    index,
    round: Math.floor(index / schedule.order.length),
    who: schedule.order[index % schedule.order.length]!,
    p: Math.min(1, pos - whole),
  };
}

/**
 * How far along TRACKS (from Alice's camp) the rover is at s in the tracks beat: it starts where the rewind
 * left it, near branch-1's end, and drives back up its own tracks to Alice's camp.
 */
export function tracksL(s: number) {
  const [a, b] = MOMENTS.tracks.drive;
  return lerp(TRACKS_START_L, 0, smooth(a, b, s));
}
/** Where on TRACKS the rewind leaves the rover (rewind.ts: 0.86 of branch-1, past the stone). */
export const TRACKS_START_L = Math.min(TRACKS.total, TRACKS_FORK_L + 0.86 * ROADS.branch1.total);
