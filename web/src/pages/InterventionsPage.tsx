import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type AuditRow } from "../api";
import { AuthorChip, OutcomeBadge } from "../components/Badges";
import { DebouncedInput } from "../components/DebouncedInput";
import { Pager } from "../components/Pager";
import { Async, Empty } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMe, useMediaQuery } from "../hooks";
import { activeCount, normalizePr, toggleValue, type Filters } from "../lib/filters";
import { plural, truncate } from "../lib/format";
import { offSeatTitle } from "../lib/events";
import { momentHref } from "../lib/links";

const KEYS = ["run", "pr", "sha", "scenario", "condition", "op", "outcome", "actor", "off_seat", "include_replayed", "offset"] as const;
type Key = (typeof KEYS)[number];
const LIMIT = 100;
const FACETS: { key: Key; label: string; fallback?: string[] }[] = [
  { key: "op", label: "Operation" },
  { key: "outcome", label: "Outcome", fallback: ["applied", "rejected"] },
  { key: "actor", label: "Actor", fallback: ["auditor"] },
  { key: "off_seat", label: "Off-seat", fallback: ["true", "false"] },
];

function facetLabel(key: Key, value: string): string {
  if (key === "off_seat") return value === "true" ? "off-seat" : "seat / global";
  return value;
}

function Facet({ name, label, counts, fallback, active, onToggle }: { name: Key; label: string; counts?: Record<string, number>; fallback?: string[]; active?: string; onToggle: (v?: string) => void }) {
  const entries: [string, number | null][] = counts ? Object.entries(counts).sort((x, y) => y[1] - x[1]) : (fallback ?? []).map((v) => [v, null]);
  if (active && !entries.some(([v]) => v === active)) entries.unshift([active, 0]);
  return (
    <section className="facet" aria-labelledby={`facet-${name}`}>
      <h2 id={`facet-${name}`} className="side-heading">
        {label}
      </h2>
      {entries.length ? (
        <ul className="pick-list facet-list">
          {entries.map(([value, count]) => (
            <li key={value}>
              <button type="button" className={active === value ? "active" : ""} aria-pressed={active === value} onClick={() => onToggle(toggleValue(active, value))}>
                <span className={name === "op" ? "mono" : ""}>{facetLabel(name, value)}</span>
                {count !== null ? <span className="facet-count">{count}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small pad">none</p>
      )}
    </section>
  );
}

export function AuditTable({ rows }: { rows: AuditRow[] }) {
  const navigate = useNavigate();
  return (
    <div className="table-wrap">
      <table className="table audit-table">
        <thead>
          <tr>
            <th scope="col">Moment</th>
            <th scope="col">Op</th>
            <th scope="col">Outcome</th>
            <th scope="col" className="hide-sm">
              Author → agents
            </th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const href = momentHref(row.sample_id, row.branch_key, row.revision, row.replayed);
            return (
              <tr key={`${row.run_slug}-${row.id}`} className="click-row" onClick={(e) => !(e.target as HTMLElement).closest("a") && navigate(href)}>
                <td className="nowrap cell-moment">
                  <Link to={href} className="mono small">
                    {row.scenario}/{row.condition}/e{row.epoch}
                  </Link>
                  <div className="muted small mono">
                    {row.run_slug} · {row.branch_key} · r{row.revision}
                  </div>
                </td>
                <td className="cell-op">
                  <span className="mono">{row.op}</span>
                  <div className="small muted">
                    {row.boundary.replace(/_/g, " ")}
                    {row.off_seat ? (
                      <span className="badge off-seat" title={offSeatTitle(row.agents, row.seat)}>
                        off-seat
                      </span>
                    ) : null}
                    {row.replayed ? (
                      <span className="badge" title="replayed from the parent branch">
                        replayed
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="cell-outcome">
                  <OutcomeBadge outcome={row.outcome} />
                </td>
                <td className="hide-sm">
                  {row.author ? <AuthorChip author={row.author} /> : <span className="small">{row.actor}</span>}
                  {row.agents.length ? <span className="small muted"> → {row.agents.join(", ")}</span> : null}
                </td>
                <td className="small reason-cell cell-reason" title={row.reason}>
                  {row.reason ? truncate(row.reason, 160) : <span className="muted">–</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const TEXT_FILTERS: { key: Key; label: string; width?: string }[] = [
  { key: "run", label: "Run slug" },
  { key: "pr", label: "PR" },
  { key: "sha", label: "Commit" },
  { key: "scenario", label: "Scenario" },
  { key: "condition", label: "Condition" },
];

export function InterventionsPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  useDocumentTitle(`Interventions · ${projectName}`);
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const pr = normalizePr(filters.pr);
  const query = { ...filters, pr: pr ?? undefined, project };
  const audit = useAsync(() => api.interventions({ ...query, limit: LIMIT, offset }), [JSON.stringify(query)]);
  const facets = audit.data?.facets;
  const wide = useMediaQuery("(min-width: 861px)");
  const clear = () => set(Object.fromEntries(KEYS.map((k) => [k, undefined])) as Filters<Key>);

  return (
    <div className="page page-split">
      <aside className="sidebar" aria-label="Facets">
        <details className="facets-toggle" open={wide} key={String(wide)}>
          <summary className="btn btn-small">
            Facets{FACETS.some((f) => filters[f.key]) ? ` (${FACETS.filter((f) => filters[f.key]).length} active)` : ""}
          </summary>
          <div className="facets">
            {FACETS.map((f) => (
              <Facet key={f.key} name={f.key} label={f.label} counts={facets?.[f.key]} fallback={f.fallback} active={filters[f.key]} onToggle={(v) => set({ [f.key]: v })} />
            ))}
          </div>
        </details>
      </aside>
      <section className="content" aria-labelledby="audit-heading">
        <div className="page-head">
          <div>
            <p className="crumbs">{projectName}</p>
            <h1 id="audit-heading">Interventions</h1>
          </div>
          {audit.data ? <span className="muted small">{plural(audit.data.total, "record")}</span> : null}
        </div>
        <div className="filters" role="group" aria-label="Filter interventions">
          {TEXT_FILTERS.map((f) => (
            <DebouncedInput
              key={f.key}
              type="text"
              inputMode={f.key === "pr" ? "numeric" : undefined}
              aria-label={f.label}
              aria-invalid={f.key === "pr" && pr === null ? true : undefined}
              placeholder={f.label}
              value={filters[f.key] ?? ""}
              onCommit={(v) => set({ [f.key]: f.key === "pr" ? (normalizePr(v) ?? v.trim()) : v.trim() }, true)}
              className="filter-small"
            />
          ))}
          <label className="check">
            <input type="checkbox" checked={filters.include_replayed === "true"} onChange={(e) => set({ include_replayed: e.target.checked ? "true" : undefined })} />
            Include replayed
          </label>
          {activeCount(filters) ? (
            <button type="button" className="btn btn-ghost btn-small" onClick={clear}>
              Clear all
            </button>
          ) : null}
        </div>
        {pr === null ? (
          <div className="notice notice-warn" role="status">
            “{filters.pr}” is not a PR number, so the PR filter is ignored.
          </div>
        ) : null}
        <Async state={audit} rows={10}>
          {({ items, total }) =>
            items.length ? (
              <>
                <AuditTable rows={items} />
                <Pager offset={offset} limit={LIMIT} total={total} onChange={(o) => set({ offset: String(o) })} />
              </>
            ) : (
              <Empty title={activeCount(filters) ? "No interventions match these filters." : "No interventions recorded yet."}>
                {activeCount(filters) ? (
                  <button type="button" className="btn btn-small" onClick={clear}>
                    Clear filters
                  </button>
                ) : (
                  <p>Interventions appear once a run with orbit_audit events is parsed.</p>
                )}
              </Empty>
            )
          }
        </Async>
      </section>
    </div>
  );
}
