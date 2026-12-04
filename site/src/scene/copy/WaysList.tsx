/*
 * The ways beat's list and sentence. Three rows, "Take a seat. L0", "Step in. L1", "Ask it a question. L2"
 * (levels[i].plain, then the level small in mono), each a button 44 px tall. Under them, each stop's own plain
 * sentence (levels[i].line); the three sit in one cell and only the active stop's shows, so each way gets its
 * own screen. The active row follows controls.wayShown, which the stage writes from what it drew, so it can
 * never be stale.
 *
 * Pressing or focusing a row sets controls.wayStop and scrolls to that stop's rest (instantly under
 * reduced motion). Once the page has arrived there, scrolling on into another stop lets go of the choice,
 * so the list follows scroll again; leaving the beat lets go too (the stage does it).
 *
 * Unit C. Mounted in Journey.tsx after the ways headline.
 */
import { useEffect, useRef } from "react";

import { levels } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { BODY } from "../typography";
import { useControls, useReduced } from "../hooks";
import { beatById, type WayStop, WAY_STOPS, wayStopAt } from "../story";
import { controls, setControl, subscribe } from "../store";

const BEAT = beatById("ways");
const STOPS: readonly WayStop[] = WAY_STOPS.map((w) => w.id);

/** The page's scroll position at story time s, from the ways anchor (Journey.tsx places it at the beat's rest). */
function scrollFor(s: number) {
  const anchor = document.getElementById(BEAT.id);
  if (!anchor) return null;
  const vh = window.innerHeight || 1;
  const trackTop = anchor.getBoundingClientRect().top + window.scrollY - Math.round(BEAT.rest * vh);
  return Math.round(trackTop + s * vh);
}

const EASE = "transition-[color,border-color] duration-300 ease-[var(--ease-out-soft)] motion-reduce:transition-none";

export function WaysList() {
  const shown = useControls((c) => c.wayShown);
  const reduced = useReduced();
  /** The stop the reader chose, and whether the page has reached it yet. */
  const chosen = useRef<{ stop: WayStop; arrived: boolean } | null>(null);

  // Let go once the reader scrolls on from the stop they chose.
  useEffect(
    () =>
      subscribe(() => {
        const c = chosen.current;
        if (!c) return;
        if (controls.wayStop !== c.stop) {
          chosen.current = null;
          return;
        }
        const here = wayStopAt(controls.s).id;
        if (here === c.stop) c.arrived = true;
        else if (c.arrived) {
          chosen.current = null;
          setControl("wayStop", null);
        }
      }),
    [],
  );

  const go = (stop: WayStop) => {
    const rest = WAY_STOPS.find((w) => w.id === stop)!.rest;
    chosen.current = { stop, arrived: wayStopAt(controls.s).id === stop };
    setControl("wayStop", stop);
    const y = scrollFor(rest);
    if (y !== null && Math.abs(window.scrollY - y) > 2) {
      window.scrollTo({ top: y, behavior: reduced ? "instant" : "smooth" });
    }
  };

  return (
    <>
      <ol className="mt-3 grid max-w-[30rem] list-none gap-0 p-0 sm:mt-6">
        {levels.map((level, i) => {
          const stop = STOPS[i]!;
          const on = shown === stop;
          return (
            <li key={level.id}>
              <button
                type="button"
                aria-current={on ? "step" : undefined}
                onClick={() => go(stop)}
                onFocus={() => {
                  // Focus that arrives from the keyboard walks the stops; a click is handled by onClick.
                  if (controls.wayStop !== stop && wayStopAt(controls.s).id !== stop) go(stop);
                }}
                className={cn(
                  EASE,
                  "-ml-4 flex min-h-11 w-full cursor-pointer items-center gap-3 border-l py-1.5 pl-4 pr-2 text-left sm:py-2",
                  "text-[16px] leading-[1.4] sm:text-[20px]",
                  on ? "border-fg text-fg" : "border-line-strong text-muted hover:text-fg-2",
                )}
              >
                <span>{level.plain}.</span>
                <span
                  className={cn(
                    EASE,
                    "font-mono text-[12px] tracking-[0.02em] sm:text-[13px]",
                    on ? "text-fg-2" : "text-muted",
                  )}
                >
                  {level.id}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 grid sm:mt-5">
        {levels.map((level, i) => (
          <p
            key={level.id}
            className={cn(
              BODY,
              "col-start-1 row-start-1 transition-opacity duration-300 ease-[var(--ease-out-soft)] motion-reduce:transition-none",
            )}
            style={{ opacity: shown === STOPS[i] ? 1 : 0 }}
          >
            {level.line}
          </p>
        ))}
      </div>
    </>
  );
}
