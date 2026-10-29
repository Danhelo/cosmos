import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError, type Finding, type RunDetail, type SampleSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { Comments } from "../components/Comments";
import { ProjectCrumb } from "../components/Projects";
import { Async, Empty, ErrorBox } from "../components/States";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { projectPath } from "../lib/projects";
import { formatBytes, formatDate, plural, pretty } from "../lib/format";
import { provenance } from "../lib/provenance";
import { breakable } from "../lib/wrap";

function SampleGrid({ samples }: { samples: SampleSummary[] }) {
  if (!samples.length) return <Empty title="This run has no samples." />;
  const scenarios = [...new Set(samples.map((s) => s.scenario))].sort();
  const conditions = [...new Set(samples.map((s) => s.condition))].sort((a, b) => (a === "baseline" ? -1 : b === "baseline" ? 1 : a.localeCompare(b)));
  const cell = (scenario: string, condition: string) =>
    samples.filter((s) => s.scenario === scenario && s.condition === condition).sort((a, b) => a.epoch - b.epoch || a.sample_id.localeCompare(b.sample_id));
  return (
    <div className="table-wrap">
      <table className="table grid-table">
        <thead>
          <tr>
            <th scope="col">Scenario</th>
            {conditions.map((c) => (
              <th scope="col" key={c}>
                {breakable(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {scenarios.map((scenario) => (
            <tr key={scenario}>
              <th scope="row" className="mono">
                {breakable(scenario)}
              </th>
              {conditions.map((condition) => (
                <td key={condition}>
                  <div className="sample-chips">
                    {cell(scenario, condition).map((s) => (
                      <Link
                        key={s.id}
                        to={`/samples/${s.id}`}
                        className={`sample-chip${s.error ? " sample-error" : ""}`}
                        title={`${s.sample_id} epoch ${s.epoch}${s.error ? `: ${s.error}` : ""}`}
                      >
                        <span className="mono">e{s.epoch}</span>
                        {s.branches > 1 ? <span className="chip-branches">{s.branches} br</span> : null}
                        {s.error ? <span className="chip-err">error</span> : <Counts {...s.interventions} />}
                      </Link>
                    ))}
                    {!cell(scenario, condition).length ? <span className="muted">–</span> : null}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Files({ run }: { run: RunDetail }) {
  if (!run.files.length) return <p className="muted small">No files.</p>;
  return (
    <ul className="file-list">
      {run.files.map((f) => (
        <li key={f.path}>
          <a href={api.fileUrl(run.slug, f.path)} target={f.kind === "report" ? "_blank" : undefined} rel="noopener noreferrer" className="clip mono small" title={f.path}>
            {f.path}
          </a>
          <span className="badge kind">{f.kind}</span>
          <span className="muted small nowrap">{formatBytes(f.size)}</span>
        </li>
      ))}
    </ul>
  );
}

function Warnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <details className="notice notice-warn run-warnings" role="status">
      <summary>
        <strong>{plural(warnings.length, "parse warning")}</strong>: some events were skipped or could not be attributed, so branch and authorship display may be incomplete.
      </summary>
      <ul className="small">
        {warnings.map((w, i) => (
          <li key={i} className="mono">
            {w}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) return null;
  return (
    <section className="panel" aria-labelledby="findings-heading">
      <h2 id="findings-heading" className="panel-title">
        Findings
      </h2>
      <ul className="findings">
        {findings.map((f, i) => (
          <li key={i}>
            {f.title ? <strong>{f.title}</strong> : null}
            {f.body ? <p className="small">{f.body}</p> : null}
            {!f.title && !f.body ? <pre className="code small">{pretty(f)}</pre> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PinButton({ run, onChange }: { run: RunDetail; onChange: () => void }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  if (!me || me.role === "viewer") return null;
  const toggle = async () => {
    setBusy(true);
    try {
      await api.pin(run.slug, !run.pinned);
      onChange();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`btn btn-small${run.pinned ? " btn-active" : ""}`} aria-pressed={run.pinned} onClick={toggle} disabled={busy}>
      {run.pinned ? "Pinned" : "Pin"}
    </button>
  );
}

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const me = useMe();
  useEnterProject(run.project);
  const runs = (query = "") => projectPath(run.project, query);
  const pending = run.status !== "ready" && run.status !== "failed";
  const stalled = pending && Boolean(run.stalled);
  // Only the uploader's own re-run resumes the upload; anyone else's starts a second run.
  const resumer = me && run.uploader === me.login ? "You can" : run.uploader ? `${run.uploader} can` : "Its uploader can";
  useEffect(() => {
    if (!pending) return;
    // A stalled upload is checked rarely: it only moves again if someone re-runs the upload.
    const t = setInterval(reload, stalled ? 60_000 : 3000);
    return () => clearInterval(t);
  }, [pending, stalled, reload]);
  const report = run.files.find((f) => f.kind === "report");
  const meta: [string, ReactNode][] = [
    ["PR", run.pr ? <Link to={runs(`?pr=${run.pr}`)}>#{run.pr}</Link> : "–"],
    ["Commit", run.sha ? <Link className="mono" to={runs(`?pr=${run.pr ?? ""}&sha=${run.sha}`)}>{run.short_sha ?? run.sha.slice(0, 7)}</Link> : "–"],
    ["Branch", run.branch ?? "–"],
    ["Uploader", run.uploader ?? "–"],
    ["Uploaded", formatDate(run.created_at)],
    ["Size", formatBytes(run.bytes)],
    ...provenance(run.manifest).map(([k, v]): [string, ReactNode] => [k, k === "Working tree" && v !== "clean" ? <strong className="warn-text">{v}</strong> : v]),
  ];
  return (
    <>
      <div className="page-head">
        <div>
          <p className="crumbs">
            <ProjectCrumb slug={run.project} />
            <Link to={runs()}>Runs</Link>
            {run.pr ? (
              <>
                {" / "}
                <Link to={runs(`?pr=${run.pr}`)}>PR #{run.pr}</Link>
              </>
            ) : null}
            {" / "}
            <span className="mono">{run.slug}</span>
          </p>
          <h1>
            {run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>} <RunStatusBadge status={run.status} stalled={run.stalled} />
          </h1>
        </div>
        <div className="head-actions">
          {report ? (
            <a className="btn btn-small" href={api.fileUrl(run.slug, report.path)} target="_blank" rel="noopener noreferrer">
              Open report
            </a>
          ) : null}
          <Link className="btn btn-small" to={runs(`/interventions?run=${encodeURIComponent(run.slug)}`)}>
            Interventions
          </Link>
          <Link className="btn btn-small" to={runs(`/search?run=${encodeURIComponent(run.slug)}`)}>
            Search
          </Link>
          <PinButton run={run} onChange={reload} />
        </div>
      </div>
      <dl className="meta">
        {meta.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {run.manifest ? (
        <details className="manifest small">
          <summary>Upload manifest</summary>
          <pre className="code">{pretty(run.manifest)}</pre>
        </details>
      ) : null}
      {run.status === "failed" ? <ErrorBox title="Parsing failed." error={new Error(run.error ?? "No details recorded.")} /> : null}
      {run.reindex_error ? (
        <div className="notice notice-warn" role="status">
          <strong>Re-parsing this run failed</strong>; it still shows the data from its previous parse. <span className="mono small">{run.reindex_error}</span>
        </div>
      ) : null}
      <Warnings warnings={run.warnings ?? []} />
      {stalled ? (
        <div className="notice notice-warn" role="status">
          <strong>This upload stalled</strong>: nothing has arrived for over an hour, so it was probably interrupted. {resumer} resume it by running the same <code>cosmos upload</code> again; an abandoned upload is deleted automatically.
        </div>
      ) : pending ? (
        <div className="notice" role="status">
          This run is <strong>{run.status}</strong>. The page refreshes when it is ready.
        </div>
      ) : null}
      <div className="run-layout">
        <section className="panel" aria-labelledby="samples-heading">
          <h2 id="samples-heading" className="panel-title">
            Samples{" "}
            {run.samples.length ? <span className="muted small">{plural(run.samples.length, "sample")} · each cell: epoch, branches, ops applied/rejected</span> : null}
          </h2>
          {run.status === "ready" ? (
            <SampleGrid samples={run.samples} />
          ) : (
            <p className="muted small">
              {run.status === "failed" ? "No samples: the run could not be parsed. The uploaded files are kept." : stalled ? "No samples: the upload never finished." : "Samples appear once parsing finishes."}
            </p>
          )}
        </section>
        <div className="run-side">
          <section className="panel" aria-labelledby="files-heading">
            <h2 id="files-heading" className="panel-title">
              Files
            </h2>
            <Files run={run} />
          </section>
          <Findings findings={run.findings ?? []} />
          <Comments targetType="run" targetId={run.slug} />
        </div>
      </div>
    </>
  );
}

export function RunPage() {
  const { slug = "" } = useParams();
  const run = useAsync(() => api.run(slug), [slug]);
  useDocumentTitle(run.error instanceof ApiError && run.error.status === 404 ? "Run not found" : `Run ${slug}`);
  return (
    <div className="page">
      <Async state={run} rows={8}>
        {(data) => <RunBody run={data} reload={run.reload} />}
      </Async>
    </div>
  );
}
