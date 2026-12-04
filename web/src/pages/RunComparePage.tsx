import { Fragment, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type CompareCell, type Comparison, type Regression, type RunSummary, type SampleCounts } from "../api";
import { DebouncedInput } from "../components/DebouncedInput";
import { HealthBadge, HealthCounts, HealthIcon } from "../components/Health";
import { StarStrip } from "../components/Stars";
import { Async } from "../components/States";
import { ButtonLink, Callout, cx, EmptyState, PageHeader, useArrival } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { plural, timeAgo, truncate } from "../lib/format";
import {
  cellChanged,
  cellHref,
  cellKey,
  comparisonTitle,
  CONCLUSION_LABEL,
  conclusionLevel,
  deltaTone,
  formatDelta,
  formatValue,
  metricGroup,
  metricLabel,
  regressionsByCell,
  relativeChange,
  ruleText,
  runRef,
  visibleRows,
} from "../lib/health";
import { projectName } from "../lib/projects";
import { compareHref } from "../lib/links";
import { breakable } from "../lib/wrap";
import { RunNotFound, runCrumbs } from "./RunPage";

/** A metric's label that wraps after a `.`, `_` or `-` (orbit_audit. / interventions_applied), never mid-word. */
function metricName(metric: string) {
  const parts = metricLabel(metric).split(".");
  return parts.map((part, i) => (
    <Fragment key={i}>
      {breakable(part)}
      {i < parts.length - 1 ? (
        <>
          .<wbr />
        </>
      ) : null}
    </Fragment>
  ));
}

function runTitle(run: RunSummary) {
  return run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>;
}

/** One side of the comparison: which run, where it comes from, and its samples as a strip of stars. */
function RunCard({ run, side, auto }: { run: RunSummary | null; side: "base" | "head"; auto?: boolean }) {
  if (!run) {
    return (
      <div className="versus-card versus-empty">
        <p className="versus-role">Base</p>
        <p className="versus-name">No baseline</p>
        <p className="small muted">
          {auto ? "No earlier ready run on the default branch shares a scenario and condition with this run (and its name, when it has one). Pick a run above." : "Pick a run above."}
        </p>
      </div>
    );
  }
  return (
    <div className={`versus-card versus-${side}`}>
      <p className="versus-role">
        {side === "base" ? "Base" : "Head"}
        {side === "base" && auto ? <span className="versus-auto">picked automatically</span> : null}
      </p>
      <p className="versus-name">
        <Link to={`/runs/${run.slug}`}>{runTitle(run)}</Link>
      </p>
      <p className="versus-ref small">
        <span className="mono">{runRef(run)}</span>
        {run.pr ? <span> · PR #{run.pr}</span> : null}
        <span className="muted" title={run.created_at}>
          {" "}
          · {timeAgo(run.created_at)}
        </span>
      </p>
      {run.health ? (
        <div className="versus-health">
          <HealthBadge level={run.health.level} />
          <StarStrip counts={run.health.samples} level={run.health.level} total />
          <HealthCounts counts={run.health.samples} />
        </div>
      ) : null}
    </div>
  );
}

function Verdict({ cmp }: { cmp: Comparison }) {
  // no baseline is information, not a health level: the kit's info callout
  if (!cmp.base)
    return (
      <Callout tone="info" role="status" title={comparisonTitle(cmp)} className="verdict verdict-none">
        <p className="verdict-sub small">Without a baseline the table shows the head run&apos;s values only.</p>
      </Callout>
    );
  const level = conclusionLevel(cmp.conclusion);
  const fails = cmp.regressions.filter((r) => r.level === "fail").length;
  const notices = cmp.regressions.length - fails;
  const cells = cmp.rows.length;
  const changed = cmp.rows.reduce((n, row) => n + row.cells.filter(cellChanged).length, 0);
  return (
    <div className={`verdict verdict-${level}`} role="status">
      <HealthIcon level={level} size={16} />
      <span className="verdict-word">{CONCLUSION_LABEL[cmp.conclusion]}</span>
      <div>
        <p className="verdict-title">{comparisonTitle(cmp)}</p>
        <p className="verdict-sub small">
          {cmp.regressions.length
            ? [fails ? `${fails} fail` : "", notices ? plural(notices, "warning") : ""].filter(Boolean).join(" · ") + ` · ${plural(changed, "value")} changed in ${plural(cells, "cell")}`
            : `No rule fired · ${plural(changed, "value")} changed in ${plural(cells, "cell")}`}
        </p>
      </div>
    </div>
  );
}

function Delta({ cell, fired }: { cell: CompareCell; fired?: Regression[] }) {
  if (cell.delta === null) return <span className="muted">–</span>;
  if (Math.abs(cell.delta) < 1e-9) return <span className="muted">±0</span>;
  const tone = deltaTone(cell, fired);
  const relative = cell.metric === "dirty_rate" || cell.metric === "samples" ? null : relativeChange(cell.base, cell.head);
  const arrow = cell.delta > 1e-9 ? "▲" : cell.delta < -1e-9 ? "▼" : "";
  return (
    <span className={`delta delta-${tone}`}>
      {arrow ? (
        <span className="delta-arrow" aria-hidden="true">
          {arrow}
        </span>
      ) : null}
      {formatDelta(cell.metric, cell.delta)}
      {relative ? <span className="delta-rel">{relative}</span> : null}
    </span>
  );
}

/**
 * Where a cell's samples are: each run's grid narrowed to the cell ("Head samples ›", "Base samples ›"), and two
 * of its transcripts side by side (the row's `pair`: the same sample and epoch on each side when there is one).
 */
function CellLinks({ cmp, scenario, condition, n }: { cmp: Comparison; scenario: string; condition: string; n: SampleCounts }) {
  const pair = cmp.rows.find((r) => r.scenario === scenario && r.condition === condition)?.pair;
  const where = `${scenario} / ${condition}`;
  return (
    <span className="cell-links">
      {n.head ? (
        <Link to={cellHref(cmp.head.slug, scenario, condition)} title={`The head run's samples in ${where}`}>
          Head samples ›
        </Link>
      ) : null}
      {cmp.base && n.base ? (
        <Link to={cellHref(cmp.base.slug, scenario, condition)} title={`The base run's samples in ${where}`}>
          Base samples ›
        </Link>
      ) : null}
      {pair ? (
        <Link to={compareHref(String(pair.base), String(pair.head))} title={`A base and a head transcript of ${where}, side by side`}>
          Compare transcripts ›
        </Link>
      ) : null}
    </span>
  );
}

function RegressionList({ cmp }: { cmp: Comparison }) {
  const regressions = cmp.regressions;
  // a cell's links once: on its first (worst) card; the Cells table leaves them out for a cell with a card
  const seen = new Set<string>();
  const linked = regressions.map((r) => {
    const key = `${r.scenario}\u0000${r.condition}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <section className="panel" aria-labelledby="regressions-heading">
      <h2 id="regressions-heading" className="panel-title">
        Regressions <span className="muted small">{plural(regressions.length, "rule")} fired, worst first</span>
      </h2>
      <ol className="regression-list">
        {regressions.map((r, i) => (
          <li key={i} className={`regression regression-${r.level}`}>
            <span className="regression-level">
              <HealthIcon level={r.level === "fail" ? "dirty" : "notice"} />
              {CONCLUSION_LABEL[r.level]}
            </span>
            <span className="regression-what">
              <span className="regression-metric">{metricName(r.metric)}</span>
              <span className="regression-cell mono small">
                {breakable(r.scenario)} / {breakable(r.condition)}
              </span>
            </span>
            <span className="regression-values">
              <span className="num">{formatValue(r.metric, r.base)}</span>
              <span className="muted" aria-label="to">
                →
              </span>
              <span className="num strong">{formatValue(r.metric, r.head)}</span>
              <Delta cell={{ metric: r.metric, base: r.base, head: r.head, delta: r.delta, n: r.n }} fired={[r]} />
            </span>
            <span className="regression-rule small">
              <span className="muted">rule:</span> {ruleText(r.rule)}
              <span className="muted">
                {" "}
                · n {r.n.base} → {r.n.head}
              </span>
              {r.small_sample ? (
                <span className="small-sample" title="With fewer than 3 samples on a side, a fail rule only raises a warning">
                  fewer than 3 samples: warning only
                </span>
              ) : null}
            </span>
            {linked[i] ? <CellLinks cmp={cmp} scenario={r.scenario} condition={r.condition} n={r.n} /> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** How many samples a cell has on each side, or (without a baseline) in the head run. */
function SampleCount({ n, based }: { n: CompareCell["n"]; based: boolean }) {
  if (!based) return <span className="compare-n">{plural(n.head, "sample")}</span>;
  return (
    <span className="compare-n">
      {n.base || "–"} → {n.head || "–"} samples
      {!n.base ? <span className="badge">new in head</span> : !n.head ? <span className="badge">base only</span> : null}
    </span>
  );
}

function CompareTable({ cmp, changedOnly }: { cmp: Comparison; changedOnly: boolean }) {
  const fired = regressionsByCell(cmp.regressions);
  const rows = visibleRows(cmp.rows, changedOnly);
  // without a baseline there is nothing to set against: the head's values and how many samples they come from
  const based = Boolean(cmp.base);
  const columns = based ? 5 : 3;
  if (!rows.length)
    return changedOnly ? (
      <EmptyState drawing="pair" title="Nothing changed">
        Nothing changed between the two runs.
      </EmptyState>
    ) : (
      <EmptyState drawing="pair" title="Nothing to compare">
        Neither run has samples.
      </EmptyState>
    );
  return (
    <div className="table-wrap compare-wrap">
      <table className="table compare-table">
        <thead>
          <tr>
            <th scope="col">Metric</th>
            {based ? (
              <th scope="col" className="num">
                Base
              </th>
            ) : null}
            <th scope="col" className="num">
              {based ? "Head" : "Value"}
            </th>
            {based ? (
              <th scope="col" className="num">
                Δ
              </th>
            ) : null}
            <th scope="col" className="num hide-sm" title={based ? "How many samples each side's value is taken from" : "How many samples the value is taken from"}>
              n
            </th>
          </tr>
        </thead>
        {rows.map((row) => {
          const samples = row.cells.find((c) => c.metric === "samples") ?? cmp.rows.find((r) => r.scenario === row.scenario && r.condition === row.condition)?.cells.find((c) => c.metric === "samples");
          const rowFired = cmp.regressions.filter((r) => r.scenario === row.scenario && r.condition === row.condition);
          const worst = rowFired.some((r) => r.level === "fail") ? "fail" : rowFired.length ? "notice" : null;
          return (
            <tbody key={`${row.scenario}\u0000${row.condition}`} className="compare-group">
              <tr className="compare-group-row">
                <th scope="colgroup" colSpan={columns}>
                  <div className="compare-group-head">
                    <span className="compare-cell-name">
                      <span className="mono">{breakable(row.scenario)}</span>
                      <span className="muted"> / </span>
                      <span className="mono">{breakable(row.condition)}</span>
                    </span>
                    {samples ? <SampleCount n={samples.n} based={based} /> : null}
                    {worst ? (
                      <span className={`badge regression-badge regression-badge-${worst}`}>
                        <HealthIcon level={worst === "fail" ? "dirty" : "notice"} />
                        {plural(rowFired.length, "rule")}
                      </span>
                    ) : null}
                    {samples && !rowFired.length ? <CellLinks cmp={cmp} scenario={row.scenario} condition={row.condition} n={samples.n} /> : null}
                  </div>
                </th>
              </tr>
              {row.cells.map((cell) => {
                const hits = fired.get(cellKey(row.scenario, row.condition, cell.metric));
                const level = hits?.some((r) => r.level === "fail") ? "fail" : hits?.length ? "notice" : null;
                const kind = metricGroup(cell.metric);
                const partial = cell.metric !== "samples" && samples && (cell.n.base !== samples.n.base || cell.n.head !== samples.n.head);
                return (
                  <tr key={cell.metric} className={level ? `row-${level}` : undefined}>
                      <th scope="row" className="compare-metric" title={hits ? hits.map((r) => `${r.level}: ${ruleText(r.rule)}`).join("\n") : cell.metric}>
                        {level ? <HealthIcon level={level === "fail" ? "dirty" : "notice"} /> : null}
                        {kind === "Scores" || kind === "Metrics" ? <span className="metric-kind">{kind === "Scores" ? "score" : "metric"}</span> : null}
                        <span className={kind === "Metrics" ? "mono small" : undefined}>{metricName(cell.metric)}</span>
                        {hits ? <span className="sr-only">: {hits.map((r) => `${r.level}, ${ruleText(r.rule)}`).join("; ")}</span> : null}
                      </th>
                      {based ? <td className="num">{formatValue(cell.metric, cell.base)}</td> : null}
                      <td className="num strong">{formatValue(cell.metric, cell.head)}</td>
                      {based ? (
                        <td className="num">
                          <Delta cell={cell} fired={hits} />
                        </td>
                      ) : null}
                      <td className={`num hide-sm small${partial ? "" : " muted"}`}>{based ? `${cell.n.base} → ${cell.n.head}` : cell.n.head}</td>
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

/** How many of the project's ready runs the picker lists at a time; a search finds older ones. */
const PICKER_RUNS = 100;

function BaselinePicker({ cmp, base, onChange }: { cmp: Comparison; base: string; onChange: (base: string) => void }) {
  const [query, setQuery] = useState("");
  const runs = useAsync(() => api.runs({ project: cmp.head.project, status: "ready", q: query || undefined, limit: PICKER_RUNS }), [cmp.head.project, query], { keepPrevious: true });
  const found = runs.data?.items ?? [];
  const total = runs.data?.total ?? 0;
  const options = found.filter((r) => r.slug !== cmp.head.slug);
  if (cmp.base && base !== "auto" && !options.some((r) => r.slug === cmp.base!.slug)) options.unshift(cmp.base);
  const status = runs.loading
    ? "Searching…"
    : query
      ? total > found.length
        ? `The ${found.length} newest of ${total} matching runs`
        : `${plural(total, "run")} match${total === 1 ? "es" : ""}`
      : total > found.length
        ? `The ${found.length} newest of ${total} runs; search for an older one`
        : null;
  return (
    <div className="baseline-picker">
      <label className="field">
        <span className="field-label">Baseline</span>
        <select value={base} onChange={(e) => onChange(e.target.value)} aria-describedby="baseline-hint">
          <option value="auto">Auto (latest on the default branch)</option>
          {options.map((r) => (
            <option key={r.slug} value={r.slug}>
              {truncate(r.name ?? r.slug, 48)} · {runRef(r)} · {timeAgo(r.created_at)}
            </option>
          ))}
        </select>
        <span id="baseline-hint" className="sr-only">
          The run the head run is compared with
        </span>
      </label>
      <DebouncedInput
        type="search"
        className="baseline-search"
        placeholder="Find a run…"
        aria-label="Find a baseline run by name, slug, branch or commit"
        aria-describedby={status ? "baseline-found" : undefined}
        value={query}
        onCommit={setQuery}
      />
      {status ? (
        <span id="baseline-found" className="small muted" role="status">
          {status}
        </span>
      ) : null}
    </div>
  );
}

/** The run compare page's place: the head run's project, its runs and the run itself (as the run page has it). */
function compareCrumbs(head: RunSummary, project: string) {
  return runCrumbs(head, project, { links: true, here: false });
}

function CompareBody({ cmp, base, onBase, changedOnly, onChangedOnly }: { cmp: Comparison; base: string; onBase: (base: string) => void; changedOnly: boolean; onChangedOnly: (on: boolean) => void }) {
  useEnterProject(cmp.head.project);
  const me = useMe();
  const head = cmp.head;
  const unchanged = cmp.rows.reduce((n, row) => n + row.cells.filter((c) => !cellChanged(c)).length, 0);
  return (
    <>
      <PageHeader
        compact
        crumbs={[...compareCrumbs(head, projectName(me, head.project)), { label: "Compare runs" }]}
        title="Compare runs"
        actions={
          <ButtonLink to={`/runs/${head.slug}`} size="sm">
            Back to the run
          </ButtonLink>
        }
      />
      <div className="toolbar compare-toolbar">
        <BaselinePicker cmp={cmp} base={base} onChange={onBase} />
        {cmp.base ? (
          <label className="check">
            <input type="checkbox" checked={!changedOnly} onChange={(e) => onChangedOnly(!e.target.checked)} />
            Show unchanged values{unchanged ? <span className="muted"> ({unchanged})</span> : null}
          </label>
        ) : null}
      </div>
      <div className="versus">
        <RunCard run={cmp.base} side="base" auto={cmp.auto} />
        <span className="versus-arrow" aria-hidden="true">
          →
        </span>
        <RunCard run={head} side="head" />
      </div>
      <Verdict cmp={cmp} />
      {cmp.regressions.length ? <RegressionList cmp={cmp} /> : null}
      <section className="panel compare-panel" aria-labelledby="cells-heading">
        <h2 id="cells-heading" className="panel-title">
          Cells{" "}
          <span className="muted small">
            {plural(cmp.rows.length, "scenario × condition", "scenarios × conditions")} · {!cmp.base ? "the head run's values, mean per sample" : `${changedOnly ? "the values that changed" : "every value"} · mean per sample, Δ = head − base`}
          </span>
        </h2>
        <CompareTable cmp={cmp} changedOnly={changedOnly} />
      </section>
    </>
  );
}

export function RunComparePage() {
  const { slug = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const base = params.get("base") || "auto";
  // with a baseline, only what changed by default; `?cells=all` shows every cell
  const showAll = params.get("cells") === "all";
  const cmp = useAsync(() => api.compare(slug, base), [slug, base]);
  const me = useMe();
  const head = cmp.data?.head.slug === slug ? cmp.data.head : undefined;
  const notFound = cmp.error instanceof ApiError && cmp.error.status === 404;
  // A baseline picked by its slug that is not there: whether the run itself is (which also gives the header
  // the run's project).
  const named = notFound && base !== "auto";
  const run = useAsync(
    () =>
      named
        ? api.run(slug).then(
            () => ({ slug, there: true }),
            () => ({ slug, there: false }),
          )
        : Promise.resolve(null),
    [named, slug],
  );
  const checked = named && run.data?.slug === slug ? run.data : undefined;
  const arrive = useArrival(cmp.data !== undefined, slug);
  const baseMissing = !!checked?.there;
  useDocumentTitle(notFound ? (baseMissing ? "Baseline not found" : "Run not found") : "Compare runs", head ? compareCrumbs(head, projectName(me, head.project)) : [`Run ${slug}`]);
  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: key === "cells" },
    );
  if (notFound) {
    // the run, or the baseline picked by its slug, is not there
    return (
      <div className="page page-reading">
        {named && !checked ? null : baseMissing ? (
          <RunNotFound title="Baseline not found">
            The baseline <span className="mono">{base}</span> was deleted, or is in a project you cannot open.{" "}
            <Link to={`/runs/${encodeURIComponent(slug)}/compare`}>Compare with the automatic baseline</Link>
          </RunNotFound>
        ) : (
          <RunNotFound />
        )}
      </div>
    );
  }
  return (
    <div className={cx("page run-compare-page", arrive)}>
      <Async state={cmp} rows={8}>
        {(data) => (
          <CompareBody cmp={data} base={base} onBase={(b) => set("base", b === "auto" ? null : b)} changedOnly={Boolean(data.base) && !showAll} onChangedOnly={(on) => set("cells", on ? null : "all")} />
        )}
      </Async>
    </div>
  );
}
