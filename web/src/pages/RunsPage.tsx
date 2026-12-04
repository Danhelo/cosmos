import { Link, useParams } from "react-router-dom";
import { api, type HealthLevel, type PrSummary, type ProjectTag, type RunSummary } from "../api";
import { Counts, PartialBadge, RunStatusBadge } from "../components/Badges";
import { DebouncedInput } from "../components/DebouncedInput";
import { TagList, useProjectTags } from "../components/Highlights";
import { FirstRun } from "../components/FirstRun";
import { Pager } from "../components/Pager";
import { Async, ErrorBox } from "../components/States";
import { LevelStar, StarStrip } from "../components/Stars";
import { Badge, Button, Callout, Checkbox, cx, EmptyState, FacetList, FilterBar, FilterChip, Icon, PageHeader, Select, Skeleton, useArrival, usePhone, type ActiveFilter, type Facet } from "../components/ui";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { adapterLabel, ADAPTER_ORDER, gridLabels } from "../lib/adapters";
import { activeCount, normalizePr, toggleValue } from "../lib/filters";
import { plural, timeAgo, truncate } from "../lib/format";
import { LEVEL_LABEL, levelCountsText, levelFromParam, levelParam } from "../lib/health";
import { useLivePoll } from "../components/livePoll";
import { listPollDelay, liveStrip } from "../lib/liveRun";
import { groupByStudy, studyRole, type RunGroup } from "../lib/studies";
import { hasRole, RUNS_KEYS } from "../lib/projects";
import { carriesLabel, splitTagQuery } from "../lib/tags";
import { breakable } from "../lib/wrap";
import { Term } from "../components/Term";

const LIMIT = 50;
const STATUSES = ["running", "ready", "parsing", "queued", "uploading", "failed"];
/** The health chips, worst first (the order people triage in). */
const CHIP_LEVELS: readonly HealthLevel[] = ["dirty", "notice", "clean"];

/** A pull request in the rail: its number, then how many commits and when it last ran. */
function prLabel(p: PrSummary) {
  return (
    <span className="pr-facet">
      <span className="mono">#{p.pr}</span>
      <span className="small muted">
        {plural(p.commits, "commit")} · {timeAgo(p.last_run_at)}
      </span>
    </span>
  );
}

function CommitList({ project, pr, sha, onSelect }: { project: string; pr: string; sha?: string; onSelect: (sha?: string) => void }) {
  const commits = useAsync(() => api.commits({ project, pr, limit: 100 }), [project, pr], { keepPrevious: true });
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

/** A run still parsing whose sample count is known: that many not-started stars in its strip. A live run's
 * strip (spec 21) is drawn from its counts instead. */
function pendingStars(run: RunSummary) {
  if (run.status === "running") return liveStrip(run) ? 1 : 0;
  return run.status === "parsing" && !run.stalled ? run.samples : 0;
}

/**
 * A run's samples as a star strip (docs/specs/18 2.3). A run that is not ready shows its status badge in the
 * strip's place, or, while parsing with a known sample count, that many not-started stars; a ready run without
 * health shows a dash. `total` adds the count (phones).
 */
function HealthCell({ run, total }: { run: RunSummary; total?: boolean }) {
  if (run.status === "ready") return <StarStrip counts={run.samples ? run.health?.samples : null} level={run.health?.level} total={total} />;
  // a live run: finished samples dim (no health yet), running in aurora, not started as dim rings
  const strip = run.status === "running" ? liveStrip(run) : null;
  if (strip) return <StarStrip counts={null} finished={strip.none} quiet={strip.quiet} running={strip.running} pending={strip.pending} total={total} />;
  const pending = pendingStars(run);
  if (pending) return <StarStrip counts={null} pending={pending} total={total} />;
  return <RunStatusBadge status={run.status} stalled={run.stalled} live={run.live} />;
}

/** The line under a run's name: its branch, its grid and its slug. */
function runSubtitle(run: RunSummary) {
  const labels = gridLabels(run.layout);
  const grid = run.scenarios.length ? `${plural(run.scenarios.length, labels.rows.toLowerCase())} × ${plural(run.conditions.length, labels.cols.toLowerCase())}` : null;
  return [run.branch, grid].filter(Boolean).join(" · ");
}

function RunRow({ run, tag, vocabulary }: { run: RunSummary; tag?: string; vocabulary?: readonly ProjectTag[] }) {
  const sub = runSubtitle(run);
  const inside = tag !== undefined && carriesLabel(run.tags, tag) === "inside";
  const health = run.status === "ready" ? run.health : null;
  // the status badge sits in the Health column on wide screens, unless that column draws not-started stars
  const statusInStrip = run.status !== "ready" && !pendingStars(run);
  return (
    <tr>
      <td className="hide-sm cell-health">
        <HealthCell run={run} />
      </td>
      <td className="cell-main">
        <div className="run-row-main">
          {/* phones: the run's level star in a slot of its own at the start of every row, so the eye runs down
              one column (the Health column is hidden there); the word is its accessible name */}
          <span className="run-row-lead" data-level={health?.level} title={health ? levelCountsText(health.samples) : undefined}>
            {health ? (
              <>
                <LevelStar level={health.level} />
                <span className="sr-only">{LEVEL_LABEL[health.level]}: </span>
              </>
            ) : null}
          </span>
          <div className="run-row-text">
            <div className="run-name">
              <Link to={`/runs/${run.slug}`} className="row-link">
                {run.pinned ? <Icon name="pin" size={14} className="run-pin" title="Pinned" /> : null}
                {run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>}
              </Link>
              {run.status !== "ready" || run.stalled ? (
                <span className={cx("run-status", statusInStrip && "show-sm")}>
                  <RunStatusBadge status={run.status} stalled={run.stalled} live={run.live} />
                </span>
              ) : null}
              {run.partial ? <PartialBadge /> : null}
              {run.warning_count ? (
                <Badge tone="notice" size="sm" title="The parser skipped or could not attribute some events; open the run for details">
                  {plural(run.warning_count, "warning")}
                </Badge>
              ) : null}
              {/* room for marks after the status (a later "steered · n"); empty today */}
              <span className="run-marks" />
            </div>
            {(health && run.samples) || pendingStars(run) ? (
              <div className="run-row-strip">
                <HealthCell run={run} total />
              </div>
            ) : null}
            {run.tags?.length || inside ? (
              <div className="run-row-tags">
                <TagList tags={run.tags ?? []} vocabulary={vocabulary} />
                {inside ? (
                  <Badge variant="outline" size="sm" className="run-tag-inside" title={`A sample, branch or message of this run carries ${tag}`}>
                    {tag} inside
                  </Badge>
                ) : null}
              </div>
            ) : null}
            <div className="run-sub small muted">
              {run.study ? <span>{studyRole(run.study)} · </span> : null}
              {sub ? <span>{sub} · </span> : null}
              <span className="mono">{run.slug}</span>
            </div>
          </div>
        </div>
      </td>
      <td className="hide-sm nowrap">
        {run.pr ? <span className="mono">#{run.pr}</span> : <span className="muted">–</span>}
        <div className="muted small mono">{run.short_sha ?? ""}</div>
      </td>
      <td className="num hide-sm">{run.samples || <span className="muted">–</span>}</td>
      <td className="num">
        <Counts applied={run.interventions.applied} rejected={run.interventions.rejected} />
      </td>
      <td className="small cell-uploaded" title={`${run.uploader ?? "unknown"} · ${run.created_at}`}>
        <span className="run-uploaded">
          {run.uploader ? <span className="run-uploader hide-sm">{run.uploader}</span> : null}
          <span className="nowrap muted">{timeAgo(run.created_at)}</span>
        </span>
      </td>
    </tr>
  );
}

/** A study's runs on this page, together under a row naming the study (spec 12 §12.1). */
function StudyGroup({ group, tag, vocabulary }: { group: RunGroup; tag?: string; vocabulary?: readonly ProjectTag[] }) {
  const study = group.study!;
  return (
    <>
      <tr className="runs-study-row">
        <th scope="rowgroup" colSpan={6}>
          <span className="runs-study-head">
            <Badge variant="outline" size="sm">
              <Term id="l2">L2 study</Term>
            </Badge>
            <Link to={`/studies/${encodeURIComponent(study.slug)}`}>{breakable(study.name)}</Link>
            <span className="muted small">{plural(group.runs.length, "run")} on this page</span>
          </span>
        </th>
      </tr>
      {group.runs.map((run) => (
        <RunRow key={run.slug} run={run} tag={tag} vocabulary={vocabulary} />
      ))}
    </>
  );
}

/** How many runs each health chip would list, with every other filter as it is (one count per level). */
function useHealthCounts(query: Record<string, string | undefined>) {
  const rest = { ...query, health: undefined, offset: undefined };
  const key = JSON.stringify(rest);
  return useAsync(async () => {
    const levels = [undefined, ...CHIP_LEVELS];
    const totals = await Promise.all(levels.map((health) => api.runs({ ...rest, health, limit: 1 }).then((p) => p.total)));
    return { all: totals[0]!, ...Object.fromEntries(CHIP_LEVELS.map((level, i) => [level, totals[i + 1]!])) } as Record<HealthLevel | "all", number>;
  }, [key], { keepPrevious: true });
}

export function RunsPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const role = me?.projects.find((p) => p.slug === project);
  const projectName = role?.name ?? project;
  useDocumentTitle("Runs", [projectName]);
  const phone = usePhone();
  const [filters, set] = useUrlFilters(RUNS_KEYS);
  const offset = Number(filters.offset ?? 0);
  const pr = normalizePr(filters.pr);
  // `tag:<name>` typed in the query box is the tag filter (it wins over More filters' Tag); the rest is the text
  const typed = splitTagQuery(filters.q ?? "");
  const tag = typed.tag ?? filters.tag;
  // the URL names a level by its label (`?health=problem`); the API takes its own word
  const level = levelFromParam(filters.health);
  const query = { ...filters, q: typed.tag ? typed.rest || undefined : filters.q, tag, pr: pr ?? undefined, health: level, project };
  const runs = useAsync(() => api.runs({ ...query, limit: LIMIT, offset }), [JSON.stringify(query)], { keepPrevious: true });
  // live rows (spec 21) move on: the page asks again every minute while one is shown, never otherwise
  useLivePoll((hidden) => listPollDelay(runs.data?.items, hidden), runs.reload);
  const counts = useHealthCounts(query);
  const prs = useAsync(() => api.prs(project), [project]);
  const vocabulary = useProjectTags(project);
  const tagChoices = (vocabulary.data ?? []).filter((t) => t.tagged || t.defined);
  const options = (pick: (r: RunSummary) => string[]) => [...new Set((runs.data?.items ?? []).flatMap(pick))].sort();
  const scenarios = options((r) => r.scenarios);
  const conditions = options((r) => r.conditions);
  if (filters.scenario && !scenarios.includes(filters.scenario)) scenarios.push(filters.scenario);
  if (filters.condition && !conditions.includes(filters.condition)) conditions.push(filters.condition);
  const clearAll = () => set(Object.fromEntries(RUNS_KEYS.map((k) => [k, undefined])));
  const filtering = activeCount(filters, ["offset", "q"]) > 0 || Boolean(filters.q);
  // a project without a run shows how to upload one; its filters and PR rail wait for the first run
  const empty = runs.data !== undefined && runs.data.total === 0 && !filtering;
  const arrive = useArrival(runs.data !== undefined, project);

  const prFacets: Facet[] = [{ value: "", label: "All runs" }, ...(prs.data?.items ?? []).map((p) => ({ value: String(p.pr), label: prLabel(p) }))];
  // while the counts load, each chip holds the width of its figures (the total's for All, one fewer for a level)
  // so More filters does not wrap onto a second row under the runs when they land
  const allDigits = String(runs.data?.total ?? 10).length;
  const held = (digits: number) => (counts.data || counts.error ? undefined : Math.max(1, digits));
  const healthChips = (
    <div className="health-chips chip-list" role="group" aria-label="Health">
      <FilterChip active={!level} onClick={() => set({ health: undefined })} count={counts.data?.all} countHeld={held(allDigits)}>
        All
      </FilterChip>
      {CHIP_LEVELS.map((l) => (
        <FilterChip key={l} active={level === l} onClick={() => set({ health: level === l ? undefined : levelParam(l) })} count={counts.data?.[l]} countHeld={held(allDigits - 1)} className={`health-chip health-chip-${l}`}>
          <LevelStar level={l} />
          {LEVEL_LABEL[l]}
        </FilterChip>
      ))}
    </div>
  );
  const prSelect = (
    <Select aria-label="Pull request" value={pr ?? ""} onChange={(e) => set({ pr: e.target.value || undefined, sha: undefined })}>
      <option value="">All pull requests</option>
      {pr && !(prs.data?.items ?? []).some((p) => String(p.pr) === pr) ? <option value={pr}>#{pr}</option> : null}
      {(prs.data?.items ?? []).map((p) => (
        <option key={p.pr} value={String(p.pr)}>
          #{p.pr} · {plural(p.commits, "commit")} · {timeAgo(p.last_run_at)}
        </option>
      ))}
    </Select>
  );
  const controls = (
    <>
      {phone ? prSelect : null}
      <Select aria-label="Scenario" value={filters.scenario ?? ""} onChange={(e) => set({ scenario: e.target.value })}>
        <option value="">All scenarios</option>
        {scenarios.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      <Select aria-label="Condition" value={filters.condition ?? ""} onChange={(e) => set({ condition: e.target.value })}>
        <option value="">All conditions</option>
        {conditions.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      {healthChips}
    </>
  );
  const more = (
    <>
      <Select aria-label="Framework" value={filters.adapter ?? ""} onChange={(e) => set({ adapter: e.target.value })}>
        <option value="">Any framework</option>
        {ADAPTER_ORDER.map((name) => (
          <option key={name} value={name}>
            {adapterLabel(name)}
          </option>
        ))}
      </Select>
      <Select aria-label="Status" value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value })}>
        <option value="">Any status</option>
        {STATUSES.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      <Select aria-label="Tag" value={filters.tag ?? ""} onChange={(e) => set({ tag: e.target.value })}>
        <option value="">Any tag</option>
        {filters.tag && !tagChoices.some((t) => t.tag === filters.tag) ? <option value={filters.tag}>{filters.tag}</option> : null}
        {tagChoices.map((t) => (
          <option key={t.tag} value={t.tag}>
            {t.tag}
            {t.tagged ? ` (${t.tagged})` : ""}
          </option>
        ))}
      </Select>
      <Checkbox label="Has rejected ops" checked={filters.has_rejected === "true"} onChange={(e) => set({ has_rejected: e.target.checked ? "true" : undefined })} />
      <Checkbox label="Pinned" checked={filters.pinned === "true"} onChange={(e) => set({ pinned: e.target.checked ? "true" : undefined })} />
    </>
  );
  const active: ActiveFilter[] = [
    ...(pr ? [{ key: "pr", label: `PR #${pr}`, onRemove: () => set({ pr: undefined, sha: undefined }) }] : []),
    ...(filters.sha ? [{ key: "sha", label: <span className="mono">{filters.sha.slice(0, 7)}</span>, onRemove: () => set({ sha: undefined }) }] : []),
    ...(filters.scenario ? [{ key: "scenario", label: filters.scenario, onRemove: () => set({ scenario: undefined }) }] : []),
    ...(filters.condition ? [{ key: "condition", label: filters.condition, onRemove: () => set({ condition: undefined }) }] : []),
    ...(level ? [{ key: "health", label: LEVEL_LABEL[level], onRemove: () => set({ health: undefined }) }] : []),
    ...(filters.adapter ? [{ key: "adapter", label: adapterLabel(filters.adapter), onRemove: () => set({ adapter: undefined }) }] : []),
    ...(filters.status ? [{ key: "status", label: filters.status, onRemove: () => set({ status: undefined }) }] : []),
    ...(filters.has_rejected ? [{ key: "has_rejected", label: "has rejected ops", onRemove: () => set({ has_rejected: undefined }) }] : []),
    ...(filters.pinned ? [{ key: "pinned", label: "pinned", onRemove: () => set({ pinned: undefined }) }] : []),
    ...(tag ? [{ key: "tag", label: <span className="mono">tag:{tag}</span>, onRemove: () => set(typed.tag ? { q: typed.rest, tag: undefined } : { tag: undefined }) }] : []),
  ];
  const moreCount = [filters.adapter, filters.status, filters.has_rejected, filters.pinned, filters.tag].filter(Boolean).length;

  let body;
  if (runs.error) body = <ErrorBox error={runs.error} onRetry={runs.reload} />;
  else if (!runs.data) body = <Skeleton variant="table" rows={8} label="Loading the runs" />;
  else if (empty) {
    body = (
      <div className={cx("runs-empty", arrive)}>
        <EmptyState drawing="first" heading="h2" title={<span id="first-run-heading">No runs yet</span>} className="runs-empty-label" />
        <FirstRun project={project} canUpload={hasRole(role?.role, "uploader")} labelledBy="first-run-heading" />
      </div>
    );
  } else if (!runs.data.items.length) {
    body = (
      <EmptyState
        drawing="nomatch"
        title="No runs match"
        className={arrive}
        action={
          <Button size="sm" onClick={clearAll}>
            Clear filters
          </Button>
        }
      >
        No runs match these filters.
      </EmptyState>
    );
  } else {
    const { items, total } = runs.data;
    body = (
      <div className={arrive}>
        <div className="table-wrap">
          <table className="table runs-table">
            <thead>
              <tr>
                <th scope="col" className="hide-sm cell-health">
                  Health
                </th>
                <th scope="col">Run</th>
                <th scope="col" className="hide-sm">
                  PR / commit
                </th>
                <th scope="col" className="num hide-sm">
                  Samples
                </th>
                <th scope="col" className="num" title="applied / rejected interventions">
                  Ops ✓/✗
                </th>
                <th scope="col">Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {groupByStudy(items).map((group) =>
                group.study ? (
                  <StudyGroup key={`study-${group.study.slug}`} group={group} tag={tag} vocabulary={vocabulary.data} />
                ) : (
                  <RunRow key={group.runs[0]!.slug} run={group.runs[0]!} tag={tag} vocabulary={vocabulary.data} />
                ),
              )}
            </tbody>
          </table>
        </div>
        <Pager offset={offset} limit={LIMIT} total={total} onChange={(o) => set({ offset: String(o) })} />
      </div>
    );
  }

  return (
    <div className={empty ? "page page-reading runs-page" : "page page-split runs-page"}>
      {!empty && !phone ? (
        <aside className="sidebar runs-rail" aria-label="Pull requests">
          {prs.data ? (
            <FacetList label="Pull requests" facets={prFacets} value={pr ?? ""} onPick={(next) => set({ pr: next || undefined, sha: undefined })} className="pr-facets" />
          ) : (
            <Async state={prs} rows={3}>
              {() => null}
            </Async>
          )}
          {prs.data && !prs.data.items.length ? <p className="muted small pad">No pull requests yet.</p> : null}
          {pr ? <CommitList project={project} pr={pr} sha={filters.sha} onSelect={(sha) => set({ sha })} /> : null}
        </aside>
      ) : null}
      <section className="content" aria-label="Runs">
        <PageHeader title="Runs" live meta={runs.data && !empty ? [filtering ? `${plural(runs.data.total, "run")} match` : plural(runs.data.total, "run")] : undefined} metaLoading={!runs.data && !runs.error} />
        {pr === null ? (
          <Callout tone="notice" role="status" className="runs-bad-pr">
            “{filters.pr}” is not a PR number, so it is ignored.{" "}
            <button type="button" className="link-button" onClick={() => set({ pr: undefined })}>
              Clear it
            </button>
          </Callout>
        ) : null}
        {empty ? null : (
          <FilterBar
            className="runs-filters"
            label="Filter runs"
            query={<DebouncedInput type="search" aria-label="Filter by name, slug, branch or tag:name" placeholder="Name, or tag:…" value={filters.q ?? ""} onCommit={(q) => set({ q }, true)} />}
            controls={controls}
            more={more}
            moreCount={moreCount}
            active={active}
            count={active.length}
            onClear={active.length || moreCount ? clearAll : undefined}
          />
        )}
        {body}
      </section>
    </div>
  );
}
