import { useState, type MouseEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Highlight, type HighlightFacets, type ProjectTag } from "../api";
import { DebouncedInput } from "../components/DebouncedInput";
import { HighlightCard, HighlightDialog, TagChip, useProjectTags } from "../components/Highlights";
import { Pager } from "../components/Pager";
import { Async, Loading } from "../components/States";
import { Button, ButtonLink, EmptyDrawing, EmptyState, FacetList, FilterBar, PageHeader, Segmented, useArrival, usePhone, type Facet } from "../components/ui";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDismiss, useDocumentTitle, useMe } from "../hooks";
import { activeCount, type Filters } from "../lib/filters";
import { plural } from "../lib/format";
import { groupHighlights, tagColor, type GroupBy } from "../lib/highlights";
import { hasRole, projectPath, roleIn, runsPath } from "../lib/projects";

const KEYS = ["tag", "run", "scenario", "author", "confirmed", "q", "group", "offset"] as const;
type Key = (typeof KEYS)[number];
const LIMIT = 100;
const MOCK = import.meta.env.VITE_MOCK === "1";
const FORMATS = [
  { format: "md", label: "Markdown", hint: "one section per tag, ready to paste into a write-up" },
  { format: "csv", label: "CSV", hint: "one row per highlight, for a spreadsheet" },
  { format: "jsonl", label: "JSON lines", hint: "one highlight per line, as the API lists it" },
] as const;

/** Export links for the same filters; in mock mode the file is made in the browser. */
function ExportMenu({ query, total }: { query: Record<string, string | undefined>; total: number }) {
  const ref = useDismiss<HTMLDetailsElement>();
  const mockDownload = async (event: MouseEvent, format: string) => {
    if (!MOCK) return;
    event.preventDefault();
    const { mockExport } = await import("../mock/server");
    const file = mockExport({ ...query, format });
    const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: file.name });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <details className="export-menu" ref={ref}>
      <summary className="btn btn-small" aria-label="Export these highlights">
        Export
        <svg className="chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="menu export-list">
        <div className="menu-meta">{plural(Math.min(total, 5000), "highlight")} with these filters</div>
        {FORMATS.map((f) => (
          <a key={f.format} href={api.highlightExportUrl({ ...query, format: f.format })} download onClick={(e) => mockDownload(e, f.format)}>
            <strong>{f.label}</strong>
            <span className="muted small">{f.hint}</span>
          </a>
        ))}
      </div>
    </details>
  );
}

/** Tags, runs, scenarios and authors: a kit FacetList each (the active value kept even when the page has none). */
function facetsOf(entries: [string, number][], active: string | undefined, render?: (value: string) => ReactNode): Facet[] {
  const list = active && !entries.some(([v]) => v === active) ? [[active, 0] as [string, number], ...entries] : entries;
  return list.map(([value, count]) => ({ value, count, label: render ? render(value) : value }));
}

/** The board's filters: status, tags, runs, scenarios, authors (the rail on wide screens, the Filters sheet on
 * phones). */
function Facets({ facets, filters, set, vocabulary, project, canTag }: { facets?: HighlightFacets; filters: Filters<Key>; set: (patch: Filters<Key>) => void; vocabulary: ProjectTag[]; project: string; canTag: boolean }) {
  const waiting = facets?.unconfirmed ?? 0;
  const none = <p className="muted small pad">none yet</p>;
  const section = (label: string, list: Facet[], value: string | undefined, onPick: (v: string | undefined) => void) =>
    list.length ? (
      <FacetList label={label} facets={list} value={value} onPick={onPick} />
    ) : (
      <section className="facet-section" aria-label={label}>
        <h2 className="side-heading">{label}</h2>
        {none}
      </section>
    );
  const runs = facets?.runs ?? [];
  return (
    <div className="facets">
      <FacetList
        label="Status"
        facets={[
          { value: "board", label: "On the board" },
          // proposals by agents or MCP clients: they count once a person confirms them
          { value: "false", label: "Waiting for confirmation", count: waiting, alert: waiting > 0 },
          { value: "any", label: "Both" },
        ]}
        value={filters.confirmed ?? "board"}
        onPick={(v) => set({ confirmed: v === "board" || v === undefined ? undefined : v })}
      />
      {section(
        "Tags",
        facetsOf(Object.entries(facets?.tags ?? {}), filters.tag, (tag) => <TagChip tag={tag} color={tagColor(tag, vocabulary)} />),
        filters.tag,
        (v) => set({ tag: v }),
      )}
      {section(
        "Runs",
        facetsOf(
          runs.map((r) => [r.slug, r.count]),
          filters.run,
          (slug) => {
            const run = runs.find((r) => r.slug === slug);
            return run?.name ? <span title={slug}>{run.name}</span> : <span className="mono">{slug}</span>;
          },
        ),
        filters.run,
        (v) => set({ run: v }),
      )}
      {section("Scenarios", facetsOf(Object.entries(facets?.scenarios ?? {}), filters.scenario, (sc) => <span className="mono">{sc}</span>), filters.scenario, (v) => set({ scenario: v }))}
      {section("Authors", facetsOf(Object.entries(facets?.authors ?? {}), filters.author, (login) => <span>@{login}</span>), filters.author, (v) => set({ author: v }))}
      {canTag ? (
        <p className="small pad">
          <Link to={projectPath(project, "/settings/tags")}>Edit the project&apos;s tags</Link>
        </p>
      ) : null}
    </div>
  );
}

function Groups({ items, by, vocabulary, onEdit, onChanged }: { items: Highlight[]; by: GroupBy; vocabulary: ProjectTag[]; onEdit: (h: Highlight) => void; onChanged: () => void }) {
  const groups = groupHighlights(items, by, vocabulary);
  return (
    <>
      {groups.map((group) => (
        <section key={group.key} className="hl-group" aria-labelledby={`group-${group.key}`}>
          <header className="hl-group-head" id={`group-${group.key}`}>
            {by === "tag" && group.color ? <TagChip tag={group.label} color={group.color} /> : by === "tag" ? <span className="hl-untagged">{group.label}</span> : <h2 className="hl-group-title">{by === "run" ? <Link to={`/runs/${group.key}`}>{group.label}</Link> : group.label}</h2>}
            <span className="muted small">{plural(group.items.length, "highlight")}</span>
            {group.description ? <span className="muted small hl-group-desc">{group.description}</span> : null}
          </header>
          <ol className="hl-grid">
            {group.items.map((h) => (
              <li key={`${group.key}-${h.id}`}>
                <HighlightCard
                  item={h}
                  vocabulary={vocabulary}
                  groupTag={by === "tag" ? group.key : undefined}
                  quoteBy={h.message_author ? { author: h.message_author } : undefined}
                  onEdit={onEdit}
                  onChanged={onChanged}
                  context={
                    by === "run" ? undefined : (
                      <p className="hl-context small muted">
                        {/* metadata, quieter than the note and tags the board is for: muted until hovered */}
                        <Link to={`/runs/${h.run_slug}`} className="hl-run" title={`Run ${h.run_slug}`}>
                          {h.run_name || h.run_slug}
                        </Link>
                      </p>
                    )
                  }
                />
              </li>
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}

/** `/p/:project/highlights`: the project's highlights board, filtered, grouped and exported. */
export function HighlightsPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  useDocumentTitle("Highlights", [projectName]);
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const group: GroupBy = filters.group === "run" || filters.group === "none" ? filters.group : "tag";
  const query = { project, tag: filters.tag, run: filters.run, scenario: filters.scenario, author: filters.author, confirmed: filters.confirmed, q: filters.q };
  const board = useAsync(() => api.highlights({ ...query, facets: 1, limit: LIMIT, offset }), [JSON.stringify(query), offset], { keepPrevious: true });
  const [fresh, setFresh] = useState(0);
  const tags = useProjectTags(project, fresh);
  const [editing, setEditing] = useState<Highlight>();
  const phone = usePhone();
  const facets = board.data?.facets;
  const vocabulary = tags.data ?? [];
  const canTag = hasRole(roleIn(me, project), "uploader");
  const changed = () => {
    board.reload();
    setFresh((n) => n + 1);
  };
  const filterCount = activeCount(filters, ["offset", "group"]);
  const arrive = useArrival(board.data !== undefined, project);
  const clear = () => set(Object.fromEntries(KEYS.filter((k) => k !== "group").map((k) => [k, undefined])) as Filters<Key>);
  const search = <DebouncedInput type="search" className="grow hl-search" aria-label="Search quotes and notes" placeholder="Search quotes and notes…" value={filters.q ?? ""} onCommit={(v) => set({ q: v.trim() || undefined }, true)} />;
  const facetsPanel = <Facets facets={facets} filters={filters} set={set} vocabulary={vocabulary} project={project} canTag={canTag} />;
  const groupBy = (
    <Segmented
      label="Group by"
      className="hl-group-by"
      value={group}
      options={[
        { value: "tag", label: "By tag" },
        { value: "run", label: "By run" },
        { value: "none", label: "Newest" },
      ]}
      onChange={(g) => set({ group: g === "tag" ? undefined : g, offset: filters.offset })}
    />
  );
  return (
    <div className={phone ? "page hl-page" : "page page-split hl-page"}>
      {/* the filters: a rail on wide screens; on phones the kit's "Filters (n)" sheet under the title */}
      {!phone ? (
        <aside className="sidebar hl-rail" aria-label="Filters">
          {facetsPanel}
        </aside>
      ) : null}
      <section className="content" aria-labelledby="board-heading">
        {/* as Runs and Interventions: no crumbs (the switcher names the project), the count on the meta line */}
        <PageHeader compact live title={<span id="board-heading">Highlights</span>} meta={board.data ? [plural(board.data.total, "highlight")] : undefined} metaLoading={!board.data && !board.error} actions={<ExportMenu query={query} total={board.data?.total ?? 0} />} />
        {phone ? (
          <>
            <FilterBar label="Filter highlights" query={search} controls={facetsPanel} count={filterCount} onClear={filterCount ? clear : undefined} />
            <div className="filters hl-board-view">{groupBy}</div>
          </>
        ) : (
          <div className="filters" role="group" aria-label="Search and group highlights">
            {search}
            {groupBy}
            {filterCount ? (
              <Button variant="ghost" size="sm" onClick={clear}>
                Clear filters
              </Button>
            ) : null}
          </div>
        )}
        {filters.confirmed === "false" && board.data?.items.length ? (
          <p className="notice small" role="note">
            Agents and MCP clients propose highlights; they join the board and the exports once someone in the project confirms them.
          </p>
        ) : null}
        <div className={arrive}>
          <Async state={board} rows={8}>
            {(page) =>
              /* grouped by tag, the groups' names, order and descriptions come from the vocabulary: hold the rows until it lands */
              page.items.length && group === "tag" && tags.data === undefined && !tags.error ? (
                <Loading rows={8} />
              ) : page.items.length ? (
                <>
                  <Groups items={page.items} by={group} vocabulary={vocabulary} onEdit={setEditing} onChanged={changed} />
                  <Pager offset={offset} limit={LIMIT} total={page.total} onChange={(o) => set({ offset: String(o) })} />
                </>
              ) : filterCount ? (
                <EmptyState
                  drawing="nomatch"
                  title="No highlights match"
                  action={
                    <Button size="sm" onClick={clear}>
                      Clear filters
                    </Button>
                  }
                >
                  No highlights match these filters.
                </EmptyState>
              ) : (
                <div className="hl-welcome">
                  <span className="empty-state-icon" aria-hidden="true">
                    <EmptyDrawing name="first" />
                  </span>
                  <h2>Collect what you find</h2>
                  <p>
                    Select text in any message of a transcript and press <strong>Highlight</strong> (or <kbd>h</kbd>). Give it tags like <code>auditor-leak</code> or{" "}
                    <code>realism-break</code> and a note: it lands here, grouped by tag, ready to export into a write-up.
                  </p>
                  <p>
                    <ButtonLink to={runsPath(project)} size="sm" variant="primary">
                      Open a run
                    </ButtonLink>
                  </p>
                </div>
              )
            }
          </Async>
        </div>
      </section>
      {editing ? (
        <HighlightDialog
          project={project}
          editing={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            changed();
          }}
        />
      ) : null}
    </div>
  );
}
