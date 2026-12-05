/*
 * The rewind beat's two ways for the reader to drive the run. One button under the sentence: "Rewind" takes
 * the run back to the fork (no revision is printed), and "Play again" (once the reader has rewound
 * it) drives it down the other road again. Every label describes the picture on a team with no names. Its label follows the reader's own target, never scroll, so it does
 * not change while the page scrolls. And the rover itself is a
 * handle (role="slider", 56 px, over the canvas rover): drag it back along its tracks to the fork, or use
 * the arrow keys, Page Up and Page Down (larger steps), Home (the fork) and End. Both write controls.forkTarget;
 * the stage eases the run toward it.
 *
 * Scroll drives the run until the reader acts; their value then holds until they scroll the run on by a
 * step (it is handed back to scroll with an eased follow, never a jump) or leave the beat.
 *
 * Touch: a swipe that starts on the rover scrolls the page and never moves the run. A tap does what the
 * button does; a drag starts only after the finger has rested on the rover for HOLD_MS, and only then is the
 * page's scroll held for that one gesture. A mouse drags at once.
 *
 * Reduced motion: two stills (the run at rest, and rewound to the fork) and the button; no handle.
 *
 * Mounted in Journey.tsx after the rewind beat's sentence, inside the article (no transform: the
 * handle is placed against the pinned box).
 */
import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

import { REWIND } from "../beats/rewind";
import { useControls, useReduced } from "../hooks";
import { beatAt, forkFromScroll } from "../story";
import { controls, onFrame, setControl } from "../store";

/** Rewound: the rover stands at the fork (or before it). */
const isRewound = (f: number) => f <= REWIND.min + 0.02;

/* ---------- who holds the run: scroll, or the reader ---------- */

/** The reader has acted in this visit to the beat; scroll's value of f when they did. */
let holds = false;
let heldAt = 0;
/** After the reader's value is handed back, scroll's value is followed through forkTarget (eased by the stage). */
let following = false;
/** How far scroll must move the run past where the reader acted before scroll takes it back. */
const TAKE_BACK = 0.05;

function readerActs() {
  holds = true;
  following = false;
  heldAt = forkFromScroll(controls.s);
}

let driveRaf = 0;
let thenTimer = 0;
/** Where a running drive is going (null when none is): keys step from here, and the slider reports it. */
let driveGoal: number | null = null;

/** Drives the reader's target from where the run is to `to`, eased over a time that grows with the distance. */
function drive(to: number, reduced: boolean, then?: () => void) {
  cancelAnimationFrame(driveRaf);
  window.clearTimeout(thenTimer);
  if (!then) again = false;
  readerActs();
  const from = controls.forkTarget ?? controls.forkShown;
  if (reduced || Math.abs(to - from) < 1e-3) {
    driveGoal = null;
    setControl("forkTarget", to);
    return;
  }
  driveGoal = to;
  const dur = 600 + 4200 * Math.abs(to - from);
  const start = performance.now();
  let last = from;
  setControl("forkTarget", from);
  const step = (now: number) => {
    if (controls.forkTarget !== last) {
      if (driveGoal === to) driveGoal = null;
      return;
    }
    const u = Math.min(1, (now - start) / dur);
    const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    last = from + (to - from) * e;
    setControl("forkTarget", last);
    if (u < 1) driveRaf = requestAnimationFrame(step);
    else if (driveGoal === to) driveGoal = null;
    if (u >= 1 && then) thenTimer = window.setTimeout(() => controls.forkTarget === last && then(), PAUSE_MS);
  };
  driveRaf = requestAnimationFrame(step);
}

/** How long the car waits at the fork before it tries again. */
const PAUSE_MS = 500;

/**
 * The button: from anywhere past the fork, back to the fork, a pause, and the run again (the trunk replayed
 * with the lamps off, then the other road), so one press shows the whole rewind. Under reduced motion it
 * switches between the two stills; from the fork (a drag left it there) it plays the run on.
 */
const toggle = (reduced: boolean) => {
  if (isRewound(controls.forkShown)) drive(REWIND.max, reduced);
  else if (reduced) drive(REWIND.min, reduced);
  else {
    again = true;
    drive(REWIND.min, reduced, () => {
      again = false;
      drive(REWIND.max, reduced);
    });
  }
};
/** The button's rewind is on its way back to try again: its label stays "Rewind" through the pause. */
let again = false;

/** Mounted once: hands the run back to scroll once the reader scrolls on, and forgets on leaving the beat. */
function useScrollHandBack() {
  useEffect(
    () =>
      onFrame(({ s }) => {
        if (beatAt(s).id !== "rewind") {
          holds = false;
          following = false;
          return;
        }
        const scroll = forkFromScroll(s);
        if (holds) {
          if (Math.abs(scroll - heldAt) < TAKE_BACK) return;
          holds = false;
          following = true;
          cancelAnimationFrame(driveRaf);
          window.clearTimeout(thenTimer);
        }
        if (following) setControl("forkTarget", scroll);
      }),
    [],
  );
}

/** What the rover's place on the road means, from where it is headed. */
function valueText(f: number) {
  if (isRewound(f)) return "Back at the fork, everything before it replayed";
  if (f < REWIND.nearAt) return "Going a different way from the fork";
  if (f < REWIND.farAt) return "Going a different way, the change has reached the nearest teammates";
  return "Going a different way, the change has reached the far side of the team";
}

export function RewindControls() {
  const reduced = useReduced();
  useScrollHandBack();
  useEffect(() => () => (cancelAnimationFrame(driveRaf), window.clearTimeout(thenTimer)), []);
  // The reader's own choice, not scroll's: the label never flips while the page scrolls.
  const rewound = useControls((c) => c.forkTarget !== null && isRewound(c.forkTarget) && !again);
  const box = useRef<HTMLDivElement>(null);
  // Focus inside the controls (the button): the handle is in the tab order at once, so a quick Tab from the
  // button never skips it while the page is still settling on the beat.
  const [armed, setArmed] = useState(false);
  // Announce only where the reader's own drive came to rest.
  const settled = useControls((c) =>
    holds && c.forkTarget !== null && Math.abs(c.forkShown - c.forkTarget) < 0.01
      ? isRewound(c.forkShown)
        ? "rewound"
        : c.forkShown >= REWIND.farAt
          ? "forward"
          : null
      : null,
  );
  return (
    <div
      ref={box}
      className="mt-4 sm:mt-8"
      onFocus={() => setArmed(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArmed(false);
      }}
    >
      <Button variant="secondary" onClick={() => toggle(reduced)}>
        {rewound ? "Play again" : "Rewind"}
      </Button>
      <p role="status" className="sr-only">
        {settled === "rewound" && "The run went back to the fork and replayed up to it."}
        {settled === "forward" && "From the fork the run went a different way."}
      </p>
      {!reduced && <RoverHandle box={box} armed={armed} />}
    </div>
  );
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

/** The value the reader is taking the run to: a running drive's goal, else the target (so each key press is predictable). */
const aimed = (c: typeof controls) => Math.min(REWIND.max, Math.max(REWIND.min, driveGoal ?? c.forkTarget ?? c.forkShown));

/** The draggable rover, placed over the canvas rover each frame. */
function RoverHandle({ box, armed }: { box: RefObject<HTMLDivElement | null>; armed: boolean }) {
  const reduced = useReduced();
  const el = useRef<HTMLDivElement>(null);
  const heading = useRef({ hx: 1, hy: 0, k: 1 });
  const press = useRef<Press | null>(null);
  const [held, setHeld] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const inBeat = useControls((c) => beatAt(c.s).id === "rewind");
  const value = useControls((c) => Math.round(aimed(c) * 100));
  const text = useControls((c) => valueText(aimed(c)));
  const shown = inBeat && onScreen;
  const tabbable = shown || armed;

  useEffect(
    () =>
      onFrame(({ rover }) => {
        const node = el.current;
        if (!node) return;
        const parent = node.offsetParent as HTMLElement | null;
        const w = parent?.clientWidth ?? window.innerWidth;
        const h = parent?.clientHeight ?? window.innerHeight;
        setOnScreen(rover !== null && rover.x > 0 && rover.y > 0 && rover.x < w && rover.y < h);
        if (!rover) return;
        heading.current = { hx: rover.hx, hy: rover.hy, k: rover.k };
        // Over the car, but never past the frame's edge: near the edge the target shifts in a little.
        const half = node.offsetWidth / 2;
        const x = Math.min(Math.max(rover.x, half), w - half);
        const y = Math.min(Math.max(rover.y, half), h - half);
        node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      }),
    [],
  );

  // A hidden handle never keeps focus: it goes back to the button while the beat is on screen. Not in the
  // moment just after it took focus, while the page may still be settling on the beat.
  const focusedAt = useRef(-Infinity);
  useEffect(() => {
    const node = el.current;
    if (shown || !node || document.activeElement !== node) return;
    if (performance.now() - focusedAt.current < 800) return;
    const button = inBeat ? box.current?.querySelector("button") : null;
    if (button) button.focus({ preventScroll: true });
    else node.blur();
  }, [shown, inBeat, box]);

  const end = () => {
    const p = press.current;
    if (p) window.clearTimeout(p.timer);
    press.current = null;
    setHeld(false);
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
    };
  }, []);

  const move = (next: number) => {
    cancelAnimationFrame(driveRaf);
    driveGoal = null;
    readerActs();
    setControl("forkTarget", Math.min(REWIND.max, Math.max(REWIND.min, next)));
  };

  return (
    <div
      ref={el}
      role="slider"
      tabIndex={tabbable ? 0 : -1}
      aria-hidden={tabbable ? undefined : true}
      aria-label="Rover on the run's road, from the fork it can go back to"
      aria-valuemin={Math.round(REWIND.min * 100)}
      aria-valuemax={Math.round(REWIND.max * 100)}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-orientation="horizontal"
      onFocus={() => {
        focusedAt.current = performance.now();
      }}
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
            setHeld(true);
          }, HOLD_MS);
        } else {
          e.currentTarget.setPointerCapture(id);
          setHeld(true);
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
        // Along the rover's heading on screen: forward drives it on, back folds the run toward the fork.
        const { hx, hy, k } = heading.current;
        const along = dx * hx + dy * hy;
        const from = controls.forkTarget ?? controls.forkShown;
        move(from + (along / (k || 1)) * REWIND.perUnit);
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
        const from = aimed(controls);
        const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 };
        if (e.key === "Home") drive(REWIND.min, reduced);
        else if (e.key === "End") drive(REWIND.max, reduced);
        else if (e.key === "Enter" || e.key === " ") toggle(reduced);
        else if (e.key in steps) move(from + steps[e.key]! * 0.05);
        else return;
        e.preventDefault();
      }}
      className={cn(
        "absolute left-0 top-0 size-14 select-none rounded-full",
        // A mouse finds it the way a keyboard does: the focus ring, fainter, on hover, with a soft violet wash.
        "outline-2 outline-offset-0 outline-transparent transition-[outline-color,background-color] duration-200",
        "hover:bg-violet/10 hover:outline-accent/45 motion-reduce:transition-none",
        "touch-pan-y [-webkit-tap-highlight-color:transparent]",
        held ? "cursor-grabbing" : "cursor-grab",
        tabbable ? "visible" : "invisible",
      )}
    />
  );
}
