/*
 * The example's one control: "Without Rover" and "With Rover", two buttons set inline under the sentence,
 * each with aria-pressed. A press writes controls.condition; the pressed state follows
 * controls.conditionShown (what the stage drew), so it can never be stale. Scroll always shows With Rover;
 * leaving the beat lets go of the reader's choice (the stage does it).
 *
 * An sr-only tally follows the condition drawn, built from rumour.conditions (never typed by hand):
 * "Bob 6 of 6, Carol 6 of 6, Dave 2 of 6" with Rover, "Bob 0 of 3, ..." without. It is a polite live
 * region, so a press is announced and scrolling is not (scroll never changes the condition). With the
 * example's own sr-only line, it is the only DOM text that holds the team's names.
 *
 * Mounted in Journey.tsx after the example's sentence.
 */
import { rumour, team } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { useControls } from "../hooks";
import { setControl } from "../store";

const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;
const LISTENERS = ["bob", "carol", "dave"] as const;

/** The tally for a condition (0 without Rover, 1 with), from facts.ts. */
const tally = (cond: 0 | 1) => {
  const adopted = rumour.conditions[cond].adopted;
  return LISTENERS.map((id) => `${NAMES[id]} ${adopted[id][0]} of ${adopted[id][1]}`).join(", ");
};

const OPTIONS = [
  { value: 0, label: "Without Rover" },
  { value: 1, label: "With Rover" },
] as const;

/*
 * Two quiet pills side by side. The pressed one is filled with a trace of the page's ink; the other is
 * just its words. Each is 44 px tall (40 on a phone, where the example's copy must keep to the top; the
 * pseudo-element still gives a 48 px target).
 */
const PILL =
  "relative inline-flex h-11 items-center rounded-full px-4 font-sans text-[15px] leading-none tracking-[-0.005em] " +
  "whitespace-nowrap select-none cursor-pointer border transition-[background-color,border-color,color] duration-200 " +
  "ease-[var(--ease-out-soft)] motion-reduce:transition-none after:absolute after:inset-x-0 after:inset-y-[-4px] after:content-['']";

export function ConditionToggle() {
  const shown = useControls((c) => c.conditionShown);
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-2 min-[720px]:mt-6">
        {OPTIONS.map((o) => {
          const on = shown === o.value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => setControl("condition", o.value)}
              className={cn(
                PILL,
                on
                  ? "border-line-strong bg-fg/[0.08] text-fg"
                  : "border-transparent bg-transparent text-muted hover:text-fg-2 hover:bg-fg/[0.04]",
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <p className="sr-only" aria-live="polite">
        {tally(shown)}
      </p>
    </>
  );
}
