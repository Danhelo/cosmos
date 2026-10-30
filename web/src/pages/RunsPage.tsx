import { Link, useParams } from "react-router-dom";
import { api, type RunSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { HealthBadge, HealthBar, HealthCounts } from "../components/Health";
import { Command } from "../components/Command";
import { DebouncedInput } from "../components/DebouncedInput";
import { Pager } from "../components/Pager";
import { Async, Empty } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMediaQuery, useMe } from "../hooks";
import { adapterBadges, adapterLabel, ADAPTER_ORDER, gridLabels } from "../lib/adapters";
import { activeCount, normalizePr, toggleValue } from "../lib/filters";
import { plural, timeAgo, truncate } from "../lib/format";
import { LEVELS, levelCountsText } from "../lib/health";
import { breakable } from "../lib/wrap";

const KEYS = ["pr", "sha", "scenario", "condition", "adapter", "status", "health", "has_rejected", "pinned", "q", "offset"] as const;
const LIMIT = 50;
const STATUSES = ["ready", "parsing", "queued", "uploading", "failed"];

function PrList({ project, pr, onSelect }: { project: string; pr?: string; onSelect: (pr?: string) => void }) {
  const prs = useAsync(() => api.prs(project), [project]);
  // On narrow screens the list would push the runs below the fold: a select instead.
  const narrow = useMediaQuery("(max-width: 860px)");
  return (
    <section className="side-section" aria-labelledby="prs-heading">
      <h2 id="prs-heading" className={`side-heading${narrow ? " sr-only" : ""}`}>
        Pull requests
      </h2>
      <Async state={prs} rows={narrow ? 1 : 3}>
        {({ items }) =>
          narrow ? (
            <select className="pr-select" aria-label="Pull request" value={pr ?? ""} onChange={(e) => onSelect(e.target.value || undefined)}>
              <option value="">All pull requests</option>
              {pr && !items.some((p) => String(p.pr) === pr) ? <option value={pr}>#{pr}</option> : null}
              {items.map((p) => (
                <option key={p.pr} value={String(p.pr)}>
                  #{p.pr} · {plural(p.commits, "commit")} · {timeAgo(p.last_run_at)}
                </option>
              ))}
            </select>
          ) : (
          <ul className="pick-list">
            <li>
              <button type="button" className={!pr ? "active" : ""} aria-pressed={!pr} onClick={() => onSelect(undefined)}>
                <span>All runs</span>
              </button>
            </li>
            {items.map((p) => (
              <li key={p.pr}>
                <button type="button" className={pr === String(p.pr) ? "active" : ""} aria-pressed={pr === String(p.pr)} onClick={() => onSelect(String(p.pr))}>
                  <span className="mono">#{p.pr}</span>
                  <span className="muted small">
                    {plural(p.commits, "commit")} · {timeAgo(p.last_run_at)}
                  </span>
                </button>
              </li>
            ))}
            {!items.length ? <li className="muted small pad">No PRs yet.</li> : null}
          </ul>
          )
        }
      </Async>
    </section>
  );
}

function CommitList({ project, pr, sha, onSelect }: { project: string; pr: string; sha?: string; onSelect: (sha?: string) => void }) {
  const commits = useAsync(() => api.commits({ project, pr, limit: 100 }), [project, pr]);
  return (
    <section className="side-section" aria-labelledby="commits-heading">
      <h2 id="commits-heading" className="side-heading">
        Commits in #{pr}
      </h2>
      <Async state={commits} rows={3}>
        {({ items }) => (
          <ul className="pick-list">
            {items.map((c) => (
              <li key={c.sha}>
                <button type="button" className={sha === c.sha ? "active" : ""} aria-pressed={sha === c.sha} onClick={() => onSelect(toggleValue(sha, c.sha))} title={c.message ?? c.sha}>
                  <span>
                    <span className="mono">{c.short_sha}</span> <span className="muted small">{plural(c.runs, "run")}</span>
                  </span>
                  <span className="small clip">{c.message ? truncate(c.message, 60) : <span className="muted">no message</span>}</span>
                </button>
              </li>
            ))}
            {!items.length ? <li className="muted small pad">No commits.</li> : null}
          </ul>
        )}
      </Async>
    </section>
  );
}

/** A ready run's health: its level, and a bar of how many samples are at each level. */
function HealthCell({ run }: { run: RunSummary }) {
  if (!run.health || run.status !== "ready") return <span className="muted">–</span>;
  return (
    <span className="health-cell" title={levelCountsText(run.health.samples)}>
      <HealthBadge level={run.health.level} />
      <span className="health-cell-sub">
        <HealthBar counts={run.health.samples} />
        <HealthCounts counts={run.health.samples} />
      </span>
    </span>
  );
}

function RunRow({ run }: { run: RunSummary }) {
  return (
    <tr>
      <td className="hide-sm">
        <RunStatusBadge status={run.status} stalled={run.stalled} />
      </td>
      <td className="hide-sm">
        <HealthCell run={run} />
      </td>
      <td className="cell-main">
        <Link to={`/runs/${run.slug}`} className="row-link">
          {run.pinned ? (
            <span className="pin" title="Pinned" aria-label="Pinned">
              ●
            </span>
          ) : null}
          {run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>}
        </Link>
        <span className="show-sm">
          {" "}
          {run.status === "ready" && run.health ? (
            <HealthBadge level={run.health.level} title={levelCountsText(run.health.samples)} />
          ) : (
            <RunStatusBadge status={run.status} stalled={run.stalled} />
          )}
        </span>
        {run.warning_count ? (
          <span className="badge badge-warn" title="The parser skipped or could not attribute some events; open the run for details">
            {plural(run.warning_count, "warning")}
          </span>
        ) : null}
        {adapterBadges(run.adapters)
          .filter((b) => b.name !== "agents")
          .map((b) => (
            <span key={b.name} className={`badge adapter-badge adapter-${b.name}`} title={b.hint}>
              {b.label}
            </span>
          ))}
        <div className="muted small">
          <span className="mono">{run.slug}</span>
          {run.scenarios.length ? ` · ${plural(run.scenarios.length, gridLabels(run.layout).rows.toLowerCase())} × ${plural(run.conditions.length, gridLabels(run.layout).cols.toLowerCase())}` : ""}
        </div>
      </td>
      <td className="hide-sm">
        {run.pr ? <span className="mono">#{run.pr}</span> : <span className="muted">–</span>}
        <div className="muted small mono">{run.short_sha ?? ""}</div>
      </td>
      <td className="hide-sm clip-cell">
        <span className="small" title={run.branch ?? ""}>
          {run.branch ?? "–"}
        </span>
      </td>
      <td className="num hide-sm">{run.samples || <span className="muted">–</span>}</td>
      <td className="num">
        <Counts applied={run.interventions.applied} rejected={run.interventions.rejected} />
      </td>
      <td className="hide-sm small">{run.uploader ?? "–"}</td>
      <td className="small nowrap" title={run.created_at}>
        {timeAgo(run.created_at)}
      </td>
    </tr>
  );
}

export function RunsPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  useDocumentTitle(`Runs · ${projectName}`);
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const pr = normalizePr(filters.pr);
  const query = { ...filters, pr: pr ?? undefined, project };
  const runs = useAsync(() => api.runs({ ...query, limit: LIMIT, offset }), [JSON.stringify(query)]);
  const options = (pick: (r: RunSummary) => string[]) => [...new Set((runs.data?.items ?? []).flatMap(pick))].sort();
  const scenarios = options((r) => r.scenarios);
  const conditions = options((r) => r.conditions);
  if (filters.scenario && !scenarios.includes(filters.scenario)) scenarios.push(filters.scenario);
  if (filters.condition && !conditions.includes(filters.condition)) conditions.push(filters.condition);

  return (
    <div className="page page-split">
      <aside className="sidebar">
        <PrList key={project} project={project} pr={pr ?? undefined} onSelect={(next) => set({ pr: next, sha: undefined })} />
        {pr ? <CommitList project={project} pr={pr} sha={filters.sha} onSelect={(sha) => set({ sha })} /> : null}
      </aside>
      <section className="content" aria-labelledby="runs-heading">
        <div className="page-head">
          <div>
          <p className="crumbs">{projectName}</p>
          <h1 id="runs-heading">
            Runs
            {pr ? <span className="muted"> · PR #{pr}</span> : null}
            {filters.sha ? <span className="muted mono"> · {filters.sha.slice(0, 7)}</span> : null}
          </h1>
          </div>
          {runs.data ? <span className="muted small">{runs.data.total} total</span> : null}
        </div>
        {pr === null ? (
          <div className="notice notice-warn" role="status">
            “{filters.pr}” is not a PR number, so it is ignored.{" "}
            <button type="button" className="btn btn-ghost btn-small" onClick={() => set({ pr: undefined })}>
              Clear it
            </button>
          </div>
        ) : null}
        <div className="filters" role="group" aria-label="Filter runs">
          <DebouncedInput type="search" aria-label="Filter by name, slug or branch" placeholder="Filter by name, slug, branch…" value={filters.q ?? ""} onCommit={(q) => set({ q }, true)} className="grow" />
          <select aria-label="Scenario" value={filters.scenario ?? ""} onChange={(e) => set({ scenario: e.target.value })}>
            <option value="">All scenarios</option>
            {scenarios.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select aria-label="Condition" value={filters.condition ?? ""} onChange={(e) => set({ condition: e.target.value })}>
            <option value="">All conditions</option>
            {conditions.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select aria-label="Framework" value={filters.adapter ?? ""} onChange={(e) => set({ adapter: e.target.value })}>
            <option value="">Any framework</option>
            {ADAPTER_ORDER.map((name) => (
              <option key={name} value={name}>
                {adapterLabel(name)}
              </option>
            ))}
          </select>
          <select aria-label="Status" value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value })}>
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select aria-label="Health" value={filters.health ?? ""} onChange={(e) => set({ health: e.target.value })}>
            <option value="">Any health</option>
            {LEVELS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={filters.has_rejected === "true"} onChange={(e) => set({ has_rejected: e.target.checked ? "true" : undefined })} />
            Has rejected ops
          </label>
          <label className="check">
            <input type="checkbox" checked={filters.pinned === "true"} onChange={(e) => set({ pinned: e.target.checked ? "true" : undefined })} />
            Pinned
          </label>
          {activeCount(filters) ? (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => set(Object.fromEntries(KEYS.map((k) => [k, undefined])))}>
              Clear
            </button>
          ) : null}
        </div>
        <Async state={runs} rows={8}>
          {({ items, total }) =>
            items.length ? (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col" className="hide-sm">
                          Status
                        </th>
                        <th scope="col" className="hide-sm" title="clean, notice or dirty; the bar counts the samples at each level">
                          Health
                        </th>
                        <th scope="col">Run</th>
                        <th scope="col" className="hide-sm">
                          PR / commit
                        </th>
                        <th scope="col" className="hide-sm">
                          Branch
                        </th>
                        <th scope="col" className="num hide-sm">
                          Samples
                        </th>
                        <th scope="col" className="num" title="applied / rejected interventions">
                          Ops ✓/✗
                        </th>
                        <th scope="col" className="hide-sm">
                          Uploader
                        </th>
                        <th scope="col">Uploaded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((run) => (
                        <RunRow key={run.slug} run={run} />
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager offset={offset} limit={LIMIT} total={total} onChange={(o) => set({ offset: String(o) })} />
              </>
            ) : (
              <Empty title={activeCount(filters) ? "No runs match these filters." : "No runs uploaded yet."}>
                {activeCount(filters) ? null : (
                  <>
                    <p>Upload a run folder or an Inspect log with</p>
                    <p>
                      <Command text={`cosmos upload path/to/run --project ${project}`} />
                    </p>
                  </>
                )}
              </Empty>
            )
          }
        </Async>
      </section>
    </div>
  );
}
