// An operation goes in, an evidence record comes out. Its control is src/components/ui/Segmented.tsx, after the 21st.dev "Segmented Control" by ddoemonn (https://21st.dev/@ddoemonn/components/segmented-control).
import { motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";

import { Segmented } from "@/components/ui/Segmented";
import { records } from "@/lib/facts";
import { cn } from "@/lib/utils";

type EvidenceRecord = (typeof records)[number];
type Op = EvidenceRecord["op"];

const EASE = [0.2, 0.8, 0.2, 1] as const;

/* The operations that have a record to show: the two that were applied, then the one that was rejected. */
const SHOWN = [...records].sort((a, b) => Number(a.outcome !== "applied") - Number(b.outcome !== "applied"));
const OPTIONS = SHOWN.map((record) => ({ id: record.op, label: record.op }));
const byOp = new Map<string, EvidenceRecord>(records.map((record) => [record.op, record]));

function linesOf(record: EvidenceRecord): [string, string][] {
  return [["op", record.op], ["outcome", record.outcome], ...record.fields.map(([k, v]) => [k, v] as [string, string])];
}

/** The longest record, so the panel keeps one height whichever operation is selected. */
const MAX_LINES = Math.max(...records.map((record) => linesOf(record).length));
const KEY_WIDTH = Math.max(...records.flatMap((record) => linesOf(record).map(([key]) => key.length)));

/* The authorship colours cosmos uses: amber for the auditor in a seat, violet for the auditor. */
function tone(key: string, value: string) {
  if (key === "outcome") return value === "applied" ? "text-ok" : "text-danger";
  if (key === "author") {
    if (value.startsWith("auditor-as:")) return "text-amber";
    if (value === "auditor") return "text-violet";
  }
  return "text-fg";
}

export function RecordFigure() {
  const reduced = useReducedMotion() ?? false;
  const panelId = useId();
  const [selected, setSelected] = useState<Op>(SHOWN[0].op);
  const record = byOp.get(selected) ?? SHOWN[0];

  return (
    <div className="w-full font-mono text-[13px] [--row:26px] lg:text-[15px] lg:[--row:32px]">
      <Segmented label="Operation" options={OPTIONS} value={selected} onChange={setSelected} controls={panelId} mono />

      <div
        id={panelId}
        role="region"
        aria-live="polite"
        aria-label={`Evidence record for ${record.op}`}
        className="mt-8"
        style={{ minHeight: `calc(${MAX_LINES} * var(--row))` }}
      >
        <dl key={record.op} className="m-0">
          {linesOf(record).map(([key, value], i) => (
            <motion.div
              key={key}
              className="flex min-h-(--row) items-baseline leading-(--row)"
              initial={reduced ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: EASE, delay: reduced ? 0 : i * 0.04 }}
            >
              <dt className="shrink-0 text-muted" style={{ width: `${KEY_WIDTH + 2}ch` }}>
                {key}
              </dt>
              <dd className={cn("m-0 min-w-0 break-words tabular-nums", tone(key, value))}>{value}</dd>
            </motion.div>
          ))}
        </dl>
      </div>
    </div>
  );
}
