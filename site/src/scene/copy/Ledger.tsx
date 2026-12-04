/*
 * Unit "fork": the evidence ledger, at the foot of the stage through the record and fork beats. Its
 * three rows are typed as the run makes them, in order, under a top rule that never moves:
 * - override_tool_result, rejected: the rover's stopped attempt in the record beat. No road, no place
 *   on the map (the source gives it no branch).
 * - rollback, the moment the rover's lights go out at branch-0's end.
 * - replace_generation, as branch-1 goes live: the new framing, written as Alice.
 * Applied: op in fg, outcome in amber. Rejected: op and outcome muted and struck through.
 *
 * Once written in a visit to the fork beat a row stays: showing branch-0 again leaves the rollback and
 * replace_generation on the ledger, in muted ink. Rows leave only when scrolling back before their time,
 * untyped in the reverse of how they came. Not a live region: the fork controls announce what the
 * reader did, and scrolling announces nothing.
 */
import { useEffect, useRef, useState } from "react";

import { type EvidenceRecord, type Op, recordOf } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { ledgerBox, REJECTED_AT } from "../beats/fork";
import { useControls, useReduced } from "../hooks";
import { window01 } from "../math";
import { beatAt, FORK_PHASES } from "../story";
import { onFrame } from "../store";

/** The rows in the order the run makes them, with when each is written (story time, rollback progress). */
const ROWS: readonly { op: Op; shown: (s: number, f: number) => boolean }[] = [
  { op: "override_tool_result", shown: (s) => s >= REJECTED_AT },
  { op: "rollback", shown: (_, f) => f > FORK_PHASES.branch0End + 0.004 },
  { op: "replace_generation", shown: (_, f) => f >= FORK_PHASES.replayEnd },
];

/** Which rows the run has written at (s, f), as a bitmask in ROWS order (a primitive, for useControls). */
export function ledgerMask(s: number, f: number) {
  return ROWS.reduce((mask, row, i) => (row.shown(s, f) ? mask | (1 << i) : mask), 0);
}

/** The operations on the ledger at this mask. */
export function ledgerOps(mask: number): Op[] {
  return ROWS.filter((_, i) => mask & (1 << i)).map((row) => row.op);
}

/** Desktop at least 820 px tall: the ledger moves to the copy's side. */
const TALL = [
  "min-[720px]:[@media(min-height:820px)]:left-[max(24px,calc((100vw-1120px)/2+24px))]",
  "min-[720px]:[@media(min-height:820px)]:right-auto",
  "min-[720px]:[@media(min-height:820px)]:w-[min(50vw,600px)]",
].join(" ");

type RowState = "hidden" | "typed" | "kept";

function Row({ record, state, reduced }: { record: EvidenceRecord; state: RowState; reduced: boolean }) {
  const rejected = record.outcome === "rejected";
  const shown = state !== "hidden";
  const quiet = rejected || state === "kept";
  return (
    <li
      aria-hidden={shown ? undefined : true}
      className={cn(
        "grid grid-cols-[22ch_1fr] gap-x-[1ch] border-t py-[7px] min-[720px]:grid-cols-[22ch_9ch_1fr]",
        "transition-[clip-path,border-color] ease-linear motion-reduce:transition-none",
        shown ? "border-line" : "border-transparent",
      )}
      style={{
        clipPath: shown ? "inset(0 0 0 0)" : "inset(0 100% 0 0)",
        // Typed left to right (the rejected row slower, so its outcome lands a beat after the attempt);
        // untyped right to left in 200 ms.
        transitionDuration: reduced ? "0ms" : shown ? (rejected ? "560ms" : "280ms") : "200ms",
        transitionTimingFunction: reduced ? undefined : shown ? "steps(32, end)" : "steps(16, end)",
      }}
    >
      <span className={cn("truncate", rejected && "line-through decoration-1", quiet ? "text-muted" : "text-fg")}>
        {record.op}
      </span>
      <span
        className={cn(
          "transition-colors duration-200 ease-out-soft motion-reduce:transition-none",
          rejected && "line-through decoration-1",
          quiet ? "text-muted" : "text-amber",
        )}
      >
        {record.outcome}
      </span>
      {/* Phone: only the rejected row keeps its fields (its reason), on a second line. */}
      <span
        className={cn(
          "flex flex-wrap gap-x-[2ch] transition-colors duration-200 ease-out-soft motion-reduce:transition-none",
          state === "kept" ? "text-muted" : "text-fg-2",
          rejected ? "max-[719px]:col-span-2" : "max-[719px]:hidden",
        )}
      >
        {record.fields.map(([k, v]) => (
          <span key={k} className="whitespace-nowrap">
            {k} {v}
          </span>
        ))}
      </span>
    </li>
  );
}

export function Ledger() {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const reduced = useReduced();
  const mask = useControls((c) => ledgerMask(c.s, c.forkShown));
  const inFork = useControls((c) => beatAt(c.s).id === "fork");
  // Rows written in this visit to the fork beat, kept (muted) when the reader shows branch-0 again.
  const [written, setWritten] = useState(0);
  useEffect(() => {
    setWritten((w) => (inFork ? w | mask : mask));
  }, [mask, inFork]);

  useEffect(
    () =>
      onFrame(({ s }) => {
        const el = box.current;
        if (!el) return;
        const o = window01(4.75, 7.2, s, 0.2);
        ledgerBox.opacity = o;
        el.style.opacity = o.toFixed(3);
        el.style.visibility = o < 0.01 ? "hidden" : "visible";
      }),
    [],
  );

  // The rows' box (all three, typed or not, so the top rule and the camera's fit never move).
  useEffect(() => {
    const ol = list.current;
    const outer = box.current;
    if (!ol || !outer) return;
    const measure = () => {
      ledgerBox.x = outer.offsetLeft + ol.offsetLeft;
      ledgerBox.y = outer.offsetTop + ol.offsetTop;
      ledgerBox.w = ol.offsetWidth;
      ledgerBox.h = ol.offsetHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ol);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      ledgerBox.opacity = 0;
    };
  }, []);

  return (
    <div
      ref={box}
      className={cn(
        "pointer-events-none absolute bottom-4 left-6 right-6 font-mono text-[12px] leading-[1.5] opacity-0",
        "min-[640px]:text-[13px]",
        "min-[720px]:bottom-[5svh] min-[720px]:left-auto min-[720px]:right-[max(24px,calc((100vw-1120px)/2+24px))] min-[720px]:w-[min(52vw,620px)]",
        // Desktop with room under the copy: the record sits beneath the sentence, in the copy's column
        // line, and the map keeps the whole trunk down to Alice's camp, where the replay starts.
        TALL,
      )}
      style={{ visibility: "hidden" }}
    >
      <ol ref={list} aria-label="Evidence records" className="m-0 list-none p-0">
        {ROWS.map(({ op }, i) => {
          const record = recordOf(op);
          if (!record) return null;
          const state: RowState = mask & (1 << i) ? "typed" : written & (1 << i) ? "kept" : "hidden";
          return <Row key={op} record={record} state={state} reduced={reduced} />;
        })}
      </ol>
    </div>
  );
}
