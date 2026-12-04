// The run page's Results tab (spec 11 §11.4; design: docs/specs/12-l2-review-ux.md, Flow C): k of n per
// cell of two factors for each target, shaded by k/n, each count a link to its samples; two ticked cells of
// one target get Fisher's exact test, and the checks picked into a family their Holm-adjusted p. Every
// check is logged on the run, and the header says how many were tried. The judge line says how far the
// measure's scorer has been audited against people's blind labels (spec 12 §12.3), and "Audit this judge…"
// (or "Audit these cells…" on the pick bar) starts an audit. A share link reads the table only.
import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, ApiError, type CellComparison, type HolmResult, type ResultCheck, type Results, type ResultValue, type RunDetail } from "../../api";
import { Async, ErrorBox } from "../../components/States";
import { ScopedLink } from "../../components/ScopedLink";
import { Badge, Button, Checkbox, cx, EmptyState, FilterBar, FilterChip, Select, usePhone } from "../../components/ui";
import { useAsync, useReader, useShare } from "../../hooks";
import { plural } from "../../lib/format";
import { auditFor, auditLine } from "../../lib/judgeAudits";
import { usePaletteActions } from "../../lib/palette";
import { projectPath } from "../../lib/projects";
import { JudgeAuditDialog, type AuditCell } from "./JudgeAuditDialog";
import { apiQuery, cellName, cellOf, cellSamplesQuery, countLabel, countOptions, decodePick, encodePick, formatP, levelLabel, pickRef, rateStep, readResultsQuery, RESULT_KEYS, type CellPick, type ResultsQuery } from "../../lib/results";

/** URL keys of the table; changing one clears the picks. */
const TABLE_KEYS: readonly string[] = RESULT_KEYS;

export function ResultsTab({ run, onLanded }: { run: RunDetail; /** Told whether the table (or its error) is in. */ onLanded?: (landed: boolean) => void }) {
  const share = useShare();
  const reader = useReader();
  const [params, setParams] = useSearchParams();
  const query = readResultsQuery(params);
  const key = TABLE_KEYS.map((k) => params.get(k) ?? "\u0000").join("|");
  const state = useAsync(() => reader.results(run.slug, apiQuery(query)), [run.slug, reader, key], { keepPrevious: true });
  const landed = Boolean(state.data || state.error);
  useEffect(() => {
    onLanded?.(landed);
    return () => onLanded?.(false);
  }, [landed, onLanded]);
  const update = (changes: Record<string, string | null>, keepPicks = false) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null) out.delete(k);
          else out.set(k, v);
        }
        if (!keepPicks) for (const k of ["a", "b"]) out.delete(k);
        return out;
      },
      { replace: true },
    );
  const measureRef = useRef<HTMLSelectElement>(null);
  const failed = state.error instanceof ApiError && state.error.status === 422;
  useEffect(() => {
    if (failed) measureRef.current?.focus();
  }, [failed]);
  const measures = run.measures ?? [];
  return (
    <div className="results">
      {failed || !state.data ? (
        <Pickers run={run} query={query} results={null} update={update} measureRef={measureRef} />
      ) : null}
      {failed ? (
        <EmptyState
          drawing="nomatch"
          title="This measure has no values in this run"
          action={
            <Button variant="secondary" size="sm" onClick={() => update(Object.fromEntries(TABLE_KEYS.map((k) => [k, null])))}>
              Show the default measure
            </Button>
          }
        >
          {state.error?.message}. Pick another measure{measures.length ? `: ${measures.map((m) => m.key).join(", ")}` : ""}.
        </EmptyState>
      ) : state.error ? (
        <ErrorBox error={state.error} onRetry={state.reload} title="Couldn't load the results." />
      ) : (
        <Async state={state} rows={6}>
          {(results) => <ResultsBody run={run} results={results} query={query} update={update} measureRef={measureRef} readOnly={share !== null} />}
        </Async>
      )}
    </div>
  );
}

type Update = (changes: Record<string, string | null>, keepPicks?: boolean) => void;

function Pickers({ run, query, results, update, measureRef }: { run: RunDetail; query: ResultsQuery; results: Results | null; update: Update; measureRef: RefObject<HTMLSelectElement> }) {
  const share = useShare();
  const phone = usePhone();
  const measures = run.measures ?? [];
  const measure = results?.measure ?? query.measure ?? measures[0]?.key ?? "";
  const kind = results?.kind ?? measures.find((m) => m.key === measure)?.kind ?? "number";
  // the values the samples take, for the count rules (a share link has no samples list: the defaults only)
  const values = useAsync<ResultValue[]>(
    () => (share || !measure ? Promise.resolve([]) : api.runSamples(run.slug, { values: measure, limit: 500 }).then((page) => page.items.flatMap((s) => Object.values(s.agent_values ?? {})))),
    [run.slug, measure, share],
  );
  const factors = results?.factors ?? [];
  const counts = countOptions(kind, results?.count_as ?? query.count_as ?? "", values.data ?? []);
  const targets = results?.agents ?? [];
  const shown = new Set(results?.targets ?? []);
  const toggleTarget = (name: string) => {
    const next = shown.has(name) ? [...shown].filter((t) => t !== name) : [...shown, name];
    update({ targets: next.length ? targets.map((t) => t.name).filter((t) => next.includes(t)).join(",") : null });
  };
  const controls = (
    <>
      <Select ref={measureRef} aria-label="Measure" value={measure} onChange={(e) => update({ measure: e.target.value, count_as: null })}>
        {measures.map((m) => (
          <option key={m.key} value={m.key}>
            {m.key}
          </option>
        ))}
      </Select>
      <Select aria-label="Count as" value={results?.count_as ?? query.count_as ?? ""} onChange={(e) => update({ count_as: e.target.value })} disabled={!results}>
        {counts.map((o) => (
          <option key={o.value} value={o.value}>
            Count {o.label}
          </option>
        ))}
      </Select>
      <Select aria-label="Rows" value={results?.rows_by ?? ""} onChange={(e) => update({ rows: e.target.value })} disabled={!factors.length}>
        {factors.map((f) => (
          <option key={f.key} value={f.key}>
            Rows: {f.label}
          </option>
        ))}
      </Select>
      <Select aria-label="Columns" value={results ? (results.cols_by ?? "") : ""} onChange={(e) => update({ cols: e.target.value })} disabled={!factors.length}>
        <option value="">Columns: none</option>
        {factors
          .filter((f) => f.key !== results?.rows_by)
          .map((f) => (
            <option key={f.key} value={f.key}>
              Columns: {f.label}
            </option>
          ))}
      </Select>
      {phone && targets.length > 1 ? (
        <Select aria-label="Targets" value={shown.size === 1 ? [...shown][0] : ""} onChange={(e) => update({ targets: e.target.value || null })}>
          <option value="">All targets</option>
          {targets.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}
              {t.seat ? " (seat)" : ""}
            </option>
          ))}
        </Select>
      ) : null}
    </>
  );
  return (
    <>
      <FilterBar label="Results" controls={controls} count={TABLE_KEYS.filter((k) => k in query && query[k as keyof ResultsQuery] !== undefined).length} />
      {!phone && targets.length > 1 ? (
        <div className="results-targets" role="group" aria-label="Targets">
          <span className="small muted">Targets</span>
          {targets.map((t) => (
            <FilterChip key={t.name} active={shown.has(t.name)} onClick={() => toggleTarget(t.name)}>
              {t.name}
              {t.seat ? " (seat)" : ""}
            </FilterChip>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ResultsBody({ run, results, query, update, measureRef, readOnly }: { run: RunDetail; results: Results; query: ResultsQuery; update: Update; measureRef: RefObject<HTMLSelectElement>; readOnly: boolean }) {
  const [params] = useSearchParams();
  const a = decodePick(params.get("a"));
  const b = decodePick(params.get("b"));
  const [checks, setChecks] = useState(results.checks);
  useEffect(() => setChecks(results.checks), [results.checks]);
  const [comparison, setComparison] = useState<{ key: string; result?: CellComparison; error?: string; busy?: boolean } | null>(null);
  const [family, setFamily] = useState<ResultCheck[]>([]);
  const pairKey = a && b ? `${encodePick(a)}|${encodePick(b)}|${results.measure}|${results.count_as}` : "";
  const runCompare = (first: CellPick, second: CellPick) => {
    const refA = pickRef(results, first);
    const refB = pickRef(results, second);
    if (!refA || !refB) return;
    const k = `${encodePick(first)}|${encodePick(second)}|${results.measure}|${results.count_as}`;
    setComparison({ key: k, busy: true });
    api
      .compareCells(run.slug, { measure: results.measure, count_as: results.count_as, rows: results.rows_by, cols: results.cols_by ?? "", target: first.target, a: refA, b: refB })
      .then(
        (result) => {
          setComparison({ key: k, result });
          setChecks(result.checks);
        },
        (error: unknown) => setComparison({ key: k, error: error instanceof Error ? error.message : String(error) }),
      );
  };
  const tick = (pick: CellPick) => {
    const same = (p: CellPick | null) => p !== null && encodePick(p) === encodePick(pick);
    let next: [CellPick | null, CellPick | null];
    if (same(a)) next = [b, null];
    else if (same(b)) next = [a, null];
    else if (!a || a.target !== pick.target) next = [pick, null];
    else next = [a, pick];
    update({ a: next[0] ? encodePick(next[0]) : null, b: next[1] ? encodePick(next[1]) : null }, true);
    if (next[0] && next[1]) runCompare(next[0], next[1]);
  };
  const clear = () => update({ a: null, b: null }, true);
  const current = comparison && comparison.key === pairKey ? comparison : null;
  const addToFamily = () => {
    const result = current?.result;
    if (!result || !a || !b || family.some((c) => c.id === result.check_id)) return;
    const refA = pickRef(results, a)!;
    const refB = pickRef(results, b)!;
    const side = (ref: typeof refA) => ({ ...ref, rows: results.rows_by, cols: results.cols_by, row_label: levelLabel(results.rows, ref.row), col_label: levelLabel(results.cols, ref.col), count_as: results.count_as });
    setFamily((f) => [
      ...f,
      { id: result.check_id, measure: results.measure, target: a.target, count_as: results.count_as, a: side(refA), b: side(refB), k_a: result.k_a, n_a: result.n_a, k_b: result.k_b, n_b: result.n_b, p: result.p, label: "lead", author: null, created_at: new Date().toISOString() },
    ]);
    clear();
  };
  const measure = (run.measures ?? []).find((m) => m.key === results.measure);
  const noValues = results.cells.every((c) => c.n === 0 && c.incomplete === 0);
  // the run's judge audits (members only: a share link reaches none)
  const audits = useAsync(() => (readOnly ? Promise.resolve({ items: [] }) : api.runJudgeAudits(run.slug)), [run.slug, readOnly]);
  const audit = auditFor(audits.data?.items ?? [], results.measure, results.count_as);
  const [auditing, setAuditing] = useState<AuditCell[] | null>(null);
  // the palette's counterpart of "Audit this judge…", while the judge line offers it (spec 17)
  usePaletteActions(readOnly || noValues ? [] : [{ id: "run.audit-judge", label: "Audit this judge", icon: "check", run: () => setAuditing([]) }]);
  const pickedCells = [a, b].flatMap((p) => {
    const ref = p ? pickRef(results, p) : null;
    return p && ref ? [{ target: p.target, ...ref }] : [];
  });
  return (
    <>
      <Pickers run={run} query={query} results={results} update={update} measureRef={measureRef} />
      <div className="results-meta small">
        {checks !== null ? (
          <span className="num">
            {plural(checks, "check")} tried on this run{" "}
            <Badge variant="outline" size="sm" title="A chance check someone tried, not a finding the study set out to test">
              lead
            </Badge>
          </span>
        ) : null}
        <span className="results-judge">
          <span className="results-judge-line">
            <span className="mono">{measure?.scorers[0] ?? results.measure}</span>
            {readOnly ? null : audit ? (
              <>
                {" · "}
                <ScopedLink to={projectPath(run.project, `/review/${audit.id}`)} className="num" title={`${audit.results.agree} of ${audit.results.n} labels agree with the judge`}>
                  {auditLine(audit.results)}
                </ScopedLink>
                {audit.results.small_n ? (
                  <Badge tone="notice" size="sm" title="Fewer than 20 labels: agreement and κ can move a lot">
                    small n
                  </Badge>
                ) : null}
              </>
            ) : (
              // held, unseen, while the audits load: "not audited" only once they say so
              <span className={cx("muted", !audits.data && !audits.error && "results-judge-held")} aria-hidden={!audits.data && !audits.error ? true : undefined}>
                {" "}
                · not audited
              </span>
            )}
          </span>
          {!readOnly && !noValues ? (
            <Button size="sm" variant="ghost" onClick={() => setAuditing([])}>
              Audit this judge…
            </Button>
          ) : null}
        </span>
      </div>
      {noValues || !results.targets.length ? (
        <EmptyState drawing="nomatch" title={results.targets.length ? "No values for this measure" : "No targets picked"}>
          {results.targets.length ? "Pick another measure." : "Pick at least one target."}
        </EmptyState>
      ) : (
        <ResultsTable run={run} results={results} a={a} b={b} onTick={readOnly ? undefined : tick} />
      )}
      {!readOnly && (a || b) ? <PickBar results={results} a={a} b={b} state={current} onRun={() => a && b && runCompare(a, b)} onAdd={addToFamily} onClear={clear} onAudit={() => setAuditing(pickedCells)} /> : null}
      {auditing ? <JudgeAuditDialog run={run.slug} project={run.project} results={results} measure={measure} picked={auditing} onClose={() => setAuditing(null)} /> : null}
      {!readOnly && family.length ? <Family run={run} family={family} onRemove={(id) => setFamily((f) => f.filter((c) => c.id !== id))} /> : null}
    </>
  );
}

function ResultsTable({ run, results, a, b, onTick }: { run: RunDetail; results: Results; a: CellPick | null; b: CellPick | null; onTick?: (pick: CellPick) => void }) {
  const picked = (p: CellPick) => [a, b].some((x) => x && encodePick(x) === encodePick(p));
  const single = results.cols_by === null;
  return (
    <div className="results-scroll">
      <table className="table table-stack results-table">
        <caption className="sr-only">
          {results.measure} counted as {countLabel(results.kind, results.count_as)}: k of n samples per cell, for each target
        </caption>
        <thead>
          <tr>
            <th scope="col" rowSpan={single ? 1 : 2}>
              {results.factors.find((f) => f.key === results.rows_by)?.label ?? ""}
            </th>
            {results.targets.map((t) => (
              <th key={t} scope="colgroup" colSpan={results.cols.length} className="results-target">
                {t}
              </th>
            ))}
          </tr>
          {single ? null : (
            <tr>
              {results.targets.flatMap((t) =>
                results.cols.map((c) => (
                  <th key={`${t}-${String(c.value)}`} scope="col" className="num">
                    {c.label}
                  </th>
                )),
              )}
            </tr>
          )}
        </thead>
        <tbody>
          {results.rows.map((r, ri) => (
            <tr key={String(r.value)}>
              <th scope="row" className="results-row">
                {r.label}
              </th>
              {results.targets.flatMap((t) =>
                results.cols.map((c, ci) => {
                  const cell = cellOf(results, t, { row: r.value, col: c.value });
                  const pick = { target: t, row: ri, col: ci };
                  const name = `${t}, ${cellName(results, { row: r.value, col: c.value })}`;
                  const step = cell ? rateStep(cell.k, cell.n) : null;
                  const search = cell ? new URLSearchParams(cellSamplesQuery(run.samples, cell.sample_ids)).toString() : "";
                  return (
                    <td key={`${t}-${String(c.value)}`} className={`num results-cell${step === null ? "" : ` rate-${step}`}`} data-label={single ? t : `${t} · ${c.label}`}>
                      {cell && cell.n ? (
                        <Link to={{ search }} className="results-count" title={`The ${plural(cell.n, "sample")} of ${name}`}>
                          {cell.k}/{cell.n}
                        </Link>
                      ) : (
                        <span className="results-count" title="no samples">
                          –
                        </span>
                      )}
                      {onTick ? (
                        <Checkbox
                          className="results-pick"
                          checked={picked(pick)}
                          disabled={!cell?.n}
                          onChange={() => onTick(pick)}
                          label={<span className="sr-only">{cell?.n ? `Select ${name} for comparison` : `${name}: no samples`}</span>}
                        />
                      ) : null}
                      {cell?.incomplete ? <span className="small results-incomplete">+{cell.incomplete} incomplete</span> : null}
                    </td>
                  );
                }),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PickBar({ results, a, b, state, onRun, onAdd, onClear, onAudit }: { results: Results; a: CellPick | null; b: CellPick | null; state: { result?: CellComparison; error?: string; busy?: boolean } | null; onRun: () => void; onAdd: () => void; onClear: () => void; onAudit: () => void }) {
  const refA = a ? pickRef(results, a) : null;
  const refB = b ? pickRef(results, b) : null;
  const first = refA ? cellName(results, refA) : "";
  const result = state?.result;
  return (
    <div className="results-pickbar" role="region" aria-label="Compare two cells">
      <p className="results-pickbar-text num">
        {!b || !refB ? (
          <>
            <strong>{a?.target}</strong>, {first}: tick a second cell of {a?.target} to compare.
          </>
        ) : result ? (
          <>
            <strong>{a!.target}</strong>, {first} vs {cellName(results, refB)}: {result.k_a}/{result.n_a} vs {result.k_b}/{result.n_b} · Fisher p {formatP(result.p)} · smallest {first} for p&lt;.05:{" "}
            {result.smallest_k_a === null ? "none" : `${result.smallest_k_a}/${result.n_a}`}
          </>
        ) : state?.busy ? (
          "Checking…"
        ) : (
          <>
            <strong>{a!.target}</strong>, {first} vs {cellName(results, refB)}
          </>
        )}
      </p>
      {state?.error ? (
        <p className="small field-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <div className="results-pickbar-actions">
        {b && !result && !state?.busy ? (
          <Button size="sm" onClick={onRun}>
            Check
          </Button>
        ) : null}
        {result ? (
          <Button size="sm" variant="secondary" onClick={onAdd}>
            Add to family
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onAudit}>
          Audit {b ? "these cells" : "this cell"}…
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      </div>
    </div>
  );
}

function Family({ run, family, onRemove }: { run: RunDetail; family: ResultCheck[]; onRemove: (id: number) => void }) {
  const ids = family.map((c) => c.id);
  const holm = useAsync<HolmResult>(() => api.holm(run.slug, ids), [run.slug, ids.join(",")]);
  const adjusted = new Map((holm.data?.items ?? []).map((i) => [i.check_id, i.p_holm]));
  return (
    <section className="results-family" aria-label="Family of checks">
      <h3 className="results-family-title">Family ({plural(family.length, "check")})</h3>
      {holm.error ? <ErrorBox error={holm.error} onRetry={holm.reload} title="Couldn't adjust the family." /> : null}
      <table className="table table-stack">
        <thead>
          <tr>
            <th scope="col">Target</th>
            <th scope="col">Cells</th>
            <th scope="col" className="num">
              Counts
            </th>
            <th scope="col" className="num">
              p
            </th>
            <th scope="col" className="num">
              Holm p
            </th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {family.map((c) => (
            <tr key={c.id}>
              <td data-label="Target">{c.target}</td>
              <td data-label="Cells">
                {[c.a.row_label, c.a.cols ? c.a.col_label : null].filter(Boolean).join(" · ")} vs {[c.b.row_label, c.b.cols ? c.b.col_label : null].filter(Boolean).join(" · ")}
              </td>
              <td data-label="Counts" className="num">
                {c.k_a}/{c.n_a} vs {c.k_b}/{c.n_b}
              </td>
              <td data-label="p" className="num">
                {formatP(c.p)}
              </td>
              <td data-label="Holm p" className="num">
                {adjusted.has(c.id) ? formatP(adjusted.get(c.id)!) : "…"}
              </td>
              <td>
                <Button size="sm" variant="ghost" onClick={() => onRemove(c.id)} aria-label={`Remove ${c.target}'s check from the family`}>
                  Remove
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
