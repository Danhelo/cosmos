import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type Finding, type GridSettings, type HealthLevel, type RunDetail, type RunLayout, type SampleSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { Comments } from "../components/Comments";
import { HealthBadge, HealthIcon } from "../components/Health";
import { ProjectCrumb } from "../components/Projects";
import { ScopedLink } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { Async, Empty, ErrorBox } from "../components/States";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { adapterBadges, chipNames, gridAxes, gridValue, limitLabel } from "../lib/adapters";
import { formatBytes, formatDate, plural, pretty, truncate } from "../lib/format";
import { flagInfo, LEVELS, worstLevel } from "../lib/health";
import { ciLabel } from "../lib/github";
import { projectPath } from "../lib/projects";
import { provenance } from "../lib/provenance";
import { breakable } from "../lib/wrap";
import { HealthFilter, HealthPanel } from "./run/HealthPanel";

/** One sample in a grid cell. ma-auto-evals cells hold epochs (with branches and ops); any other run's
 * cells hold a task's samples, named by their id. On a project's own grid a chip also names the scenario
 * or condition the axes do not show. */
function SampleChip({ s, generic, epochs, names }: { s: SampleSummary; generic: boolean; epochs: boolean; names: string[] }) {
  const level = s.health?.level;
  const flags = Object.keys(s.health?.flags ?? {}).map((name) => flagInfo(name).label);
  const health = level ? `\nhealth: ${level}${flags.length ? ` (${flags.join(", ")})` : ""}` : "";
  const title = `${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch}${s.error ? `: ${s.error}` : ""}${s.limit_hit ? ` (stopped: ${limitLabel(s.limit_hit)})` : ""}${health}`;
  return (
    <ScopedLink to={`/samples/${s.id}`} className={`sample-chip${s.error ? " sample-error" : ""}${s.limit_hit ? " sample-limit" : ""}${level && level !== "clean" ? ` chip-${level}` : ""}`} title={title}>
      {level && level !== "clean" ? (
        <span className="chip-health">
          <HealthIcon level={level} />
          <span className="sr-only">{level}</span>
        </span>
      ) : null}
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
    </ScopedLink>
  );
}

function SampleGrid({ samples, layout, grid, level }: { samples: SampleSummary[]; layout?: RunLayout; grid?: GridSettings | null; level: HealthLevel | null }) {
  if (!samples.length) return <Empty title="This run has no samples." />;
  const axes = gridAxes(layout, grid);
  const generic = layout === "inspect" || layout === "single";
  const epochs = samples.some((s) => s.epoch > 1);
  const rows = [...new Set(samples.map((s) => gridValue(s, axes.rows.key)))].sort();
  const cols = [...new Set(samples.map((s) => gridValue(s, axes.cols.key)))].sort((a, b) => (a === "baseline" ? -1 : b === "baseline" ? 1 : a.localeCompare(b)));
  const cell = (row: string, col: string) =>
    samples
      .filter((s) => gridValue(s, axes.rows.key) === row && gridValue(s, axes.cols.key) === col)
      .sort((a, b) => a.scenario.localeCompare(b.scenario) || a.condition.localeCompare(b.condition) || a.epoch - b.epoch || a.sample_id.localeCompare(b.sample_id));
  const health = samples.some((s) => s.health);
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
              {cols.map((col) => {
                const all = cell(row, col);
                const shown = level ? all.filter((s) => s.health?.level === level) : all;
                // the cell's worst sample, whatever the filter shows
                const worst = health && all.length ? worstLevel(all.map((s) => s.health?.level)) : null;
                return (
                  <td key={col} className={worst && worst !== "clean" ? `cell-${worst}` : undefined}>
                    <div className="sample-chips">
                      {worst ? (
                        <span className={`cell-health cell-health-${worst}`} title={`Worst sample: ${worst}`}>
                          <HealthIcon level={worst} />
                          <span className="sr-only">worst sample {worst}</span>
                        </span>
                      ) : null}
                      {shown.map((s) => (
                        <SampleChip key={s.id} s={s} generic={generic} epochs={epochs} names={axes.custom ? chipNames(s, axes) : []} />
                      ))}
                      {!shown.length ? <span className="muted">–</span> : null}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Files({ run }: { run: RunDetail }) {
  const reader = useReader();
  const share = useShare();
  if (!run.files.length) return <p className="muted small">{share && !share.info.include_files ? "Files are not part of this link." : "No files."}</p>;
  return (
    <ul className="file-list">
      {run.files.map((f) => (
        <li key={f.path}>
          <a href={reader.fileUrl(run.slug, f.path)} target={f.kind === "report" ? "_blank" : undefined} rel="noopener noreferrer" className="clip mono small" title={f.path}>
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
  const ref = useRef<HTMLDetailsElement>(null);
  // a link to #run-warnings (from a sample's health flags) opens them once the run has loaded
  useEffect(() => {
    if (window.location.hash !== "#run-warnings" || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: "center" });
  }, []);
  if (!warnings.length) return null;
  return (
    <details ref={ref} className="notice notice-warn run-warnings" role="status" id="run-warnings">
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

/** The GitHub Actions run that uploaded `run`, linked to it on GitHub (plain text on a share link's page,
 * which links nothing outside what was shared). */
function CiSourceLink({ run }: { run: RunDetail }) {
  const share = useShare();
  const label = ciLabel(run.source);
  const url = run.source?.via === "ci" && !share ? run.source.url : null;
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  ) : (
    <>{label}</>
  );
}

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const me = useMe();
  const share = useShare();
  const reader = useReader();
  useEnterProject(run.project);
  // The project's grid (settings.grid), else the run layout's; a project that cannot be read keeps the default.
  // A share link carries its project's grid.
  const project = useAsync(() => (share ? Promise.resolve(null) : api.project(run.project)), [run.project, share]);
  const grid = share ? share.info.project.grid : (project.data?.settings.grid ?? null);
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
  const [params, setParams] = useSearchParams();
  const wanted = params.get("health");
  const level = LEVELS.includes(wanted as HealthLevel) ? (wanted as HealthLevel) : null;
  const setLevel = (next: HealthLevel | null) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next) out.set("health", next);
        else out.delete("health");
        return out;
      },
      { replace: true },
    );
  const levelCounts = Object.fromEntries(LEVELS.map((l) => [l, run.samples.filter((s) => s.health?.level === l).length])) as Record<HealthLevel, number>;
  const compareHref = `/runs/${encodeURIComponent(run.slug)}/compare`;
  const meta: [string, ReactNode][] = [
    ["PR", run.pr ? <ScopedLink to={runs(`?pr=${run.pr}`)}>#{run.pr}</ScopedLink> : "–"],
    ["Commit", run.sha ? <ScopedLink className="mono" to={runs(`?pr=${run.pr ?? ""}&sha=${run.sha}`)}>{run.short_sha ?? run.sha.slice(0, 7)}</ScopedLink> : "–"],
    ["Branch", run.branch ?? "–"],
    ["Uploader", run.uploader ?? "–"],
    ...(ciLabel(run.source) ? ([["Via", <CiSourceLink key="via" run={run} />]] as [string, ReactNode][]) : []),
    ["Uploaded", formatDate(run.created_at)],
    ["Size", formatBytes(run.bytes)],
    ...provenance(run.manifest).map(([k, v]): [string, ReactNode] => [k, k === "Working tree" && v !== "clean" ? <strong className="warn-text">{v}</strong> : v]),
  ];
  return (
    <>
      <div className="page-head">
        <div>
          {share ? (
            <p className="crumbs">
              <span className="crumb-project">{share.info.project.name}</span>
              {" / "}
              <span className="mono">{run.slug}</span>
            </p>
          ) : (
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
          )}
          <h1>
            {run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>} <RunStatusBadge status={run.status} stalled={run.stalled} />
            {run.health && run.status === "ready" ? <HealthBadge level={run.health.level} /> : null}
          </h1>
          <AdapterBadges run={run} />
        </div>
        <div className="head-actions">
          {report ? (
            <a className="btn btn-small" href={reader.fileUrl(run.slug, report.path)} target="_blank" rel="noopener noreferrer">
              Open report
            </a>
          ) : null}
          {share ? null : (
            <>
              {/* runs that orbit_audit never read have no interventions (runs parsed before adapters may) */}
              {run.adapters?.orbit_audit || (!Object.keys(run.adapters ?? {}).length && (run.layout ?? "mae") === "mae") ? (
                <Link className="btn btn-small" to={runs(`/interventions?run=${encodeURIComponent(run.slug)}`)}>
                  Interventions
                </Link>
              ) : null}
              <Link className="btn btn-small" to={runs(`/search?run=${encodeURIComponent(run.slug)}`)}>
                Search
              </Link>
              {run.status === "ready" ? (
                <Link className="btn btn-small" to={compareHref}>
                  Compare
                </Link>
              ) : null}
              <PinButton run={run} onChange={reload} />
              {project.data && run.status === "ready" ? <ShareButton project={project.data} targetType="run" targetId={run.slug} /> : null}
            </>
          )}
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
      <HealthPanel run={run} compareHref={compareHref} rulesHref={runs("/settings/health")} />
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
            {run.status === "ready" && run.health && run.samples.length ? <HealthFilter value={level} counts={levelCounts} onChange={setLevel} /> : null}
          </div>
          {run.status === "ready" ? (
            project.loading && !project.data ? (
              <p className="muted small">Loading the grid…</p>
            ) : (
              <SampleGrid samples={run.samples} layout={run.layout} grid={grid} level={level} />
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
          {!share || share.info.include_comments ? <Comments targetType="run" targetId={run.slug} /> : null}
        </div>
      </div>
    </>
  );
}

export function RunPage() {
  const { slug = "" } = useParams();
  const reader = useReader();
  const run = useAsync(() => reader.run(slug), [slug, reader]);
  useDocumentTitle(run.error instanceof ApiError && run.error.status === 404 ? "Run not found" : `Run ${slug}`);
  return (
    <div className="page">
      <Async state={run} rows={8}>
        {(data) => <RunBody run={data} reload={run.reload} />}
      </Async>
    </div>
  );
}
