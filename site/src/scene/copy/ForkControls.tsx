/*
 * Unit "fork": the reader's two ways to drive the run. A button under the sentence rolls back to
 * revision 17 (and shows branch-0 again), and the rover itself is a handle (role="slider", 56px, over
 * the canvas rover) to drag or key along its road. Both write controls.forkTarget; the stage eases the
 * run toward it, so a press is seen as a drive: the old rover greys out where branch-0 ended, a new one
 * re-runs the trunk to 17 with its lights off, then lights up and takes branch-1.
 *
 * Scroll writes the same target (beats/fork.ts `forkScroll`), so the fork beat rests with the rover at
 * branch-0's end and the button reading "Roll back to revision 17". Once the reader acts, their value
 * holds until they leave the beat, or until scrolling past the rest would take the run further.
 *
 * Pattern reference for the handle (structure only, to fetch and adapt when the 21st.dev quota allows):
 * "Filmstrip Scrub" by rmahammad, https://21st.dev/@rmahammad/components/filmstrip-scrub
 */
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { fork } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { clampForkBeat, forkScroll, handleState } from "../beats/fork";
import { useControls, useReduced } from "../hooks";
import { beatAt, beatById, FORK_PHASES } from "../story";
import { controls, emit, forkPhase, onFrame, setControl } from "../store";
import { ROADS } from "../world";

const B0 = FORK_PHASES.branch0End;
const B1 = FORK_PHASES.replayEnd;
const forkBeat = beatById("fork");

/** Seconds a drive spends on each stretch: the replay is the moment to see, so it is never hurried. */
const SECONDS = { replay: 1.6, branch1: 2.6 };
/** Seconds the drive takes to reach its pace and to come to rest. */
const EASE = 0.35;

/** Seconds from f = B0 to f, at the drive's pace. clockAt and forkAtClock are exact inverses. */
function clockAt(f: number) {
  const replay = Math.max(0, Math.min(f, B1) - B0) / (B1 - B0);
  const live = Math.max(0, f - B1) / (1 - B1);
  return replay * SECONDS.replay + live * SECONDS.branch1;
}

function forkAtClock(t: number) {
  if (t <= SECONDS.replay) return B0 + (B1 - B0) * Math.max(0, t / SECONDS.replay);
  return B1 + (1 - B1) * Math.min(1, (t - SECONDS.replay) / SECONDS.branch1);
}

/**
 * Clock distance covered after `t` seconds of a drive `T` seconds long: speed up over EASE, then one
 * clock second per second, then slow down over EASE. Each stretch keeps its own seconds both ways.
 */
function travelled(t: number, T: number) {
  if (T <= EASE) {
    const u = Math.min(1, t / Math.max(EASE, T * 2));
    return T * u * u * (3 - 2 * u);
  }
  const dur = T + EASE;
  if (t <= 0) return 0;
  if (t >= dur) return T;
  if (t < EASE) return (0.5 * t * t) / EASE;
  if (t < T) return t - EASE / 2;
  return T - (0.5 * (dur - t) ** 2) / EASE;
}
const driveSeconds = (T: number) => (T <= EASE ? Math.max(EASE, T * 2) : T + EASE);

/** True once the reader has rolled back, dragged or keyed the rover in this visit to the beat. */
let readerHolds = false;

/**
 * Scroll's drive, from the record beat to the end of the fork beat: the run follows `forkScroll`
 * until the reader acts. Mounted once (by the handle, which is always in the stage).
 */
function useScrollDrive() {
  useEffect(
    () =>
      onFrame(({ s }) => {
        const id = beatAt(s).id;
        if (id !== "record" && id !== "fork") {
          readerHolds = false;
          return;
        }
        if (id === "record") readerHolds = false;
        const scroll = forkScroll(s);
        if (readerHolds) {
          // Past the rest, scrolling on finishes the rollback for a reader who stopped short of it.
          const held = controls.forkTarget ?? controls.forkShown;
          if (s > forkBeat.rest && scroll > held) readerHolds = false;
          else return;
        }
        setControl("forkTarget", scroll);
      }),
    [],
  );
}

/**
 * Drives the reader's target from where the run is to `to` over time, so a press is seen as a drive.
 * Any other write to the target (a drag, a key, scroll taking over) stops it.
 */
function useDrive(reduced: boolean) {
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return (to: number) => {
    cancelAnimationFrame(raf.current);
    readerHolds = true;
    if (reduced) {
      setControl("forkTarget", to);
      return;
    }
    const from = clampForkBeat(controls.forkShown);
    const a = clockAt(from);
    const b = clockAt(to);
    const T = Math.abs(b - a);
    if (T < 1e-3) {
      setControl("forkTarget", to);
      return;
    }
    const dir = Math.sign(b - a);
    const dur = driveSeconds(T);
    const start = performance.now();
    let last = from;
    setControl("forkTarget", from);
    const step = (now: number) => {
      if (controls.forkTarget !== last) return;
      const t = (now - start) / 1000;
      last = t >= dur ? to : forkAtClock(a + dir * travelled(t, T));
      setControl("forkTarget", last);
      if (t < dur) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
}

/** The drive shared by the button and the handle (one at a time). */
let driveTo: (to: number) => void = () => undefined;

export function ForkControls() {
  const reduced = useReduced();
  const drive = useDrive(reduced);
  driveTo = drive;
  const rolledBack = useControls((c) => c.forkShown >= B1);
  // Announce only where the reader's own drive came to rest, never a scroll across the phase boundary.
  const settled = useControls((c) =>
    readerHolds && c.forkTarget !== null && Math.abs(c.forkShown - c.forkTarget) < 0.01 ? phaseOf(c.forkShown) : null,
  );
  return (
    <div className="mt-8">
      <Button variant="secondary" onClick={() => drive(rolledBack ? B0 : 1)}>
        {rolledBack ? "Show branch-0 again" : `Roll back to revision ${fork.forkRevision}`}
      </Button>
      <p role="status" className="sr-only">
        {settled === "branch-1" &&
          `Rolled back to revision ${fork.forkRevision}. branch-1 runs live and reaches Carol, then Dave.`}
        {settled === "branch-0" && "branch-0 again, which reached Bob and Carol."}
      </p>
    </div>
  );
}

const VALUE_TEXT = {
  "branch-0": "branch-0, live, reached Bob and Carol",
  replay: `Replaying to revision ${fork.forkRevision}, no model calls`,
  "branch-1": "branch-1, live, reached Carol and Dave; Bob not reported",
} as const;

/** The phase as the reader sees it: at exactly B0 the rover sits, live, at branch-0's end. */
const phaseOf = (f: number) => (f <= B0 ? "branch-0" : forkPhase(f));

/** Rollback progress per ground unit the rover moves along its heading, in the phase f is in. */
function perUnit(f: number) {
  const phase = forkPhase(f);
  // The replaying rover drives forward up the trunk; branch-1's rover forward along branch-1.
  if (phase === "replay") return (B1 - B0) / ROADS.trunk.total;
  return (0.85 - B1) / ROADS.branch1.total;
}

/** Pixels a touch moves before the handle decides whether it is a drag or a scroll. */
const SLOP = 8;

/** The draggable rover, positioned over the canvas each frame. Rendered inside the stage box. */
export function RoverHandle() {
  useScrollDrive();
  const el = useRef<HTMLDivElement>(null);
  const heading = useRef({ hx: 1, hy: 0, k: 1 });
  const press = useRef<{ id: number; x: number; y: number; engaged: boolean } | null>(null);
  const [held, setHeld] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const inFork = useControls((c) => beatAt(c.s).id === "fork");
  const value = useControls((c) => Math.round(clampForkBeat(c.forkShown) * 100));
  const phase = useControls((c) => phaseOf(c.forkShown));
  const shown = inFork && onScreen;

  useEffect(
    () =>
      onFrame(({ rover }) => {
        const node = el.current;
        if (!node) return;
        setOnScreen(rover !== null);
        if (!rover) return;
        heading.current = { hx: rover.hx, hy: rover.hy, k: rover.k };
        node.style.transform = `translate(${rover.x.toFixed(1)}px, ${rover.y.toFixed(1)}px) translate(-50%, -50%)`;
      }),
    [],
  );

  const hold = (on: boolean) => {
    setHeld(on);
    handleState.held = on;
    emit();
  };
  useEffect(() => () => void (handleState.held = false), []);

  const move = (next: number) => {
    readerHolds = true;
    setControl("forkTarget", clampForkBeat(next));
  };

  const release = (e?: PointerEvent<HTMLDivElement>) => {
    if (e && press.current?.id !== e.pointerId) return;
    press.current = null;
    hold(false);
  };

  return (
    <div
      ref={el}
      role="slider"
      tabIndex={shown ? 0 : -1}
      aria-hidden={shown ? undefined : true}
      aria-label="The rover on the run's road"
      aria-valuemin={Math.round(B0 * 100)}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={VALUE_TEXT[phase]}
      aria-orientation="horizontal"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, engaged: e.pointerType === "mouse" };
        if (e.pointerType === "mouse") e.currentTarget.setPointerCapture(e.pointerId);
        hold(true);
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        const dx = e.clientX - p.x;
        const dy = e.clientY - p.y;
        const { hx, hy, k } = heading.current;
        const along = dx * hx + dy * hy;
        if (!p.engaged) {
          // A touch takes the rover only when it moves mostly along the road; otherwise the page scrolls.
          const dist = Math.hypot(dx, dy);
          if (dist < SLOP) return;
          if (Math.abs(along) / dist < 0.6) {
            release();
            return;
          }
          p.engaged = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        p.x = e.clientX;
        p.y = e.clientY;
        const from = controls.forkTarget ?? controls.forkShown;
        // Parked at branch-0's end, a pull either way along the road starts the rollback, as the button does.
        if (from <= B0 + 1e-3 && Math.abs(along) > 0) {
          press.current = null;
          hold(false);
          driveTo(1);
          return;
        }
        move(from + (along / (k || 1)) * perUnit(from));
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        const from = controls.forkTarget ?? controls.forkShown;
        const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
        if (e.key === "Home") move(B0);
        else if (e.key === "End") move(1);
        else if (e.key in steps) move(from + steps[e.key]! * 0.05);
        else return;
        e.preventDefault();
      }}
      className={cn(
        "absolute left-0 top-0 size-14 select-none rounded-full",
        // A finger scrolls the page unless it moves along the road; a mouse drags at once.
        "touch-pan-y",
        "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        held ? "cursor-grabbing" : "cursor-grab",
        shown ? "visible" : "invisible",
      )}
    />
  );
}
