/*
 * Unit "rumour": the levels beat's three lines (L0, L1, L2 from facts.ts), each one sentence in the
 * body face with its level at the start. The line whose moment holds story time is lit while the
 * rover performs it on the map (into Alice's seat, out to the shoulder, up above the runs); the
 * others rest in muted ink. A plain ordered list. Under reduced motion every line is lit.
 */
import { levels } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { useControls, useReduced } from "../hooks";
import { MOMENTS } from "../story";

type LevelId = (typeof levels)[number]["id"];

function levelAt(s: number): LevelId | null {
  if (s >= MOMENTS.levelL0[0] && s < MOMENTS.levelL0[1]) return "L0";
  if (s >= MOMENTS.levelL1[0] && s < MOMENTS.levelL1[1]) return "L1";
  if (s >= MOMENTS.levelL2[0] && s < MOMENTS.levelL2[1]) return "L2";
  return null;
}

const EASE = "transition-colors duration-300 ease-[var(--ease-out-soft)] motion-reduce:transition-none";

export function LevelsList() {
  const at = useControls((c) => levelAt(c.s));
  const reduced = useReduced();
  return (
    <ol className="mt-5 grid max-w-[30rem] list-none gap-3 p-0 text-[17px] leading-[1.5] sm:gap-4 sm:text-[20px] sm:leading-[1.45]">
      {levels.map((level) => {
        const lit = reduced || level.id === at;
        return (
          <li
            key={level.id}
            aria-current={level.id === at ? "step" : undefined}
            className={cn(EASE, "text-pretty", lit ? "text-fg-2" : "text-muted")}
          >
            <span className={cn(EASE, "tabular-nums", lit && "text-fg")}>{level.id}</span>{"\u2002"}
            <span className={cn(EASE, lit && "text-fg")}>{level.title}.</span> {level.body}
          </li>
        );
      })}
    </ol>
  );
}
