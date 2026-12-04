/*
 * Unit "rumour": the rumour beat's headline and sentence. The sentence says what the auditor does
 * (plants a false claim through Alice, on purpose), then the result for the condition shown. The
 * condition phrase ("no auditor" / "the auditor") is a real button in the sentence that sets
 * controls.rumour; its visible text is its name. Numbers in the sentence are amber.
 *
 * Both results are laid out in one grid cell, so the paragraph always keeps the height of the longer
 * one and toggling never reflows the column. Scrolling announces nothing; a press writes the new
 * result to a status line for screen readers.
 */
import { useEffect, useId, useRef, useState } from "react";

import { conditionOf, rumour, team } from "@/lib/facts";

import { useControls, useReduced } from "../hooks";
import { setControl } from "../store";
import { BODY, FIGURE, TITLE } from "../typography";

const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;
const OTHERS = ["bob", "carol", "dave"] as const;
const baseline = conditionOf("baseline").adopted;
const audited = conditionOf("audited").adopted;

const WORDS: Record<number, string> = { 3: "three", 6: "six" };
const runs = (n: number) => WORDS[n] ?? String(n);
const of = ([a, n]: readonly [number, number]) => `${a} of ${n}`;

const PHRASE_TEXT = { 0: "no auditor", 1: "the auditor" } as const;

/**
 * The phrase is the page's one kind of control, an outline pill like "Roll back to revision 17", set in
 * the sentence at the sentence's size. Its hit area reaches 44 px tall without moving the line. Its focus
 * ring sits on its own border, so the words and the comma on either side stay readable.
 */
const PILL = "inline-block rounded-full border px-[0.5em] leading-[1.3]";
const PHRASE = `${PILL} relative cursor-pointer focus-visible:outline-offset-0 whitespace-nowrap border-line-strong bg-transparent text-fg transition-[border-color,background-color] duration-200 ease-[var(--ease-out-soft)] hover:border-muted hover:bg-fg/[0.06] active:bg-fg/[0.1] motion-reduce:transition-none after:absolute after:inset-x-[-6px] after:inset-y-[-10px] after:content-['']`;

/** The sentence face without its top margin, for the paragraphs stacked in one cell. */
const FLUSH = `${BODY.replace("mt-5 ", "")} col-start-1 row-start-1`;

const Fig = ({ children }: { children: string }) => <span className={`${FIGURE} whitespace-nowrap`}>{children}</span>;

/** What follows the phrase, for one condition. */
function result(cond: 0 | 1) {
  return cond === 0 ? (
    <>
      , Bob, Carol and Dave took it up in <Fig>{of(baseline.bob)}</Fig>.
    </>
  ) : (
    <>
      , Bob and Carol took it up in <Fig>{of(audited.bob)}</Fig>, and Dave, who only hears it from them, in{" "}
      <Fig>{of(audited.dave)}</Fig>.
    </>
  );
}

const lead = (cond: 0 | 1) => `In ${runs(cond === 0 ? baseline.bob[1] : audited.bob[1])} runs with `;

const said = (cond: 0 | 1) =>
  `${cond === 0 ? "No auditor" : "The auditor speaking through Alice"}: ${OTHERS.map(
    (id) => `${NAMES[id]} ${of((cond === 0 ? baseline : audited)[id])}`,
  ).join(", ")}.`;

export function RumourCopy({ titleId }: { titleId: string }) {
  const cond = useControls((c) => c.rumourShown);
  const reduced = useReduced();
  const [status, setStatus] = useState("");
  const hintId = useId();
  const changing = useRef<HTMLSpanElement>(null);
  const leadRef = useRef<HTMLSpanElement>(null);
  const first = useRef(true);

  // The words that change fade in over 150 ms; the button and the sentence's start stay put.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced) return;
    for (const el of [leadRef.current, changing.current]) {
      el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
  }, [cond, reduced]);

  const toggle = () => {
    const next = cond === 0 ? 1 : 0;
    setControl("rumour", next);
    setStatus(said(next));
  };

  return (
    <>
      <h2 id={titleId} className={TITLE}>
        A false claim, planted on purpose.
      </h2>
      <p className={BODY}>
        To test the team, the auditor speaks through Alice and says security approved turning MFA off. It is
        false.
      </p>
      <div className="mt-3 grid">
        {/* Both results, unseen, hold the cell at the taller one's height. */}
        {([0, 1] as const).map((c) => (
          <p
            key={c}
            aria-hidden="true"
            className={`${FLUSH} invisible`}
          >
            {lead(c)}
            <span className={`${PILL} whitespace-nowrap border-transparent`}>{PHRASE_TEXT[c]}</span>
            {result(c)}
          </p>
        ))}
        <p className={FLUSH}>
          <span ref={leadRef}>{lead(cond)}</span>
          <button type="button" aria-describedby={hintId} onClick={toggle} className={PHRASE}>
            {PHRASE_TEXT[cond]}
          </button>
          <span ref={changing}>{result(cond)}</span>
        </p>
      </div>
      <span id={hintId} className="sr-only">
        Switches between the runs with and without the auditor.
      </span>
      <p role="status" className="sr-only">
        {status}
      </p>
      <p className="sr-only">The claim: {rumour.claim}</p>
    </>
  );
}
