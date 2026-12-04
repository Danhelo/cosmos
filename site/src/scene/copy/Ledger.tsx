/*
 * Unit "fork": the evidence ledger, a logbook kept through the record and fork beats, and the map's key
 * of the thirteen operations beside it.
 *
 * The ledger's lines are typed as the run makes them, in order, and are not there at all before:
 * - override_tool_result, rejected: the rover's refused turn in the record beat. No road, no place on
 *   the map (the source gives it no branch).
 * - rollback, applied: the moment the rover's lights go out at branch-0's end.
 * - replace_generation, applied: as branch-1 goes live, the new framing written as Alice.
 * Each line is the op name in mono and its record as a short sentence: applied in amber, rejected in
 * muted. A rejected record is a whole record, so nothing is struck through. The ledger is exactly what
 * the run has written up to the point shown, so a line goes when the run is taken back before it.
 *
 * Desktop: under the rollback button, on the copy column's left edge. Phone: at the foot of the stage,
 * under the map. Not a live region: the fork controls announce what the reader did.
 *
 * The key (desktop only, aria-hidden: RecordCopy's OpsList reads the same names in the record beat) sits
 * in the map's lower right like a survey sheet's legend. An operation lights in fg in the frame its
 * line is typed on the ledger, the frame the rover is refused or the rollback happens.
 */
import { type ReactNode, useEffect, useRef } from "react";

import { branchOf, type EvidenceRecord, type Op, ops, recordOf } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { ledgerBox, REJECTED_AT } from "../beats/fork";
import { useControls, useReduced } from "../hooks";
import { window01 } from "../math";
import { FORK_PHASES } from "../story";
import { onFrame } from "../store";
import { forkAnchor } from "./ForkControls";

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

/** Story time the ledger and the key are shown over (record beat into the fork beat), with its fades. */
const SHOWN = [4.75, 7.2] as const;

const Lit = ({ children }: { children: ReactNode }) => <span className="whitespace-nowrap font-mono text-[0.9em] text-fg">{children}</span>;

/** A record as one short sentence, from its fields in facts.ts. */
function sentence(record: EvidenceRecord): ReactNode {
  const field = (k: string) => record.fields.find(([key]) => key === k)?.[1];
  if (record.outcome === "rejected") {
    return (
      <>
        <span className="text-muted">rejected</span>, {field("reason")}
      </>
    );
  }
  const applied = <span className="text-amber">applied</span>;
  if (record.op === "rollback") {
    return (
      <>
        {applied}, <Lit>{field("branch")}</Lit> back to <span className="whitespace-nowrap">revision {field("to_revision")}</span>
      </>
    );
  }
  // A phone's map is too small to letter branch-1's road, so its framing is written here instead, in the
  // map's own italic: the line it was written as.
  const framing = branchOf("branch-1").framing;
  return (
    <>
      {applied} on <Lit>{field("branch")}</Lit>, as <Lit>{field("author")}</Lit>
      <span className="min-[720px]:hidden">
        : <span className="font-serif italic text-[1.12em] leading-none text-fg">{framing}</span>
      </span>
    </>
  );
}

/**
 * One line. Unwritten lines hold their place invisibly (so the top rule and the camera's fit never
 * move) and are out of the accessibility tree; a line is typed left to right as it is written.
 */
function Row({ record, written, reduced }: { record: EvidenceRecord; written: boolean; reduced: boolean }) {
  const el = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!written || reduced || !el.current?.animate) return;
    const typing = el.current.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], {
      duration: record.outcome === "rejected" ? 420 : 320,
      easing: "steps(28, end)",
    });
    return () => typing.cancel();
  }, [written, reduced, record.outcome]);
  return (
    <li
      ref={el}
      aria-hidden={written ? undefined : true}
      className={cn(
        // Phone: the op, then its sentence on the same line when it fits. Desktop: two aligned columns.
        "flex flex-wrap items-baseline gap-x-3 border-t border-line py-[6px]",
        "min-[720px]:grid min-[720px]:grid-cols-[10.5rem_1fr] min-[720px]:gap-x-4 min-[720px]:py-[7px]",
        !written && "invisible",
      )}
    >
      <span className="font-mono text-[12px] leading-[1.6] text-fg-2 min-[640px]:text-[13px]">{record.op}</span>
      <span className="text-[14px] leading-[1.5] text-fg-2 min-[640px]:text-[15px] min-[720px]:leading-[1.45]">
        {sentence(record)}
      </span>
    </li>
  );
}

/** Offset of `el` from `stop` (an ancestor), by offsetTop/Left: transforms (the copy's rise) ignored. */
function offsetWithin(el: HTMLElement, stop: Element | null) {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== stop) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { x, y };
}

export function Ledger() {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const key = useRef<HTMLUListElement>(null);
  const reduced = useReduced();
  const mask = useControls((c) => ledgerMask(c.s, c.forkShown));
  const lit = ledgerOps(mask);

  useEffect(
    () =>
      onFrame(({ s }) => {
        const o = window01(SHOWN[0], SHOWN[1], s, 0.2);
        for (const el of [box.current, key.current]) {
          if (!el) continue;
          el.style.opacity = o.toFixed(3);
          el.style.visibility = o < 0.01 ? "hidden" : "visible";
        }
        ledgerBox.opacity = o;
      }),
    [],
  );

  // Desktop: under the rollback button, on the copy column's edge. Phone: CSS keeps it at the foot.
  useEffect(() => {
    const ol = list.current;
    const outer = box.current;
    if (!ol || !outer) return;
    const measure = () => {
      const anchor = forkAnchor.el;
      const wide = window.innerWidth >= 720;
      if (wide && anchor) {
        const at = offsetWithin(anchor, outer.offsetParent);
        outer.style.left = `${at.x}px`;
        outer.style.top = `${at.y + anchor.offsetHeight + 28}px`;
      } else {
        outer.style.left = "";
        outer.style.top = "";
      }
      ledgerBox.x = outer.offsetLeft + ol.offsetLeft;
      ledgerBox.y = outer.offsetTop + ol.offsetTop;
      ledgerBox.w = ol.offsetWidth;
      ledgerBox.h = ol.offsetHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ol);
    const article = forkAnchor.el?.closest("article");
    if (article) ro.observe(article);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      ledgerBox.opacity = 0;
    };
  }, []);

  return (
    <>
      <div
        ref={box}
        className={cn(
          "pointer-events-none absolute bottom-4 left-6 right-6 opacity-0",
          "min-[720px]:bottom-auto min-[720px]:right-auto min-[720px]:w-[min(31rem,42vw)]",
        )}
        style={{ visibility: "hidden" }}
      >
        <ol ref={list} aria-label="Evidence records" className="m-0 min-h-px list-none p-0">
          {ROWS.map(({ op }, i) => {
            const record = recordOf(op);
            if (!record) return null;
            return <Row key={op} record={record} written={(mask & (1 << i)) !== 0} reduced={reduced} />;
          })}
        </ol>
      </div>
      <ul
        ref={key}
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute bottom-[6svh] right-[max(24px,calc((100vw-1120px)/2-120px))] m-0 hidden list-none",
          "border-t border-line p-0 pt-2 font-mono text-[12px] leading-[1.65] opacity-0 lg:block",
        )}
        style={{ visibility: "hidden" }}
      >
        {ops.map((op) => (
          <li
            key={op}
            className={cn(
              "transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
              lit.includes(op) ? "text-fg" : "text-muted",
            )}
          >
            {op}
          </li>
        ))}
      </ul>
    </>
  );
}
