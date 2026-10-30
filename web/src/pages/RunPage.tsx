import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type Finding, type GridSettings, type HealthLevel, type RunDetail, type RunLayout, type RunSummary, type SampleSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { Comments } from "../components/Comments";
import { HealthBadge, HealthIcon } from "../components/Health";
import { ReproduceButton } from "../components/Reproduce";
import { ScopedLink } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { Async, Empty, ErrorBox } from "../components/States";
import { PageHeader, type Crumb } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { adapterBadges, chipNames, gridAxes, limitLabel } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { formatBytes, formatDate, plural, pretty, truncate } from "../lib/format";
import { ciLabel } from "../lib/github";
import { sampleGrid } from "../lib/grid";
import { flagInfo, LEVELS, worstLevel } from "../lib/health";
import { compareHref } from "../lib/links";
import { canPin, projectName, projectPath } from "../lib/projects";
import { provenance } from "../lib/provenance";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { HealthFilter, HealthPanel } from "./run/HealthPanel";

/** One sample in a grid cell. ma-auto-evals cells hold epochs (with branches and ops); any other run's
 * cells hold a task's samples, named by their id. On a project's own grid a chip also names the scenario
 * or condition the axes do not show. */
function SampleChip({ s, generic, epochs, names, pick }: { s: SampleSummary; generic: boolean; epochs: boolean; names: string[]; pick?: Pick }) {
  const level = s.health?.level;
  const flags = Object.keys(s.health?.flags ?? {}).map((name) => flagInfo(name).label);
  const health = level ? `\nhealth: ${level}${flags.length ? ` (${flags.join(", ")})` : ""}` : "";
  const title = `${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch}${s.error ? `: ${s.error}` : ""}${s.limit_hit ? ` (stopped: ${limitLabel(s.limit_hit)})` : ""}${health}`;
  const classes = `sample-chip${s.error ? " sample-error" : ""}${s.limit_hit ? " sample-limit" : ""}${level && level !== "clean" ? ` chip-${level}` : ""}`;
  const body = (
    <>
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
    <ScopedLink to={`/samples/${s.id}`} className={classes} title={title}>
      {body}
    </ScopedLink>
  );
}

/** Two samples picked on the grid to compare. */
interface Pick {
  selected: number[];
  toggle: (id: number) => void;
}

function SampleGrid({ samples, layout, grid, level, pick }: { samples: SampleSummary[]; layout?: RunLayout; grid?: GridSettings | null; level: HealthLevel | null; pick?: Pick }) {
  if (!samples.length) return <Empty title="This run has no samples." />;
  const { axes, rows, cols, cell } = sampleGrid(samples, layout, grid);
  const generic = layout === "inspect" || layout === "single";
  const epochs = samples.some((s) => s.epoch > 1);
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
                        <SampleChip key={s.id} s={s} generic={generic} epochs={epochs} names={axes.custom ? chipNames(s, axes) : []} pick={pick} />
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
    <span className="sample-tags">
      {run.layout ? <span className="badge layout-badge">{LAYOUT_LABEL[run.layout] ?? run.layout}</span> : null}
      {badges.map((b) => (
        <span key={b.name} className={`badge adapter-badge adapter-${b.name}`} title={`${b.hint}${b.count !== null ? ` (${plural(b.count, "sample")})` : ""}`}>
          {b.label}
        </span>
      ))}
    </span>
  );
}

function PinButton({ run, onChange }: { run: RunDetail; onChange: () => void }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  if (!canPin(me, run.project)) return null;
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

/** Pick two samples of the grid and open them on the compare page. */
function ComparePicker({ picking, selected, onStart, onCancel }: { picking: boolean; selected: SampleSummary[]; onStart: () => void; onCancel: () => void }) {
  const navigate = useNavigate();
  // The button and the pick bar replace each other: focus follows to the grid's first tick box (else Cancel)
  // when picking starts, and back to "Compare two…" when it is cancelled.
  const startRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const was = useRef(picking);
  useEffect(() => {
    if (was.current === picking) return;
    was.current = picking;
    if (picking) (document.querySelector<HTMLInputElement>(".grid-table .chip-pick input:not(:disabled)") ?? cancelRef.current)?.focus();
    else startRef.current?.focus();
  }, [picking]);
  if (!picking) {
    return (
      <button type="button" className="btn btn-ghost btn-small" ref={startRef} onClick={onStart} title="Tick two samples of the grid to see their transcripts side by side">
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
      <button type="button" className="btn btn-ghost btn-small" ref={cancelRef} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const me = useMe();
  const share = useShare();
  const reader = useReader();
  const navigate = useNavigate();
  useEnterProject(run.project);
  useShortcuts(runShortcuts(navigate, run.project, run.slug));
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const pick = picking ? { selected: picked, toggle: (id: number) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-2))) } : undefined;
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
  const runCompareHref = `/runs/${encodeURIComponent(run.slug)}/compare`;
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
  const crumbs = runCrumbs(run, share ? share.info.project.name : projectName(me, run.project), { links: !share, here: true });
  return (
    <>
      <PageHeader
        crumbs={crumbs}
        title={run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>}
        badges={
          <>
            {" "}
            <RunStatusBadge status={run.status} stalled={run.stalled} />
            {run.health && run.status === "ready" ? <HealthBadge level={run.health.level} /> : null}
          </>
        }
        meta={adapterBadges(run.adapters).length || run.layout ? [<AdapterBadges key="adapters" run={run} />] : undefined}
        actions={
          <>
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
                  <Link className="btn btn-small" to={runCompareHref}>
                    Compare
                  </Link>
                ) : null}
                {/* Reproduce shows the run's recorded command: members only */}
                {run.status === "ready" ? <ReproduceButton run={run.slug} /> : null}
                <PinButton run={run} onChange={reload} />
                {project.data && run.status === "ready" ? <ShareButton project={project.data} targetType="run" targetId={run.slug} /> : null}
              </>
            )}
          </>
        }
      />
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
      <HealthPanel run={run} compareHref={runCompareHref} rulesHref={runs("/settings/health")} />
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
            {!share && run.status === "ready" && run.samples.length > 1 ? (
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
              <SampleGrid samples={run.samples} layout={run.layout} grid={grid} level={level} pick={pick} />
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
          {!share || share.info.include_comments ? <Comments targetType="run" targetId={run.slug} project={share ? undefined : run.project} /> : null}
        </div>
      </div>
    </>
  );
}

/**
 * Where a run sits, as a sample's page has it: its project, the project's runs and the run, its PR a chip after
 * its name (never a level of its own). On the run's own page (`here`) the run is the last crumb and the chip
 * links to the runs of that PR; elsewhere (Compare runs) the run's crumb links to the run. A share link's page
 * has the project and the run as text.
 */
export function runCrumbs(
  run: { slug: RunSummary["slug"]; name: RunSummary["name"]; pr: RunSummary["pr"]; project: RunSummary["project"] },
  project: string,
  { links, here }: { links: boolean; here: boolean },
): (Crumb & { title?: string | false })[] {
  const runs = (query = "") => (links ? projectPath(run.project, query) : undefined);
  const pr = run.pr ? (
    links && here ? (
      <Link className="run-crumb-pr num" to={projectPath(run.project, `?pr=${run.pr}`)} title={`The runs of PR #${run.pr}`}>
        #{run.pr}
      </Link>
    ) : (
      <span className="run-crumb-pr num">#{run.pr}</span>
    )
  ) : null;
  return [
    { label: project, to: runs() },
    ...(links ? [{ label: "Runs", to: runs(), title: false as const }] : []),
    {
      label: (
        <>
          <span className="run-crumb-name">{run.name || run.slug}</span>
          {pr}
        </>
      ),
      to: links && !here ? `/runs/${encodeURIComponent(run.slug)}` : undefined,
      // titled as the run page is: its name, else "Run <slug>"
      title: run.name || `Run ${run.slug}`,
    },
  ];
}

/** A run that is not there (deleted, or in a project the caller cannot open): a calm page, not an error. */
export function RunNotFound({ title = "Run not found.", children }: { title?: string; children?: ReactNode }) {
  return <ItemNotFound title={title}>{children}</ItemNotFound>;
}

export function RunPage() {
  const { slug = "" } = useParams();
  const reader = useReader();
  const share = useShare();
  const me = useMe();
  const run = useAsync(() => reader.run(slug), [slug, reader]);
  const data = run.data?.slug === slug ? run.data : undefined;
  const notFound = run.error instanceof ApiError && run.error.status === 404;
  // As the server titles the page for link previews: the run's name (else its slug), then its project.
  useDocumentTitle(notFound ? "Run not found" : data?.name || `Run ${slug}`, [share ? share.info.project.name : data && projectName(me, data.project)]);
  if (notFound) {
    return (
      <div className="page page-reading">
        <RunNotFound />
      </div>
    );
  }
  return (
    <div className="page">
      <Async state={run} rows={8}>
        {(data) => <RunBody run={data} reload={run.reload} />}
      </Async>
    </div>
  );
}
