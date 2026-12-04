/*
 * Story time. The world is one pinned stage; scrolling through its track moves story time `s`,
 * where 1 unit is one viewport of scroll. Every beat owns a span of story time. The camera, the
 * overlay layers and the copy all read the same `s`, so they can never drift apart.
 */
import { smooth } from "./math";

export type BeatId = "team" | "rumour" | "levels" | "record" | "fork" | "l2";

export type Beat = {
  id: BeatId;
  /** Story time where the beat starts and ends. Beats tile [0, STORY_END] with no gaps. */
  from: number;
  to: number;
  /** The beat's complete still: where an anchor link lands and where reduced motion holds it. */
  rest: number;
};

export const BEATS: readonly Beat[] = [
  { id: "team", from: 0, to: 1.4, rest: 1.05 },
  { id: "rumour", from: 1.4, to: 3.4, rest: 3.1 },
  { id: "levels", from: 3.4, to: 4.6, rest: 4.3 },
  { id: "record", from: 4.6, to: 5.6, rest: 5.45 },
  { id: "fork", from: 5.6, to: 7.2, rest: 7.0 },
  { id: "l2", from: 7.2, to: 8.6, rest: 8.45 },
] as const;

/** The stage unpins one viewport after this, so the track is (STORY_END + 1) viewports tall. */
export const STORY_END = 8.6;

/* Sub-moments inside beats, named so every unit uses the same numbers. */
export const MOMENTS = {
  /** Camera has finished tilting from the sky down onto the map. */
  mapDown: 0.9,
  /** Rumour: the run without an auditor, then the run with the auditor speaking through Alice. */
  rumourBaseline: [1.4, 2.4] as const,
  rumourAudited: [2.4, 3.4] as const,
  /** Levels: rover in Alice's seat, then beside the run, then the camera climbs above the runs. */
  levelL0: [3.4, 3.8] as const,
  levelL1: [3.8, 4.2] as const,
  levelL2: [4.2, 4.6] as const,
} as const;

/** Rollback progress `f` (0..1) the fork run is at, by phase. Scroll drives f; so can the reader. */
export const FORK_PHASES = {
  /** 0 .. branch0End: live from Alice's camp past revision 17 and down branch-0 to its end. */
  branch0End: 0.4,
  /** branch0End .. replayEnd: reversing to revision 17. The replay makes no model calls: headlights off. */
  replayEnd: 0.55,
  /** replayEnd .. 1: live again on branch-1, which is drawn as the rover builds it. */
} as const;

/** Scroll's own value of f at story time s: the record beat drives branch-0, the fork beat the rest. */
export function forkFromScroll(s: number) {
  const rec = BEATS[3]!;
  const fk = BEATS[4]!;
  if (s < rec.from) return 0;
  if (s < fk.from) return FORK_PHASES.branch0End * smooth(rec.from + 0.1, rec.rest, s);
  return FORK_PHASES.branch0End + (1 - FORK_PHASES.branch0End) * smooth(fk.from + 0.1, fk.rest, s);
}

export function beatAt(s: number): Beat {
  for (const beat of BEATS) if (s < beat.to) return beat;
  return BEATS[BEATS.length - 1]!;
}

export function beatById(id: BeatId): Beat {
  return BEATS.find((b) => b.id === id)!;
}

/**
 * How visible a beat's copy is at s: fades in over the first 0.3, out over the last 0.3. The fade out
 * never starts before the beat's rest, so an anchor (and reduced motion's still) lands on full copy.
 */
export function copyOpacity(beat: Beat, s: number, reduced = false) {
  if (reduced) return s >= beat.from && s < beat.to ? 1 : 0;
  const first = beat.id === "team";
  const inA = first ? beat.from + 0.35 : beat.from;
  const last = beat.id === "l2";
  const outA = Math.max(beat.rest, beat.to - 0.3);
  return smooth(inA, inA + 0.3, s) * (last ? 1 : 1 - smooth(outA, beat.to, s));
}

/**
 * Under reduced motion each beat is one complete still: story time snaps to the beat's rest point.
 * Units must draw from this snapped value, never from raw scroll, when `reduced` is set.
 */
export function stillTime(s: number) {
  return beatAt(s).rest;
}
