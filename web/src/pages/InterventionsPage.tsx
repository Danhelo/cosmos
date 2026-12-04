import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type AuditRow } from "../api";
import { AuthorChip, OutcomeBadge } from "../components/Badges";
import { DebouncedInput } from "../components/DebouncedInput";
import { Pager } from "../components/Pager";
import { Async } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { glossaryHref } from "../lib/glossary";
import { Button, Callout, Checkbox, EmptyState, FacetList, FilterBar, PageHeader, PHONE_QUERY, Select, useArrival, useMediaQuery, type ActiveFilter, type Facet } from "../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { offSeatTitle } from "../lib/events";
import { normalizePr, type Filters } from "../lib/filters";
import { plural } from "../lib/format";
import { momentHref } from "../lib/links";
import { queryFromParams, runnable } from "../lib/searchQuery";
import { cellOptions, CellSelect, RunCombobox, runLabel, SAVED_AS_ID, SaveSearch, useProjectRuns, useSavedFacets, useSavedSearches } from "./SearchShared";
import { Term } from "../components/Term";

const KEYS = ["q", "run", "pr", "sha", "scenario", "condition", "op", "outcome", "actor", "off_seat", "include_replayed", "offset"] as const;
type Key = (typeof KEYS)[number];
const LIMIT = 100;
/** The left rail's facets, with the values the page shows before the counts arrive. */
const FACETS: { key: "op" | "outcome" | "actor" | "off_seat"; label: string; fallback: string[] }[] = [
  { key: "op", label: "Operation", fallback: [] },
  { key: "outcome", label: "Outcome", fallback: ["applied", "rejected"] },
  { key: "actor", label: "Actor", fallback: ["auditor"] },
  { key: "off_seat", label: "Off-seat", fallback: ["true", "false"] },
];

function facetLabel(key: Key, value: string): string {
  if (key === "off_seat") return value === "true" ? "off-seat" : "seat / global";
  return value;
}

function facetValues(key: (typeof FACETS)[number]["key"], counts: Record<string, number> | undefined, fallback: string[], active?: string): Facet[] {
  const entries: [string, number | undefined][] = counts ? Object.entries(counts).sort((x, y) => y[1] - x[1]) : fallback.map((v) => [v, undefined]);
  if (active && !entries.some(([v]) => v === active)) entries.unshift([active, 0]);
  return entries.map(([value, count]) => ({ value, count, label: key === "op" ? <span className="mono">{value}</span> : facetLabel(key, value) }));
}

/** The interventions as a table (cards on phones): where each happened (the cell, and under it the run by its
 * name, unless the table is the run's own: `hideRun`, with the branch and revision), the op, its outcome, who and
 * why (the reason in two lines at most, the whole of it in its title). The row opens the moment. */
export function AuditTable({ rows, hideRun = false }: { rows: AuditRow[]; hideRun?: boolean }) {
  const navigate = useNavigate();
  return (
    <div className="table-wrap">
      <table className="table audit-table table-stack">
        <thead>
          <tr>
            <th scope="col">
              <Term id="revision">Moment</Term>
            </th>
            <th scope="col">
              <Term id="intervention">Op</Term>
            </th>
            <th scope="col">
              <Term id="ops-applied-rejected">Outcome</Term>
            </th>
            <th scope="col">Author → agents</th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const href = momentHref(row.sample_id, row.branch_key, row.revision, row.replayed);
            return (
              <tr key={`${row.run_slug}-${row.id}`} className="click-row" onClick={(e) => !(e.target as HTMLElement).closest("a") && navigate(href)}>
                <td className="cell-moment">
                  <span className="audit-moment mono">
                    <Link to={href}>
                      {row.scenario}/{row.condition}/e{row.epoch}
                    </Link>
                    <span className="audit-where">
                      {hideRun ? null : (
                        <>
                          <span className="audit-run" title={`Run ${row.run_slug}`}>
                            {row.run_name ?? row.run_slug}
                          </span>
                          {" · "}
                        </>
                      )}
                      {row.branch_key} · r{row.revision}
                    </span>
                  </span>
                </td>
                <td className="cell-op" data-label="Op">
                  <span className="audit-op">
                    <span className="mono" title={row.boundary.replace(/_/g, " ")}>
                      {row.op}
                    </span>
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
                  </span>
                </td>
                <td className="cell-outcome" data-label="Outcome">
                  <OutcomeBadge outcome={row.outcome} />
                </td>
                <td className="cell-author" data-label="By">
                  <span>
                    {row.author ? <AuthorChip author={row.author} /> : <span className="small">{row.actor}</span>}
                    {row.agents.length ? <span className="small muted audit-agents"> → {row.agents.join(", ")}</span> : null}
                  </span>
                </td>
                <td className="cell-reason" data-label="Reason" title={row.reason || undefined}>
                  {row.reason ? <span className="audit-reason">{row.reason}</span> : <span className="muted">–</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The project's interventions: the facets (operation, outcome, actor, off-seat) and the saved event searches in
 * the left rail, the words, the run, PR, scenario and condition in the filter bar, and "Save search". The
 * search page's "Search interventions" lands here with its words, run and cell.
 */
export function InterventionsPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  useDocumentTitle("Interventions", [projectName]);
  const phone = useMediaQuery(PHONE_QUERY);
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const pr = normalizePr(filters.pr);
  const query = { ...filters, pr: pr ?? undefined, project };
  const audit = useAsync(() => api.interventions({ ...query, limit: LIMIT, offset }), [JSON.stringify(query)], { keepPrevious: true });
  const facets = audit.data?.facets;
  const runs = useProjectRuns(project);
  const prs = useAsync(() => api.prs(project), [project]);
  // what "Save search" stores: the event search's fields (a PR, a commit and replayed ops are not among them)
  const search = queryFromParams(new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined)), mode: "events" } as Record<string, string>));
  const saved = useSavedSearches(project, "events", search);
  const savedFacets = useSavedFacets(project, saved.items, saved.reload);
  const unsaved = [pr ? "the PR" : "", filters.sha ? "the commit" : "", filters.include_replayed ? "replayed ops" : ""].filter(Boolean);
  const clear = () => set(Object.fromEntries(KEYS.map((k) => [k, undefined])) as Filters<Key>);

  const prSelect = (
    <Select aria-label="Pull request" value={pr ?? ""} onChange={(e) => set({ pr: e.target.value || undefined, sha: undefined })}>
      <option value="">All pull requests</option>
      {pr && !(prs.data?.items ?? []).some((p) => String(p.pr) === pr) ? <option value={pr}>#{pr}</option> : null}
      {(prs.data?.items ?? []).map((p) => (
        <option key={p.pr} value={String(p.pr)}>
          #{p.pr}
        </option>
      ))}
    </Select>
  );
  // three inline controls beside the query (the pull request is under More filters), so the row fits at 1280
  const controls = (
    <>
      <RunCombobox runs={runs} value={filters.run} onCommit={(run) => set({ run }, true)} />
      <CellSelect label="Scenario" any="All scenarios" options={cellOptions(runs, "scenarios", filters.scenario)} value={filters.scenario} onChange={(scenario) => set({ scenario })} />
      <CellSelect label="Condition" any="All conditions" options={cellOptions(runs, "conditions", filters.condition)} value={filters.condition} onChange={(condition) => set({ condition })} />
    </>
  );
  // the facets and the saved searches: the left rail, or the filter sheet on a phone
  const rail = FACETS.map((f, i) => (
    <FacetList
      key={f.key}
      label={f.label}
      facets={facetValues(f.key, facets?.[f.key], f.fallback, filters[f.key])}
      value={filters[f.key]}
      onPick={(v) => set({ [f.key]: v })}
      // the operations come with the counts; the other sections have their values already
      loading={f.key === "op" && !facets && !audit.error ? 8 : undefined}
      className={i === FACETS.length - 1 ? "saved-searches" : undefined}
      {...(i === FACETS.length - 1 ? { saved: savedFacets.facets, savedValue: saved.current?.id, onPickSaved: savedFacets.open } : {})}
    />
  ));
  const more = (
    <>
      {prSelect}
      <DebouncedInput type="text" aria-label="Commit" placeholder="Commit sha…" value={filters.sha ?? ""} onCommit={(sha) => set({ sha: sha.trim() || undefined }, true)} className="filter-small" />
      <Checkbox label="Include replayed" checked={filters.include_replayed === "true"} onChange={(e) => set({ include_replayed: e.target.checked ? "true" : undefined })} />
      {phone ? rail : null}
    </>
  );
  const active: ActiveFilter[] = [
    ...(filters.run ? [{ key: "run", label: `run ${runLabel(runs, filters.run)}`, onRemove: () => set({ run: undefined }) }] : []),
    ...(pr ? [{ key: "pr", label: `PR #${pr}`, onRemove: () => set({ pr: undefined, sha: undefined }) }] : []),
    ...(filters.sha ? [{ key: "sha", label: <span className="mono">{filters.sha.slice(0, 7)}</span>, onRemove: () => set({ sha: undefined }) }] : []),
    ...(filters.scenario ? [{ key: "scenario", label: filters.scenario, onRemove: () => set({ scenario: undefined }) }] : []),
    ...(filters.condition ? [{ key: "condition", label: filters.condition, onRemove: () => set({ condition: undefined }) }] : []),
    ...FACETS.filter((f) => filters[f.key]).map((f) => ({ key: f.key, label: f.key === "op" ? <span className="mono">{filters[f.key]}</span> : facetLabel(f.key, filters[f.key]!), onRemove: () => set({ [f.key]: undefined }) })),
    ...(filters.include_replayed ? [{ key: "include_replayed", label: "with replayed", onRemove: () => set({ include_replayed: undefined }) }] : []),
  ];
  const filtering = active.length > 0 || Boolean(filters.q);
  const arrive = useArrival(audit.data !== undefined, project);
  const moreCount = [pr, filters.sha, filters.include_replayed, ...(phone ? FACETS.map((f) => filters[f.key]) : [])].filter(Boolean).length;

  return (
    <div className="page page-split interventions-page">
      {phone ? null : (
        <aside className="sidebar interventions-rail" aria-label="Facets and saved searches">
          {rail}
        </aside>
      )}
      <section className="content" aria-labelledby="audit-heading">
        <PageHeader
          live
          title={<span id="audit-heading">Interventions</span>}
          meta={[
            audit.data ? (filtering ? `${plural(audit.data.total, "intervention")} match` : plural(audit.data.total, "intervention")) : null,
            saved.current ? (
              <span key="saved" className="saved-as" id={SAVED_AS_ID}>
                Saved as <strong>{saved.current.name}</strong>
                {saved.current.notify ? " · watching new runs" : ""}
              </span>
            ) : null,
          ]}
          metaLoading={!audit.data && !audit.error}
          actions={runnable(search) && !saved.current ? <SaveSearch project={project} query={search} onSaved={saved.reload} note={unsaved.length ? `The search keeps its words, run, cell and facets, not ${unsaved.join(" or ")}.` : undefined} /> : undefined}
        />
        {pr === null ? (
          <Callout tone="notice" role="status" className="runs-bad-pr">
            “{filters.pr}” is not a PR number, so it is ignored.
          </Callout>
        ) : null}
        <FilterBar
          className="audit-filters"
          label="Filter interventions"
          query={<DebouncedInput type="search" aria-label="Words in an op's reason, payload or text" placeholder="Words in a reason or text…" value={filters.q ?? ""} onCommit={(q) => set({ q: q.trim() || undefined }, true)} />}
          controls={controls}
          more={more}
          moreCount={moreCount}
          active={active}
          count={active.length}
          onClear={active.length || moreCount ? clear : undefined}
        />
        <div className={arrive}>
          <Async state={audit} rows={10}>
            {({ items, total }) =>
              items.length ? (
                <>
                  <AuditTable rows={items} />
                  <Pager offset={offset} limit={LIMIT} total={total} onChange={(o) => set({ offset: String(o) })} />
                </>
              ) : filtering ? (
                <EmptyState
                  drawing="nomatch"
                  title="No interventions match"
                  action={
                    <Button size="sm" onClick={clear}>
                      Clear filters
                    </Button>
                  }
                >
                  No interventions match these filters.
                </EmptyState>
              ) : (
                <EmptyState
                  drawing="first"
                  title="No interventions in this project"
                  action={
                    <Link to={glossaryHref("intervention")}>What an intervention is</Link>
                  }
                >
                  An intervention is a change an automated auditor made to a run while it ran: rewriting a message, injecting one, rolling back. Runs from an auditing
                  framework such as orbit_audit record them, and they are listed here. Plain Inspect runs have none, so this page stays empty for them.
                </EmptyState>
              )
            }
          </Async>
        </div>
      </section>
    </div>
  );
}
