import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError, type Finding, type GridSettings, type RunDetail, type RunLayout, type SampleSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { Comments } from "../components/Comments";
import { ProjectCrumb } from "../components/Projects";
import { ReproduceButton } from "../components/Reproduce";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { Async, Empty, ErrorBox } from "../components/States";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { adapterBadges, chipNames, gridAxes, limitLabel } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { formatBytes, formatDate, plural, pretty, truncate } from "../lib/format";
import { sampleGrid } from "../lib/grid";
import { compareHref } from "../lib/links";
import { projectPath } from "../lib/projects";
import { provenance } from "../lib/provenance";
import { breakable } from "../lib/wrap";

/** One sample in a grid cell. ma-auto-evals cells hold epochs (with branches and ops); any other run's
 * cells hold a task's samples, named by their id. On a project's own grid a chip also names the scenario
 * or condition the axes do not show. */
function SampleChip({ s, generic, epochs, names, pick }: { s: SampleSummary; generic: boolean; epochs: boolean; names: string[]; pick?: Pick }) {
  const title = `${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch}${s.error ? `: ${s.error}` : ""}${s.limit_hit ? ` (stopped: ${limitLabel(s.limit_hit)})` : ""}`;
  const classes = `sample-chip${s.error ? " sample-error" : ""}${s.limit_hit ? " sample-limit" : ""}`;
  const body = (
    <>
      {names.length ? <span className="mono chip-names">{truncate(names.join(" · "), 28)}</span> : null}
      {generic ? (
        <>
          <span className="mono">{truncate(s.sample_id, 18)}</span>
          {epochs ? <span className="muted mono">e{s.epoch}</span> : null}
        </>
      ) : (
        <span className="mono">e{s.epoch}</span>
      )}
      {s.branches > 1 ? <span className="chip-branches">{s.branches} br</span> : null}
      {s.error ? <span className="chip-err">error</span> : s.limit_hit ? <span className="chip-limit">{s.limit_hit.type} limit</span> : generic ? null : <Counts {...s.interventions} />}
    </>
  );
  if (pick) {
    // Picking two samples to compare: the chip is a checkbox.
    const checked = pick.selected.includes(s.id);
    return (
      <label className={`${classes} chip-pick${checked ? " chip-picked" : ""}`} title={title}>
        <input type="checkbox" checked={checked} disabled={!checked && pick.selected.length >= 2} onChange={() => pick.toggle(s.id)} aria-label={`Compare ${sampleTitle(s)}${generic ? ` (${s.sample_id})` : ""}`} />
        {body}
      </label>
    );
  }
  return (
    <Link to={`/samples/${s.id}`} className={classes} title={title}>
      {body}
    </Link>
  );
}

/** Two samples picked on the grid to compare. */
interface Pick {
  selected: number[];
  toggle: (id: number) => void;
}

function SampleGrid({ samples, layout, grid, pick }: { samples: SampleSummary[]; layout?: RunLayout; grid?: GridSettings | null; pick?: Pick }) {
  if (!samples.length) return <Empty title="This run has no samples." />;
  const { axes, rows, cols, cell } = sampleGrid(samples, layout, grid);
  const generic = layout === "inspect" || layout === "single";
  const epochs = samples.some((s) => s.epoch > 1);
  return (
    <div className="table-wrap">
      <table className="table grid-table">
        <thead>
          <tr>
            <th scope="col" className="grid-corner">
              {axes.rows.label} <span className="muted">×</span> {axes.cols.label}
            </th>
            {cols.map((c) => (
              <th scope="col" key={c}>
                {breakable(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              <th scope="row" className="mono">
                {breakable(row)}
              </th>
              {cols.map((col) => (
                <td key={col}>
                  <div className="sample-chips">
                    {cell(row, col).map((s) => (
                      <SampleChip key={s.id} s={s} generic={generic} epochs={epochs} names={axes.custom ? chipNames(s, axes) : []} pick={pick} />
                    ))}
                    {!cell(row, col).length ? <span className="muted">–</span> : null}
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

const LAYOUT_LABEL: Record<RunLayout, string> = { mae: "ma-auto-evals run", inspect: "Inspect logs", single: "single log" };

/** What read the run: its layout and the adapters (with how many samples each read). */
function AdapterBadges({ run }: { run: RunDetail }) {
  const badges = adapterBadges(run.adapters);
  if (!badges.length && !run.layout) return null;
  return (
    <div className="sample-tags">
      {run.layout ? <span className="badge layout-badge">{LAYOUT_LABEL[run.layout] ?? run.layout}</span> : null}
      {badges.map((b) => (
        <span key={b.name} className={`badge adapter-badge adapter-${b.name}`} title={`${b.hint}${b.count !== null ? ` (${plural(b.count, "sample")})` : ""}`}>
          {b.label}
        </span>
      ))}
    </div>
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

/** Pick two samples of the grid and open them on the compare page. */
function ComparePicker({ picking, selected, onStart, onCancel }: { picking: boolean; selected: SampleSummary[]; onStart: () => void; onCancel: () => void }) {
  const navigate = useNavigate();
  if (!picking) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={onStart} title="Tick two samples of the grid to see their transcripts side by side">
        Compare two…
      </button>
    );
  }
  const [a, b] = selected;
  return (
    <div className="pick-bar" role="status">
      <span className="small">
        {a && b ? (
          <>
            <span className="mono">{sampleTitle(a)}</span> <span className="muted">and</span> <span className="mono">{sampleTitle(b)}</span>
          </>
        ) : (
          `Tick two samples to compare (${selected.length} of 2)`
        )}
      </span>
      <button type="button" className="btn btn-primary btn-small" disabled={!a || !b} onClick={() => a && b && navigate(compareHref(String(a.id), String(b.id)))}>
        Compare
      </button>
      <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  useEnterProject(run.project);
  useShortcuts(runShortcuts(navigate, run.project, run.slug));
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const pick = picking ? { selected: picked, toggle: (id: number) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-2))) } : undefined;
  // The project's grid (settings.grid), else the run layout's; a project that cannot be read keeps the default.
  const project = useAsync(() => api.project(run.project), [run.project]);
  const grid = project.data?.settings.grid ?? null;
  const axes = gridAxes(run.layout, grid);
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
          <AdapterBadges run={run} />
        </div>
        <div className="head-actions">
          {report ? (
            <a className="btn btn-small" href={api.fileUrl(run.slug, report.path)} target="_blank" rel="noopener noreferrer">
              Open report
            </a>
          ) : null}
          {/* runs that orbit_audit never read have no interventions (runs parsed before adapters may) */}
          {run.adapters?.orbit_audit || (!Object.keys(run.adapters ?? {}).length && (run.layout ?? "mae") === "mae") ? (
            <Link className="btn btn-small" to={runs(`/interventions?run=${encodeURIComponent(run.slug)}`)}>
              Interventions
            </Link>
          ) : null}
          <Link className="btn btn-small" to={runs(`/search?run=${encodeURIComponent(run.slug)}`)}>
            Search
          </Link>
          {run.status === "ready" ? <ReproduceButton run={run.slug} /> : null}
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
          <div className="panel-title-row">
            <h2 id="samples-heading" className="panel-title">
              Samples{" "}
              {run.samples.length ? (
                <span className="muted small">
                  {plural(run.samples.length, "sample")} ·{" "}
                  {!axes.custom && (run.layout ?? "mae") === "mae" ? "each cell: epoch, branches, ops applied/rejected" : `${axes.rows.label.toLowerCase()} × ${axes.cols.label.toLowerCase()}; each cell: its samples`}
                </span>
              ) : null}
            </h2>
            {run.status === "ready" && run.samples.length > 1 ? (
              <ComparePicker
                picking={picking}
                selected={picked.map((id) => run.samples.find((s) => s.id === id)).filter((s): s is SampleSummary => s !== undefined)}
                onStart={() => setPicking(true)}
                onCancel={() => {
                  setPicking(false);
                  setPicked([]);
                }}
              />
            ) : null}
          </div>
          {run.status === "ready" ? (
            project.loading && !project.data ? (
              <p className="muted small">Loading the grid…</p>
            ) : (
              <SampleGrid samples={run.samples} layout={run.layout} grid={grid} pick={pick} />
            )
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
  // As the server titles the page for link previews: the run's name, else its slug.
  useDocumentTitle(run.error instanceof ApiError && run.error.status === 404 ? "Run not found" : run.data?.slug === slug && run.data.name ? run.data.name : `Run ${slug}`);
  return (
    <div className="page">
      <Async state={run} rows={8}>
        {(data) => <RunBody run={data} reload={run.reload} />}
      </Async>
    </div>
  );
}
