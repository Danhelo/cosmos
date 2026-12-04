/*
 * Unit "rumour": the levels beat's three lines (L0, L1, L2 from facts.ts), each one sentence in the
 * body face with its level at the start. A line is lit while the rover performs it on the map (into
 * Alice's seat, out to the lay-by beside the run, up over the other runs); the same story times
 * (LEVEL_SPANS in beats/levels.ts) drive the gesture and aria-current. The others rest in muted ink.
 * A plain ordered list. Under reduced motion every line is lit.
 */
import { levels } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { levelAt } from "../beats/levels";
import { useControls, useReduced } from "../hooks";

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
            <span className={cn(EASE, "tabular-nums", lit && "text-fg")}>{level.id}</span>
            {" "}
            <span className={cn(EASE, lit && "text-fg")}>{level.title}.</span> {level.body}
          </li>
        );
      })}
    </ol>
  );
}
