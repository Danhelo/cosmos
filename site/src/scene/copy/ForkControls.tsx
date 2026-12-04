/*
 * Unit "fork": the reader's two ways to drive the run. A button under the sentence rolls back to
 * revision 17 (and shows branch-0 again), and the rover itself is a handle (role="slider", 56px, over
 * the canvas rover) to drag or key along its road. Both write controls.forkTarget; the stage eases the
 * run toward it, so a press is seen as a drive: the old rover greys out where branch-0 ended, a new one
 * re-runs the trunk to 17 with its lights off, then lights up and takes branch-1.
 *
 * Scroll writes the same target (beats/fork.ts `forkScroll`): the run drives branch-0, parks at its end,
 * then rolls back, and the beat rests on the finished fork, the button reading "Show branch-0 again".
 * Once the reader acts, their value holds until they leave the beat or scroll the run on by a step.
 *
 * Touch: a page swipe that starts on the rover scrolls the page and never moves the run. A tap does
 * what the button does; a drag starts only after the finger has rested on the rover for HOLD_MS, and
 * only then is the page's scroll held for that one gesture. A mouse drags at once.
 *
 * Pattern reference for the handle (structure only, to fetch and adapt when the 21st.dev quota allows):
 * "Filmstrip Scrub" by rmahammad, https://21st.dev/@rmahammad/components/filmstrip-scrub
 */
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { fork } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { B1_DRIVE, clampForkBeat, forkScroll, handleState, POD_END } from "../beats/fork";
import { useControls, useReduced } from "../hooks";
import { beatAt, FORK_PHASES } from "../story";
import { controls, emit, forkPhase, onFrame, setControl } from "../store";
import { ROADS } from "../world";

const B0 = FORK_PHASES.branch0End;
const B1 = FORK_PHASES.replayEnd;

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
/** Scroll's value of f when the reader last acted: scrolling the run on from there hands it back. */
let heldAtScroll = 0;
/** How far scroll must move the run past where the reader acted before it takes the run back. */
const TAKE_BACK = 0.05;

function readerActs() {
  readerHolds = true;
  heldAtScroll = forkScroll(controls.s);
}

/** Where the drive (the reader's or scroll's) is taking the run: what the controls describe. */
const aimed = (c: typeof controls) => clampForkBeat(c.forkTarget ?? c.forkShown);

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
          // The reader's value holds while the page is still or scrolls within the same stretch.
          if (Math.abs(scroll - heldAtScroll) < TAKE_BACK) return;
          readerHolds = false;
        }
        setControl("forkTarget", scroll);
      }),
    [],
  );
}

/** The running drive's frame request: one drive at a time, shared by the button and the handle. */
let driveRaf = 0;

/**
 * Drives the reader's target from where the run is to `to` over time, so a press is seen as a drive.
 * Any other write to the target (a drag, a key, scroll taking over) stops it.
 */
function drive(to: number, reduced: boolean) {
  cancelAnimationFrame(driveRaf);
  readerActs();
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
    if (t < dur) driveRaf = requestAnimationFrame(step);
  };
  driveRaf = requestAnimationFrame(step);
}

/** The button's own action, which a tap or click on the rover repeats. */
const toggle = (reduced: boolean) => drive(controls.forkShown >= B1 ? B0 : 1, reduced);

/** The block under the fork sentence: the ledger lines up under it on desktop, and focus returns to it. */
export const forkAnchor: { el: HTMLDivElement | null } = { el: null };

export function ForkControls() {
  const reduced = useReduced();
  useEffect(() => () => cancelAnimationFrame(driveRaf), []);
  const rolledBack = useControls((c) => c.forkShown >= B1);
  // Announce only where the reader's own drive came to rest, never a scroll across the phase boundary.
  const settled = useControls((c) =>
    readerHolds && c.forkTarget !== null && Math.abs(c.forkShown - c.forkTarget) < 0.01 ? phaseOf(c.forkShown) : null,
  );
  return (
    <div
      className="mt-8"
      ref={(el) => {
        forkAnchor.el = el;
      }}
    >
      <Button variant="secondary" onClick={() => drive(rolledBack ? B0 : 1, reduced)}>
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

/** What the rover's position means, from where it is headed (so a key press is described at once). */
function valueText(f: number) {
  if (f <= B0) return "branch-0, live, reached Bob and Carol";
  if (f < B1) return `branch-1 replaying to revision ${fork.forkRevision}, no model calls`;
  if (f < B1_DRIVE - 0.01) return "branch-1, live, on its way to Carol";
  if (f < POD_END) return "branch-1, live, reached Carol";
  return "branch-1, live, reached Carol and Dave; Bob not reported";
}

/** The phase as the reader sees it: at exactly B0 the rover sits, live, at branch-0's end. */
const phaseOf = (f: number) => (f <= B0 ? "branch-0" : forkPhase(f));

/** Rollback progress per ground unit the rover moves along its heading, in the phase f is in. */
function perUnit(f: number) {
  const phase = forkPhase(f);
  // The replaying rover drives forward up the trunk; branch-1's rover forward along branch-1.
  if (phase === "replay") return (B1 - B0) / ROADS.trunk.total;
  return (B1_DRIVE - B1) / ROADS.branch1.total;
}

/** A touch that rests this long on the rover takes it; one that moves first is a page scroll. */
const HOLD_MS = 150;
/** Movement (px) that makes a resting touch a scroll, and the most a tap or click may move. */
const SLOP = 10;

type Press = {
  id: number;
  touch: boolean;
  x: number;
  y: number;
  t0: number;
  scrollY: number;
  /** The rover is taken: moves drive it (a mouse at once, a touch after HOLD_MS at rest). */
  engaged: boolean;
  moved: boolean;
  timer: number;
};

/** The draggable rover, positioned over the canvas each frame. Rendered inside the stage box. */
export function RoverHandle() {
  useScrollDrive();
  const reduced = useReduced();
  const el = useRef<HTMLDivElement>(null);
  const heading = useRef({ hx: 1, hy: 0, k: 1 });
  const press = useRef<Press | null>(null);
  const [held, setHeld] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const inFork = useControls((c) => beatAt(c.s).id === "fork");
  const value = useControls((c) => Math.round(aimed(c) * 100));
  const text = useControls((c) => valueText(aimed(c)));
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

  // A hidden handle never keeps focus: it goes back to the button while the beat is on screen.
  useEffect(() => {
    const node = el.current;
    if (shown || !node || document.activeElement !== node) return;
    const button = inFork ? forkAnchor.el?.querySelector("button") : null;
    if (button) button.focus({ preventScroll: true });
    else node.blur();
  }, [shown, inFork]);

  const hold = (on: boolean) => {
    setHeld(on);
    handleState.held = on;
    emit();
  };

  const end = () => {
    const p = press.current;
    if (p) window.clearTimeout(p.timer);
    press.current = null;
    hold(false);
  };

  // While a touch has taken the rover, its moves are the rover's, not the page's (touch-action stays
  // pan-y, so a swipe that never rests still scrolls). A scroll before the hold ends it.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onTouchMove = (e: TouchEvent) => {
      if (press.current?.touch && press.current.engaged && e.cancelable) e.preventDefault();
    };
    const onScroll = () => {
      const p = press.current;
      if (p?.touch && !p.engaged) {
        p.moved = true;
        window.clearTimeout(p.timer);
      }
    };
    node.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      node.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("scroll", onScroll);
      if (press.current) window.clearTimeout(press.current.timer);
      handleState.held = false;
    };
  }, []);

  const move = (next: number) => {
    cancelAnimationFrame(driveRaf);
    readerActs();
    setControl("forkTarget", clampForkBeat(next));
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
      aria-valuetext={text}
      aria-orientation="horizontal"
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const touch = e.pointerType !== "mouse";
        const id = e.pointerId;
        const p: Press = {
          id,
          touch,
          x: e.clientX,
          y: e.clientY,
          t0: performance.now(),
          scrollY: window.scrollY,
          engaged: !touch,
          moved: false,
          timer: 0,
        };
        press.current = p;
        if (touch) {
          const node = e.currentTarget;
          p.timer = window.setTimeout(() => {
            if (press.current !== p || p.moved || window.scrollY !== p.scrollY) return;
            p.engaged = true;
            try {
              node.setPointerCapture(id);
            } catch {
              // The pointer is already gone.
            }
            hold(true);
          }, HOLD_MS);
        } else {
          e.currentTarget.setPointerCapture(id);
          hold(true);
        }
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        const dx = e.clientX - p.x;
        const dy = e.clientY - p.y;
        if (!p.engaged) {
          // A touch that moves before it has rested is the page's scroll.
          if (Math.hypot(dx, dy) > SLOP) {
            p.moved = true;
            window.clearTimeout(p.timer);
          }
          return;
        }
        if (Math.hypot(dx, dy) < 1) return;
        p.moved = true;
        p.x = e.clientX;
        p.y = e.clientY;
        const { hx, hy, k } = heading.current;
        const along = dx * hx + dy * hy;
        const from = controls.forkTarget ?? controls.forkShown;
        // Parked at branch-0's end, a pull either way along the road starts the rollback, as the button does.
        if (from <= B0 + 1e-3 && Math.abs(along) > 2) {
          end();
          drive(1, reduced);
          return;
        }
        move(from + (along / (k || 1)) * perUnit(from));
      }}
      onPointerUp={(e) => {
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        // A tap or click that did not drag does what the button does.
        const tap = !p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= SLOP && performance.now() - p.t0 < 500;
        end();
        if (tap && window.scrollY === p.scrollY) toggle(reduced);
      }}
      onPointerCancel={(e) => {
        if (press.current?.id === e.pointerId) end();
      }}
      onLostPointerCapture={(e) => {
        const p = press.current;
        if (p?.id === e.pointerId && p.engaged) end();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        const from = controls.forkTarget ?? controls.forkShown;
        const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
        if (e.key === "Home") move(B0);
        else if (e.key === "End") move(1);
        else if (e.key === "Enter" || e.key === " ") toggle(reduced);
        else if (e.key in steps) move(from + steps[e.key]! * 0.05);
        else return;
        e.preventDefault();
      }}
      className={cn(
        "absolute left-0 top-0 size-14 select-none rounded-full",
        // The page keeps vertical scroll through the rover; only a resting touch takes it (see above).
        "touch-pan-y",
        held ? "cursor-grabbing" : "cursor-grab",
        shown ? "visible" : "invisible",
      )}
    />
  );
}
