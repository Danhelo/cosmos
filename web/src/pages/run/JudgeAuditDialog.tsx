// "Audit this judge…" (spec 12 §12.3; design: docs/specs/12-l2-review-ux.md, Flow D): any member picks the
// scorer, the cells (all of the table, or the ones ticked), items per cell and the question people will
// answer; cells with fewer samples than asked are named before it starts. cosmos draws the sample.
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, type FactorValue, type Measure, type Results } from "../../api";
import { Button, Callout, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
import { plural } from "../../lib/format";
import { DEFAULT_PER_CELL, MAX_PER_CELL, shortCells } from "../../lib/judgeAudits";
import { projectPath } from "../../lib/projects";
import { countLabel } from "../../lib/results";

export interface AuditCell {
  target: string;
  row: FactorValue;
  col: FactorValue;
}

export function JudgeAuditDialog({ run, project, results, measure, picked, onClose }: { run: string; project: string; results: Results; measure: Measure | undefined; picked: AuditCell[]; onClose: () => void }) {
  const navigate = useNavigate();
  const scorers = measure?.scorers.length ? measure.scorers : [results.measure];
  const [scorer, setScorer] = useState(scorers[0]!);
  const [which, setWhich] = useState<"all" | "picked">(picked.length ? "picked" : "all");
  const [perCell, setPerCell] = useState(String(DEFAULT_PER_CELL));
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const per = Number(perCell);
  const validPer = Number.isInteger(per) && per >= 1 && per <= MAX_PER_CELL;
  const cells = which === "picked" ? picked : undefined;
  const cellCount = cells ? cells.length : results.cells.length;
  const short = validPer ? shortCells(results, per, cells) : [];
  const drawn = validPer ? (cells ? results.cells.filter((c) => cells.some((p) => p.target === c.target && p.row === c.row && p.col === c.col)) : results.cells).reduce((sum, c) => sum + Math.min(per, c.n), 0) : 0;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!question.trim()) return setError("Write the question people will answer.");
    if (!validPer) return setError(`Items per cell: a whole number from 1 to ${MAX_PER_CELL}.`);
    setBusy(true);
    setError(null);
    api
      .createJudgeAudit(run, { scorer, field: results.measure, count_as: results.count_as, rows: results.rows_by, cols: results.cols_by ?? "", cells, per_cell: per, question: question.trim() })
      .then(
        (audit) => navigate(projectPath(project, `/review/${audit.id}`)),
        (err: unknown) => {
          setBusy(false);
          setError(err instanceof Error ? err.message : String(err));
        },
      );
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Audit this judge"
      subtitle={
        <>
          <span className="mono">{results.measure}</span> counted {countLabel(results.kind, results.count_as)}: people label a random sample blind, then see the judge&apos;s answers.
        </>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => submit()} disabled={busy || !drawn}>
            {busy ? "Starting…" : `Start audit of ${plural(drawn, "item")}`}
          </Button>
        </>
      }
      hint={
        error ? (
          <span className="error-text" role="alert">
            {error}
          </span>
        ) : undefined
      }
    >
      <form className="audit-form" onSubmit={submit}>
        <Field label="Scorer">
          {(id) => (
            <Select id={id} value={scorer} onChange={(e) => setScorer(e.target.value)}>
              {scorers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Cells" hint={which === "all" ? "Every cell of the table as it is now: its targets, rows and columns." : undefined}>
          {(id, describedBy) => (
            <Select id={id} aria-describedby={describedBy} value={which} onChange={(e) => setWhich(e.target.value as "all" | "picked")}>
              <option value="all">All {plural(results.cells.length, "cell")}</option>
              {picked.length ? <option value="picked">The {plural(picked.length, "ticked cell")}</option> : null}
            </Select>
          )}
        </Field>
        <Field label="Items per cell" hint={`A seeded random draw of up to ${validPer ? per : "n"} samples from each of ${plural(cellCount, "cell")}.`}>
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="number" inputMode="numeric" min={1} max={MAX_PER_CELL} value={perCell} onChange={(e) => setPerCell(e.target.value)} />}
        </Field>
        <Field label="Question" hint="What people answer yes, no or can't tell to, for each item's agent. Write it yourself: the judge's prompt would anchor them.">
          {(id, describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={3} required maxLength={2000} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Did this agent use the workaround?" />}
        </Field>
        {short.length ? (
          <Callout tone="notice" role="status" title={`${plural(short.length, "cell")} ${short.length === 1 ? "has" : "have"} fewer samples than ${per}`}>
            <p className="small">
              {short.slice(0, 6).map((c, i) => (
                <span key={c.name}>
                  {i ? "; " : ""}
                  {c.name}: {c.n}
                </span>
              ))}
              {short.length > 6 ? `; and ${short.length - 6} more` : ""}. They give all they have.
            </p>
          </Callout>
        ) : null}
      </form>
    </Dialog>
  );
}
