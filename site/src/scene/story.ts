/*
 * Story time. The world is one pinned stage; scrolling through its track moves story time `s`,
 * where 1 unit is one viewport of scroll. Every beat owns a span of story time. The camera, the
 * overlay layers, the sky and the copy all read the same `s`, so they can never drift apart.
 *
 * Contract (frozen after the foundation): BEATS, MOMENTS, the copy
 * windows, stillTime, conditionFromScroll, forkFromScroll, turnAt and tracksL.
 */
import { schedule } from "@/lib/facts";

import { lerp, ramp, smooth } from "./math";
import { type CampId, ROADS, TRACKS, TRACKS_FORK_L } from "./world";

export type BeatId = "problem" | "rover" | "claim" | "spread" | "rewind" | "record";

export type Beat = {
  id: BeatId;
  /** Story time where the beat starts and ends. Beats tile [0, STORY_END] with no gaps. */
  from: number;
  to: number;
  /** The beat's complete still: where an anchor link lands and where reduced motion holds it. */
  rest: number;
};

export const BEATS: readonly Beat[] = [
  { id: "problem", from: 0, to: 2.0, rest: 1.8 },
  { id: "rover", from: 2.0, to: 3.0, rest: 2.75 },
  { id: "claim", from: 3.0, to: 4.2, rest: 3.95 },
  { id: "spread", from: 4.2, to: 5.5, rest: 5.25 },
  { id: "rewind", from: 5.5, to: 7.1, rest: 6.85 },
  { id: "record", from: 7.1, to: 8.55, rest: 8.0 },
] as const;

/**
 * The track starts this far (a share of the hero's height) over the hero's foot, so the stage is pinned while
 * the hero's lower half is still leaving (App.tsx). Its words have gone by then, and only sky is left.
 */
export const HERO_OVERLAP = 0.5;
/**
 * Story time where the stage takes over from the hero and the tilt starts (camera.ts Lead.s0), at every
 * window at least 640px tall. The hero has not fully gone yet; only its empty lower sky is left, so the
 * camps come in straight after the hero's words, never after an empty screen.
 */
export const TAKEOVER = 0.1;

/**
 * Start (App.tsx) rises this far (a share of the viewport) into the track's last screen, so its headline
 * comes in as the night finishes instead of after an empty screen of stars. The night's sky reaches the page
 * colour by MOMENTS.night.sky[1], before Start's first line is on screen.
 */
export const START_OVERLAP = 0.36;

/** The stage unpins one viewport after this, so the track is (STORY_END + 1) viewports tall. */
export const STORY_END = 8.55;

/* Sub-moments inside beats, named so every unit uses the same numbers ([from, to] spans or points). */
export const MOMENTS = {
  problem: {
    /** The camera tilts from the hero's horizon down onto the valley (it starts at lead.s0, TAKEOVER). */
    tilt: [TAKEOVER, TAKEOVER + 0.38] as const,
    /** Each camp lights over campLitSpan, in schedule order: all four are lit when PROBLEM_IN completes. */
    campLit: {
      alice: TAKEOVER + 0.02,
      bob: TAKEOVER + 0.08,
      carol: TAKEOVER + 0.14,
      dave: TAKEOVER + 0.2,
    } as Record<CampId, number>,
    campLitSpan: 0.12,
    /** The two roads draw. */
    roads: [TAKEOVER + 0.26, TAKEOVER + 0.48] as const,
    /** One round of turns: Alice, Bob, Carol, Dave. */
    turns: [TAKEOVER + 0.48, 1.12] as const,
    /** The other camps go dark. */
    dark: [1.12, 1.24] as const,
    /** The test-bench lamp holds on Carol until here. */
    bench: [1.24, 1.42] as const,
    /** The lamp lifts away, the team comes back. */
    lampLifts: [1.42, 1.56] as const,
    /** One plain white light leaves Alice and stops at the junction (it is not the claim). */
    whisper: [1.54, 1.68] as const,
    /** Dotted ghost paths fan out from the junction. */
    ghosts: [1.64, 1.9] as const,
    /** The whisper and its ghosts dissolve as the beams come over the ridge. */
    ghostsOut: [2.0, 2.2] as const,
  },
  rover: {
    /** Two beams sweep over the far ridge. */
    beams: [2.0, 2.06] as const,
    /** Down the switchbacks: quick while still above the picture, slow as it comes down to the camps. */
    drive: [2.03, 2.62] as const,
    park: 2.62,
  },
  claim: {
    /** A violet line from the parked car into Alice's tent. */
    tether: [3.24, 3.42] as const,
    /** Alice's lantern takes the violet rim; draw.ts turns her name violet by the same value. */
    rim: [3.36, 3.5] as const,
    /** Alice's next light: amber with a violet core, Alice to the junction, mid-road at the rest. */
    light: [3.55, 4.18] as const,
  },
  spread: {
    /** Amber reaches Bob and Carol. */
    reach: [4.2, 4.4] as const,
    /** Bob's and Carol's six fill, once their stones are in (the stones come in as the amber lands). */
    fill: [4.42, 4.56] as const,
    /** Amber on the lower road and over the bridge; Dave's stones come in as it lands. */
    bridge: [4.44, 4.62] as const,
    /** Dave's 2 of 6 fill: within the beat's first third, so the picture agrees with the sentence. */
    dave: [4.66, 4.74] as const,
  },
  rewind: {
    /** Scroll drives the rollback progress f from 0 to 1. */
    fork: [5.7, 6.8] as const,
  },
  record: {
    /** The rover drives back up its own tracks to Alice's camp (see tracksL), passing each notch. */
    drive: [7.15, 7.95] as const,
    /** The record cards, tracks and lights fade before the night, and the record copy with them. */
    out: [8.12, 8.3] as const,
  },
  night: {
    /** The camera rises. */
    rise: [8.16, 8.55] as const,
    /** The land darkens. */
    darken: [8.18, 8.42] as const,
    /** The sky goes to the page colour as the star field comes in (skyState.fade 0 to 1). */
    sky: [8.2, 8.48] as const,
    /** The night still (reduced motion, once the rise has begun). */
    rest: 8.55,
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

/** Past the rewind beat the rover is the rewind layer's until f is back at the run's end; the tracks layer then takes it. */
export const RELEASED = 0.999;

export function beatAt(s: number): Beat {
  for (const beat of BEATS) if (s < beat.to) return beat;
  return BEATS[BEATS.length - 1]!;
}

export function beatById(id: BeatId): Beat {
  return BEATS.find((b) => b.id === id)!;
}

/**
 * The first copy fades in as Alice's camp lights, and is whole the moment Dave's camp finishes lighting,
 * so the headline is never readable before the map.
 */
export const PROBLEM_IN = [TAKEOVER - 0.04, TAKEOVER + 0.32] as const;

/**
 * At a boundary b between two beats' copy the two cross-fade over [b - XFADE, b + XFADE]: the outgoing words
 * fade out exactly as the next fade in (their opacities sum to one), so no scroll position shows the map
 * without words. Journey.tsx moves the two in opposite directions as they cross, so they never sit on each other.
 */
const XFADE = 0.03;

/**
 * Where a beat's copy fades: in over [inA, inB], out over [outA, outB]. `problem` fades in over PROBLEM_IN;
 * `record` (the last beat) fades out with its picture (MOMENTS.record.out), as Start rises into the screen.
 */
export function copyWindow(beat: Beat) {
  const first = beat.id === BEATS[0]!.id;
  const last = beat.id === BEATS[BEATS.length - 1]!.id;
  const inA = first ? PROBLEM_IN[0] : beat.from - XFADE;
  const inB = first ? PROBLEM_IN[1] : beat.from + XFADE;
  const outA = last ? MOMENTS.record.out[0] : beat.to - XFADE;
  const outB = last ? MOMENTS.record.out[1] - 0.02 : beat.to + XFADE;
  return { inA, inB, outA, outB };
}

/** How visible a beat's copy is at s. Under reduced motion it is whole inside its span and gone outside. */
export function copyOpacity(beat: Beat, s: number, reduced = false) {
  if (reduced) return s >= beat.from && s < (beat.id === "record" ? MOMENTS.night.rise[0] : beat.to) ? 1 : 0;
  const w = copyWindow(beat);
  return smooth(w.inA, w.inB, s) * (1 - smooth(w.outA, w.outB, s));
}

/**
 * Under reduced motion each beat is one complete still: story time snaps to the beat's rest point, and
 * once the night has begun rising, to the night's rest (so the sky reaches the page colour before Start).
 * Units must draw from this snapped value when `reduced` is set.
 */
export function stillTime(s: number) {
  if (s >= MOMENTS.night.rise[0]) return MOMENTS.night.rest;
  return beatAt(s).rest;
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
  /** Always 0: the page plays one round. */
  pass: number;
  /** 0 .. TURNS_PER_PASS - 1. */
  index: number;
  round: number;
  who: CampId;
  /** 0..1 through this turn. */
  p: number;
};

/**
 * The turns the page shows: one round of `schedule.order`. A real run has `schedule.rounds` rounds; the
 * page plays one of them, as a picture.
 */
export const TURNS_PER_PASS = schedule.order.length;

/** The turn being taken at s, or null outside the problem beat's round. One round at an even pace. */
export function turnAt(s: number): Turn | null {
  const [a, b] = MOMENTS.problem.turns;
  if (s < a || s >= b) return null;
  const pos = ramp(a, b, s) * TURNS_PER_PASS;
  const index = Math.min(Math.floor(pos), TURNS_PER_PASS - 1);
  return {
    pass: 0,
    index,
    round: 0,
    who: schedule.order[index]!,
    p: Math.min(1, pos - index),
  };
}

/**
 * How far along TRACKS (from Alice's camp) the rover is at s in the record beat: it starts where the rewind
 * left it, near branch-1's end, and drives back up its own tracks to Alice's camp.
 */
export function tracksL(s: number) {
  const [a, b] = MOMENTS.record.drive;
  return lerp(TRACKS_START_L, 0, smooth(a, b, s));
}
/** Where on TRACKS the rewind leaves the rover (rewind.ts: 0.86 of branch-1, past the stone). */
export const TRACKS_START_L = Math.min(TRACKS.total, TRACKS_FORK_L + 0.86 * ROADS.branch1.total);
