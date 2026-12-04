// Written for this site: L2's loop as a ring, and its command. No 21st.dev code is used here.
import { animate, motion, useInView, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { Command } from "@/figures/Command";
import { l2 } from "@/lib/facts";
import { cn } from "@/lib/utils";

const STEPS = l2.steps;
const COUNT = STEPS.length;
/** Seconds for one turn of the ring. */
const PERIOD = 21;
/** The drawing's own units. The ring's box takes what the column leaves beside its words, and everything scales with it. */
const SIZE = 280;
const R = 126;
const C = SIZE / 2;
const EASE = [0.2, 0.8, 0.2, 1] as const;

/* The budget the command sets. It is money: ma-auto-evals docs/level2-interface.md names it budget_usd. */
const BUDGET = /--budget\s+(\d+)/.exec(l2.command)?.[1];
/* The question in the command is the reader's to write, so it is shown as an ellipsis alone. */
const COMMAND = l2.command.replace(/"[^"]*"/, '"..."');

function pointAt(turn: number, radius = R) {
  const a = turn * Math.PI * 2 - Math.PI / 2;
  return { x: C + Math.cos(a) * radius, y: C + Math.sin(a) * radius };
}

/** Where a step's button sits against the ring: above, below, or beside it. Its words stay 14px off the line. */
function labelClass(i: number) {
  const { x, y } = pointAt(i / COUNT);
  if (Math.abs(x - C) < 1) return y < C ? "-translate-x-1/2 -translate-y-full" : "-translate-x-1/2";
  return x > C ? "-translate-y-1/2" : "-translate-x-full -translate-y-1/2";
}

const stepOf = (turn: number) => Math.round((((turn % 1) + 1) % 1) * COUNT) % COUNT;

export function LoopFigure() {
  const reduced = useReducedMotion() ?? false;
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "0px 0px -10% 0px" });
  // A pressed step takes the light there first; the loop carries on from it.
  const [held, setHeld] = useState(false);
  const running = inView && !reduced && !held;

  // Turns travelled round the ring. Nothing runs, not even a frame callback, unless the ring is on screen.
  const turn = useMotionValue(0);
  const [active, setActive] = useState(0);
  useMotionValueEvent(turn, "change", (value) => {
    const step = stepOf(value);
    setActive((prev) => (prev === step ? prev : step));
  });
  useEffect(() => {
    if (!running) return;
    const controls = animate(turn, turn.get() + 1, { duration: PERIOD, ease: "linear", repeat: Infinity });
    return () => controls.stop();
  }, [running, turn]);

  const hop = useRef<{ stop: () => void }>();
  useEffect(() => () => hop.current?.stop(), []);
  const go = (i: number) => {
    hop.current?.stop();
    const now = turn.get();
    // The short way round.
    const delta = ((((i / COUNT - now) % 1) + 1.5) % 1) - 0.5;
    if (reduced) {
      turn.set(now + delta);
      return;
    }
    setHeld(true);
    hop.current = animate(turn, now + delta, { duration: 0.6, ease: EASE, onComplete: () => setHeld(false) });
  };

  const rotate = useTransform(turn, (t) => t * 360);

  return (
    <div ref={ref} className="w-full">
      {/* Centred in the column, with the words on either side ending on the column's edges. */}
      <div className="relative mx-auto my-11 aspect-square w-[min(440px,calc(100%-12ch-28px))] font-mono text-[13px]">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} fill="none" aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
          <circle cx={C} cy={C} r={R} className="stroke-line-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {STEPS.map((step, i) => {
            const p = pointAt(i / COUNT);
            return (
              <circle
                key={step}
                cx={p.x}
                cy={p.y}
                r={3.5}
                strokeWidth={1.25}
                vectorEffect="non-scaling-stroke"
                className={cn(
                  "transition-[fill,stroke] duration-500 ease-out-soft motion-reduce:transition-none",
                  i === active ? "fill-fg stroke-fg" : "fill-bg stroke-muted",
                )}
              />
            );
          })}
          <motion.g style={{ rotate, transformOrigin: `${C}px ${C}px`, transformBox: "view-box" }}>
            <path
              d={`M ${pointAt(-0.085).x} ${pointAt(-0.085).y} A ${R} ${R} 0 0 1 ${C} ${C - R}`}
              className="stroke-amber"
              strokeWidth={1.5}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity={0.55}
            />
            <circle cx={C} cy={C - R} r={5} className="fill-amber" />
          </motion.g>
        </svg>

        {BUDGET && (
          <p className="absolute inset-0 m-0 flex flex-col items-center justify-center gap-2.5 leading-none">
            <span className="font-serif text-[44px] font-normal tabular-nums tracking-[-0.02em] text-fg min-[360px]:text-[56px] sm:text-[72px]">${BUDGET}</span>
            <span className="text-[13px] text-muted">budget</span>
          </p>
        )}

        <ol className="m-0 list-none p-0 leading-none">
          {STEPS.map((step, i) => {
            const p = pointAt(i / COUNT);
            return (
              <li
                key={step}
                aria-current={i === active ? "step" : undefined}
                className={cn("absolute", labelClass(i))}
                style={{ left: `${(p.x / SIZE) * 100}%`, top: `${(p.y / SIZE) * 100}%` }}
              >
                <button
                  type="button"
                  onClick={() => go(i)}
                  className={cn(
                    "group flex h-11 cursor-pointer items-center whitespace-nowrap px-1.5 leading-none focus-visible:outline-none",
                    "transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
                    i === active ? "text-fg" : "text-muted hover:text-fg-2",
                  )}
                >
                  {/* The ring is drawn round the word alone, clear of the drawing; the target stays 44px. */}
                  <span className="rounded-md px-2 py-1.5 outline-accent group-focus-visible:outline-2">{step}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <Command text={COMMAND} />
    </div>
  );
}
