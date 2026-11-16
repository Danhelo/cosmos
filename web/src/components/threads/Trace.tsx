import { useId } from "react";
import type { MentionReads, Step } from "../../api";
import { localPath } from "../../lib/agents";
import { citation, type Citation } from "../../lib/markdown";
import { clockTime, stepMark, stepNumbers, traceFooter, traceLabel } from "../../lib/trace";
import { CiteChip } from "../CiteChip";
import { cx, DisclosureIcon, Skeleton } from "../ui";

export interface TraceFacts {
  steps: number;
  reads?: MentionReads;
  started_at?: string | null;
  finished_at?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  attempts?: number;
}

/** A step's target: a citation chip that opens it, else its label as text. */
function StepTarget({ step, onCitation }: { step: Step; onCitation?: (c: Citation) => boolean }) {
  const target = step.target;
  if (!target) return null;
  const cited = target.url ? citation(localPath(target.url)) : null;
  return cited ? <CiteChip citation={cited} label={target.label} onCitation={onCitation} /> : <span className="trace-target">{target.label}</span>;
}

/**
 * What an agent read and did (docs/specs/15 §2.6 item 3): a disclosure with a counted label, collapsed by
 * default; open, one row per step (its mark, its label, the target as a chip, its time and tokens at the right)
 * and one line of times and totals. The list scrolls inside the panel. A step that arrived live (`arrived`)
 * rises in once (M14), never on first load. Without `onToggle` (a share link, which cannot read the steps) the
 * counted label stands alone.
 */
export function Trace({
  facts,
  working,
  open,
  onToggle,
  steps,
  error,
  arrived,
  onCitation,
}: {
  facts: TraceFacts;
  working: boolean;
  open: boolean;
  onToggle?: () => void;
  /** null while loading. */
  steps: Step[] | null;
  error?: string;
  arrived: ReadonlySet<string>;
  onCitation?: (c: Citation) => boolean;
}) {
  const listId = useId();
  if (!onToggle)
    return (
      <div className="trace">
        <p className="trace-count num">{traceLabel({ ...facts, working })}</p>
      </div>
    );
  return (
    <div className="trace">
      <button type="button" className="trace-toggle" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={onToggle}>
        <DisclosureIcon />
        <span className="trace-label num">{traceLabel({ ...facts, working })}</span>
      </button>
      {open ? (
        <div id={listId} className="trace-body">
          {error ? (
            <p className="trace-error" role="alert">
              {error}
            </p>
          ) : steps === null ? (
            <Skeleton rows={2} label="Loading the steps" />
          ) : (
            <>
              <ol className="trace-steps">
                {steps.map((step) => {
                  const mark = stepMark(step);
                  const numbers = stepNumbers(step);
                  return (
                    <li key={step.key} className={cx("trace-step", arrived.has(step.key) && "arrive-row")} data-status={step.status}>
                      <span className={cx("trace-mark", `trace-mark-${mark.shape}`)} title={mark.word}>
                        <span className="sr-only">{mark.word}</span>
                      </span>
                      <span className="trace-step-label">
                        {step.label}
                        {step.target ? (
                          <>
                            {" "}
                            <StepTarget step={step} onCitation={onCitation} />
                          </>
                        ) : null}
                        {step.status === "failed" ? <span className="trace-failed"> failed</span> : null}
                      </span>
                      {numbers ? <span className="trace-numbers num">{numbers}</span> : null}
                    </li>
                  );
                })}
              </ol>
              <p className="trace-foot num">{traceFooter(facts, clockTime)}</p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
