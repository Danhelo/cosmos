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
import { type CampId, ROADS, STUDY_FROM, TRACKS, TRACKS_FORK_L } from "./world";

/** Where the record beat leaves the car and the study's route starts (world.ts PARK_ALICE). */
export { STUDY_FROM };

export type BeatId = "problem" | "join" | "stepIn" | "rewind" | "record" | "study" | "example";

export type Beat = {
  id: BeatId;
  /** Story time where the beat starts and ends. Beats tile [0, STORY_END] with no gaps. */
  from: number;
  to: number;
  /** The beat's complete still: where an anchor link lands and where reduced motion holds it. */
  rest: number;
};

/** The stage unpins one viewport after this, so the track is TRACK_VIEWPORTS tall. */
export const STORY_END = 11.8;

export const BEATS: readonly Beat[] = [
  { id: "problem", from: 0, to: 1.7, rest: 1.5 },
  { id: "join", from: 1.7, to: 2.7, rest: 2.45 },
  { id: "stepIn", from: 2.7, to: 3.9, rest: 3.65 },
  { id: "rewind", from: 3.9, to: 5.3, rest: 5.05 },
  { id: "record", from: 5.3, to: 6.4, rest: 6.15 },
  { id: "study", from: 6.4, to: 9.5, rest: 8.4 },
  { id: "example", from: 9.5, to: 11.8, rest: 10.72 },
] as const;

/**
 * The words' screens. The scene has one study beat; its words are three screens over that one picture: the
 * question (the lift over the plain), the design (the dashed plan) and the run (the drive, the report).
 */
export type CopyId = BeatId | "design" | "report";
export type CopyBeat = { id: CopyId; from: number; to: number; rest: number };
export const COPY_BEATS: readonly CopyBeat[] = [
  ...BEATS.filter((b) => b.id !== "study" && b.id !== "example"),
  { id: "study", from: 6.4, to: 7.16, rest: 7.08 },
  { id: "design", from: 7.16, to: 7.88, rest: 7.78 },
  { id: "report", from: 7.88, to: 9.5, rest: 8.4 },
  BEATS[BEATS.length - 1]!,
];

/**
 * Scroll per unit of story time, in viewports, after the first unit. The first unit (the hand-off from the
 * hero) keeps one viewport per unit, because the hero and its sky leave in page pixels.
 */
export const PACE = 0.86;
/** Viewports of scroll from the track's top to story time s, and back. */
export const scrollOf = (s: number) => (s <= 1 ? s : 1 + (s - 1) * PACE);
export const storyOf = (u: number) => (u <= 1 ? u : 1 + (u - 1) / PACE);
/** The track's height in viewports: the story, then one more for the stage to unpin. */
export const TRACK_VIEWPORTS = scrollOf(STORY_END) + 1;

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
 * comes in as the night finishes instead of after an empty screen of stars. The sky reaches the page colour
 * by MOMENTS.study.sky[1], long before Start's first line is on screen.
 */
export const START_OVERLAP = 0.5;
/**
 * Phone (under 720px wide): Start rises further, so its headline follows the example's words up the tall screen with
 * no band of bare sky between them; it still comes on screen only after those words have gone (MOMENTS.example.out).
 */
export const START_OVERLAP_PHONE = 0.6;


/* Sub-moments inside beats, named so every unit uses the same numbers ([from, to] spans or points). */
export const MOMENTS = {
  problem: {
    /** The camera tilts from the hero's horizon down onto the valley (it starts at lead.s0, TAKEOVER). */
    tilt: [TAKEOVER, TAKEOVER + 0.38] as const,
    /** The one agent under the test-bench lamp (camp id "carol" internally; never named). */
    single: { lit: 0.06, ask: [0.3, 0.46] as const, answer: [0.48, 0.64] as const },
    /** The lamp lifts away, the team comes in. */
    lampLifts: [0.7, 0.84] as const,
    /** Each camp lights over campLitSpan; the single camp is already lit, the other three in schedule order. */
    campLit: { alice: 0.78, bob: 0.84, carol: 0.06, dave: 0.9 } as Record<CampId, number>,
    campLitSpan: 0.12,
    /** The two roads draw. */
    roads: [0.88, 1.06] as const,
    /** One round of turns; the lights cross, one splits at the junction, one crosses the bridge. */
    turns: [1.04, 1.4] as const,
    /** Dotted ghost paths fan out from the junction. */
    ghosts: [1.18, 1.44] as const,
    /** The hand lantern walks the upper road; the team's lights overtake it. */
    walker: [1.06, 1.62] as const,
    /** The ghosts dissolve as the join begins. */
    ghostsOut: [1.7, 1.84] as const,
  },
  join: {
    /** The hand lantern dims and goes out where it stands: the hand-off from manual work. */
    walkerOut: [1.7, 1.8] as const,
    /** Two beams sweep over the far ridge. */
    beams: [1.74, 1.8] as const,
    /** Down the switchbacks (arrive.ts), then TO_SEAT into the seat camp. */
    drive: [1.78, 2.2] as const,
    /** The tent's outline redraws as the car's wireframe (CampState.asRover 0 -> 1). */
    morph: [2.16, 2.28] as const,
    /** One round in schedule order; the seat's light is asAgent, the others team. */
    turns: [2.24, 2.64] as const,
    /** The car backs out of the seat (asRover 1 -> 0). */
    unmorph: [2.66, 2.76] as const,
  },
  stepIn: {
    /** Out of the seat and over to where the car stands beside the upper road (world.ts STAND), beams across it. */
    gate: [2.72, 2.96] as const,
    /** (b) A camp asks its tool; the reply starts white, crosses the beam and lands byRover. */
    tool: [2.96, 3.22] as const,
    /** (c) Rover writes that camp's next words: its lantern turns violet and its next light leaves violet-cored. */
    next: [3.2, 3.44] as const,
    /** (a) A message from the seat camp crosses the beams white and comes out violet: the rest frame. */
    message: [3.4, 3.8] as const,
    /** Each landing sends a ripple; the receiving lantern eases to its tone over this much story time. */
    react: 0.08,
  },
  rewind: {
    /** Scroll drives the rollback progress f from 0 to 1. */
    fork: [4.05, 4.95] as const,
  },
  record: {
    /** The rover drives back up its own tracks to the seat camp (see tracksL), passing each notch. */
    drive: [5.33, 6.0] as const,
    /** The cards, tracks and lights fade as the camera starts to lift. */
    out: [6.3, 6.45] as const,
  },
  study: {
    /**
     * The camera lifts off the fork with weight (camera.ts: a slow start, a long settle) and tilts as it climbs, so
     * the plain gains depth (z 26 -> 60, straight down -> about 34 degrees below the horizon).
     */
    rise: [6.36, 7.12] as const,
    /** The home valley's tents and roads give way to a sheet of its own contours (7f1141a levels.ts contours()). */
    sheet: [6.52, 6.95] as const,
    /** Twelve more valleys come up across the plain as the camera climbs, the nearest first: 13 in all. */
    valleys: [6.36, 6.72] as const,
    /** The dashed route is drawn first, the plan before the drive. */
    route: [7.12, 7.66] as const,
    /**
     * The car drives it; each dash goes solid behind it; each valley lights as the car reaches it. It spans the
     * rest (8.4), so the still is the drive half done. The plan holds whole for a moment first (the design
     * screen's rest, COPY_BEATS).
     */
    drive: [7.9, 8.92] as const,
    /** What each experiment found runs back along the route to where the question started, which brightens. */
    gather: [8.86, 9.1] as const,
    /** The study's words leave as the land starts to fall away, before any valley has become stars. */
    copyOut: [9.1, 9.18] as const,
    /** Roads fade to faint ink, leaving each valley's camps as uneven points; the car's light lifts and goes out. */
    analyse: [9.04, 9.18] as const,
    /** The land falls away: the camera pitches up toward the horizon and the plain tilts away under it (camera.ts). */
    pitch: [9.1, 9.44] as const,
    /** The land darkens (camera.ts landAt), only once the plain has visibly tilted away. */
    darken: [9.24, 9.4] as const,
    /** skyState.fade 0 -> 1 and the ground to alpha 0 (Stage), CosmosNight in by the same value. */
    sky: [9.22, 9.45] as const,
    /** The valleys' points are carried off the tilting plain into the sky, as constellations. */
    lift: [9.1, 9.46] as const,
  },
  example: {
    /**
     * The home constellation comes forward: constellation.ts skyRect -> exampleRect, over half a viewport, the same
     * four stars coming closer. Then, in turn, the loops, the names and the light.
     */
    forward: [9.46, 9.96] as const,
    names: [9.92, 10.04] as const,
    /** The two channel loops (who can hear whom). */
    loops: [9.84, 10.04] as const,
    /**
     * With Rover: amber from the seat star to the two direct teammates, then over to the second-hand one, while
     * the copy is up. The toggle switches between the two complete pictures at any point.
     */
    light: [10.0, 10.2] as const,
    fill: [10.16, 10.3] as const,
    bridge: [10.22, 10.4] as const,
    secondHand: [10.36, 10.5] as const,
    /**
     * The example's copy leaves after most of a viewport whole, and is gone before Start's top comes on
     * screen (STORY_END - START_OVERLAP), so the two never share the column.
     */
    out: [10.9, 11.02] as const,
  },
  night: {
    /** Labels fade, the figure's lines fold flat onto one axis (7f1141a sky.ts folded()), and it sinks. */
    fold: [10.94, 11.44] as const,
    /** The night still (reduced motion, once the fold has begun). */
    rest: STORY_END,
  },
} as const;

/** Rollback progress `f` (0..1) the fork run is at, by phase. Scroll drives f; so can the reader. */
export const FORK_PHASES = {
  /** 0 .. branch0End: live from the seat camp past the stone and down branch-0 to its end. */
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

export function copyBeatAt(s: number): CopyBeat {
  for (const beat of COPY_BEATS) if (s < beat.to) return beat;
  return COPY_BEATS[COPY_BEATS.length - 1]!;
}

export function copyBeatById(id: CopyId): CopyBeat {
  return COPY_BEATS.find((b) => b.id === id)!;
}

export function beatById(id: BeatId): Beat {
  return BEATS.find((b) => b.id === id)!;
}

/**
 * The first copy fades in as the tilt begins, and is whole once the single camp under the lamp is lit
 * (about 0.24), so the headline is never readable before the map.
 */
export const PROBLEM_IN = [TAKEOVER + 0.06, TAKEOVER + 0.36] as const;
/**
 * Phone: the first copy comes in sooner, as the stage pins, so the hand-off from the hero is never a dark screen
 * (on a phone the hero's ridges are gone by then, so no word sits on them).
 */
export const PROBLEM_IN_PHONE = [TAKEOVER - 0.1, TAKEOVER + 0.14] as const;

/**
 * At a boundary b between two beats' copy the outgoing words fade out over [b - XFADE, b - GAP] and the next
 * fade in over [b + GAP, b + XFADE], so the two are never drawn on each other; the map carries the short gap.
 */
const XFADE = 0.045;
const GAP = 0.004;

/**
 * Where a beat's copy fades: in over [inA, inB], out over [outA, outB]. `problem` fades in over PROBLEM_IN;
 * `study` fades out over MOMENTS.study.copyOut, as its land falls away (the sky carries the rest of the beat);
 * `example` (the last beat) fades out over MOMENTS.example.out, as Start rises into the screen.
 */
export function copyWindow(beat: CopyBeat, phone = false) {
  const first = beat.id === BEATS[0]!.id;
  const last = beat.id === BEATS[BEATS.length - 1]!.id;
  const firstIn = phone ? PROBLEM_IN_PHONE : PROBLEM_IN;
  const inA = first ? firstIn[0] : beat.from + GAP;
  const inB = first ? firstIn[1] : beat.from + XFADE;
  // The study's words leave with its picture (MOMENTS.study.copyOut), as the land falls away.
  const own = last ? MOMENTS.example.out : beat.id === "report" ? MOMENTS.study.copyOut : null;
  const outA = own ? own[0] : beat.to - XFADE;
  const outB = own ? own[1] : beat.to - GAP;
  return { inA, inB, outA, outB };
}

/** Under reduced motion the example's still and words hold until here, before Start's headline reaches them. */
const REDUCED_NIGHT = (MOMENTS.example.out[0] + MOMENTS.example.out[1]) / 2;

/** How visible a beat's copy is at s. Under reduced motion it is whole inside its span and gone outside. */
export function copyOpacity(beat: CopyBeat, s: number, reduced = false, phone = false) {
  if (reduced) return s >= beat.from && s < (beat.id === "example" ? REDUCED_NIGHT : beat.to) ? 1 : 0;
  const w = copyWindow(beat, phone);
  return smooth(w.inA, w.inB, s) * (1 - smooth(w.outA, w.outB, s));
}

/**
 * Under reduced motion each beat is one complete still: story time snaps to the beat's rest point, and
 * as the example's words leave, to the night's rest (only stars, as Start rises). This gives the study
 * the drive still (c) at its rest, and the example its sky still. Units must draw from this snapped value
 * when `reduced` is set.
 */
export function stillTime(s: number) {
  if (s >= REDUCED_NIGHT) return MOMENTS.night.rest;
  return copyBeatAt(s).rest;
}

/**
 * The rumour condition scroll shows: 1, with Rover. Scroll never shows "without"; only the reader's
 * toggle in `example` does (controls.condition).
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

/**
 * The turn being taken at s, or null outside `span` (the problem beat's round by default; the join plays its
 * own round through the same function). One round at an even pace.
 */
export function turnAt(s: number, span: readonly [number, number] = MOMENTS.problem.turns): Turn | null {
  const [a, b] = span;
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
 * How far along TRACKS (from the seat camp) the rover is at s in the record beat: it starts where the rewind
 * left it, near branch-1's end, and drives back up its own tracks to STUDY_FROM, where the study takes it.
 */
export function tracksL(s: number) {
  const [a, b] = MOMENTS.record.drive;
  return lerp(TRACKS_START_L, 0, smooth(a, b, s));
}
/** Where on TRACKS the rewind leaves the rover (rewind.ts REACH1: 0.96 of branch-1, past the stone). */
export const TRACKS_START_L = Math.min(TRACKS.total, TRACKS_FORK_L + 0.96 * ROADS.branch1.total);
