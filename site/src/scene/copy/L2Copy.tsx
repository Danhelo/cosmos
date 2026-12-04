/*
 * Unit "sky": the L2 sentence. It arrives with the sky, once the camera's tilt is under way
 * (SENTENCE_IN). Each of its six step words lights as the sky above shows that step (beats/sky.ts
 * STEP_AT): the run lifted, other runs laid out, driven, analysed, the run reviewed, the claims
 * checked. Scrolling back unlights them. Then the command, which copies when pressed.
 */
import { useEffect, useRef } from "react";

import { Command } from "@/figures/Command";
import { l2 } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { SENTENCE_IN, stepsLit } from "../beats/sky";
import { useControls, useReduced } from "../hooks";
import { smooth } from "../math";
import { onFrame } from "../store";
import { BODY } from "../typography";

/** The sentence's word for each step, in facts.ts l2.steps order. */
const WORDS = ["hypothesises", "designs", "runs", "analyses", "reviews", "claims"] as const;

export function L2Copy() {
  const reduced = useReduced();
  const lit = useControls((c) => stepsLit(c.s));
  const shown = reduced ? WORDS.length : lit;
  const rest = useRef<HTMLDivElement>(null);

  // The sentence and the command hold back until the sky has begun to show, written per frame.
  useEffect(() => {
    const el = rest.current;
    if (!el) return;
    if (reduced) {
      el.style.opacity = "";
      el.style.translate = "";
      return;
    }
    return onFrame(({ s }) => {
      const o = smooth(SENTENCE_IN[0], SENTENCE_IN[1], s);
      el.style.opacity = o.toFixed(3);
      el.style.translate = `0 ${((1 - o) * 14).toFixed(1)}px`;
    });
  }, [reduced]);

  const word = (i: number) => (
    <span
      className={cn(
        "transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
        i >= shown ? "text-fg-2" : i === WORDS.length - 1 ? "text-amber" : "text-fg",
      )}
    >
      {WORDS[i]}
    </span>
  );

  return (
    <div ref={rest}>
      <p className={BODY}>
        L2 {word(0)}, {word(1)}, {word(2)}, {word(3)} and {word(4)}, then checks its {word(5)} against the logs.
      </p>
      <ol className="sr-only">
        {l2.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {/* On a desktop the command may run past the prose column into the sky, so it stays on one line. */}
      <div className="mt-8 min-[720px]:w-max min-[720px]:max-w-[min(64ch,90vw)]">
        <Command text={l2.command} />
      </div>
    </div>
  );
}
