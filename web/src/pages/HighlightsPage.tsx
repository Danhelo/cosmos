import { useState, type MouseEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Highlight, type HighlightFacets, type ProjectTag } from "../api";
import { DebouncedInput } from "../components/DebouncedInput";
import { HighlightCard, HighlightDialog, HighlighterIcon, TagChip, useProjectTags } from "../components/Highlights";
import { Pager } from "../components/Pager";
import { Async, Empty } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDismiss, useDocumentTitle, useMe, useMediaQuery } from "../hooks";
import { activeCount, toggleValue, type Filters } from "../lib/filters";
import { plural } from "../lib/format";
import { groupHighlights, tagColor, type GroupBy } from "../lib/highlights";
import { hasRole, projectPath, roleIn } from "../lib/projects";

const KEYS = ["tag", "run", "scenario", "author", "confirmed", "q", "group", "offset"] as const;
type Key = (typeof KEYS)[number];
const LIMIT = 100;
const MOCK = import.meta.env.VITE_MOCK === "1";
const FORMATS = [
  { format: "md", label: "Markdown", hint: "one section per tag, ready to paste into a write-up" },
  { format: "csv", label: "CSV", hint: "one row per highlight, for a spreadsheet" },
  { format: "jsonl", label: "JSON lines", hint: "one highlight per line, as the API lists it" },
] as const;

function FacetList({ name, label, entries, active, onToggle, render }: { name: string; label: string; entries: [string, number][]; active?: string; onToggle: (value?: string) => void; render?: (value: string) => ReactNode }) {
  if (active && !entries.some(([v]) => v === active)) entries = [[active, 0], ...entries];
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
                <span className="facet-value">{render ? render(value) : value}</span>
                <span className="facet-count">{count}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small pad">none yet</p>
      )}
    </section>
  );
}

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

function StatusFacet({ facets, active, onPick }: { facets?: HighlightFacets; active?: string; onPick: (value?: string) => void }) {
  const waiting = facets?.unconfirmed ?? 0;
  return (
    <section className="facet" aria-labelledby="facet-status">
      <h2 id="facet-status" className="side-heading">
        Status
      </h2>
      <ul className="pick-list facet-list">
        <li>
          <button type="button" className={!active ? "active" : ""} aria-pressed={!active} onClick={() => onPick(undefined)}>
            <span>On the board</span>
          </button>
        </li>
        <li>
          <button type="button" className={active === "false" ? "active" : ""} aria-pressed={active === "false"} onClick={() => onPick(active === "false" ? undefined : "false")} title="Proposed by agents or MCP clients: they count once a person confirms them">
            <span>Waiting for confirmation</span>
            <span className={`facet-count${waiting ? " facet-count-alert" : ""}`}>{waiting}</span>
          </button>
        </li>
        <li>
          <button type="button" className={active === "any" ? "active" : ""} aria-pressed={active === "any"} onClick={() => onPick(active === "any" ? undefined : "any")}>
            <span>Both</span>
          </button>
        </li>
      </ul>
    </section>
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
                  onEdit={onEdit}
                  onChanged={onChanged}
                  context={
                    by === "run" ? undefined : (
                      <p className="hl-context small muted">
                        <Link to={`/runs/${h.run_slug}`} className="mono">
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
  useDocumentTitle(`Highlights · ${projectName}`);
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const group: GroupBy = filters.group === "run" || filters.group === "none" ? filters.group : "tag";
  const query = { project, tag: filters.tag, run: filters.run, scenario: filters.scenario, author: filters.author, confirmed: filters.confirmed, q: filters.q };
  const board = useAsync(() => api.highlights({ ...query, facets: 1, limit: LIMIT, offset }), [JSON.stringify(query), offset]);
  const [fresh, setFresh] = useState(0);
  const tags = useProjectTags(project, fresh);
  const [editing, setEditing] = useState<Highlight>();
  const wide = useMediaQuery("(min-width: 861px)");
  const facets = board.data?.facets;
  const vocabulary = tags.data ?? [];
  const canTag = hasRole(roleIn(me, project), "uploader");
  const changed = () => {
    board.reload();
    setFresh((n) => n + 1);
  };
  const filterCount = activeCount(filters, ["offset", "group"]);
  const clear = () => set(Object.fromEntries(KEYS.filter((k) => k !== "group").map((k) => [k, undefined])) as Filters<Key>);
  return (
    <div className="page page-split">
      <aside className="sidebar" aria-label="Filters">
        <details className="facets-toggle" open={wide} key={String(wide)}>
          <summary className="btn btn-small">Filters{filterCount ? ` (${filterCount} active)` : ""}</summary>
          <div className="facets">
            <StatusFacet facets={facets} active={filters.confirmed} onPick={(v) => set({ confirmed: v })} />
            <FacetList
              name="tag"
              label="Tags"
              entries={Object.entries(facets?.tags ?? {})}
              active={filters.tag}
              onToggle={(v) => set({ tag: v })}
              render={(tag) => <TagChip tag={tag} color={tagColor(tag, vocabulary)} />}
            />
            <FacetList
              name="run"
              label="Runs"
              entries={(facets?.runs ?? []).map((r) => [r.slug, r.count])}
              active={filters.run}
              onToggle={(v) => set({ run: v })}
              render={(slug) => {
                const run = facets?.runs.find((r) => r.slug === slug);
                return run?.name ? <span title={slug}>{run.name}</span> : <span className="mono">{slug}</span>;
              }}
            />
            <FacetList name="scenario" label="Scenarios" entries={Object.entries(facets?.scenarios ?? {})} active={filters.scenario} onToggle={(v) => set({ scenario: v })} render={(s) => <span className="mono">{s}</span>} />
            <FacetList name="author" label="Authors" entries={Object.entries(facets?.authors ?? {})} active={filters.author} onToggle={(v) => set({ author: v })} render={(login) => <span>@{login}</span>} />
            {canTag ? (
              <p className="small pad">
                <Link to={projectPath(project, "/settings/tags")}>Edit the project&apos;s tags</Link>
              </p>
            ) : null}
          </div>
        </details>
      </aside>
      <section className="content" aria-labelledby="board-heading">
        <div className="page-head">
          <div>
            <p className="crumbs">{projectName}</p>
            <h1 id="board-heading">Highlights</h1>
          </div>
          <div className="head-actions">
            {board.data ? <span className="muted small hl-total">{plural(board.data.total, "highlight")}</span> : null}
            <ExportMenu query={query} total={board.data?.total ?? 0} />
          </div>
        </div>
        <div className="filters" role="group" aria-label="Search and group highlights">
          <DebouncedInput type="search" className="grow hl-search" aria-label="Search quotes and notes" placeholder="Search quotes and notes…" value={filters.q ?? ""} onCommit={(v) => set({ q: v.trim() || undefined }, true)} />
          <div className="segmented" role="radiogroup" aria-label="Group by">
            {(["tag", "run", "none"] as const).map((g) => (
              <button key={g} type="button" role="radio" aria-checked={group === g} className={group === g ? "active" : ""} onClick={() => set({ group: g === "tag" ? undefined : g, offset: filters.offset })}>
                {g === "tag" ? "By tag" : g === "run" ? "By run" : "Newest"}
              </button>
            ))}
          </div>
          {filterCount ? (
            <button type="button" className="btn btn-ghost btn-small" onClick={clear}>
              Clear filters
            </button>
          ) : null}
        </div>
        {filters.confirmed === "false" && board.data?.items.length ? (
          <p className="notice small" role="note">
            Agents and MCP clients propose highlights; they join the board and the exports once someone in the project confirms them.
          </p>
        ) : null}
        <Async state={board} rows={8}>
          {(page) =>
            page.items.length ? (
              <>
                <Groups items={page.items} by={group} vocabulary={vocabulary} onEdit={setEditing} onChanged={changed} />
                <Pager offset={offset} limit={LIMIT} total={page.total} onChange={(o) => set({ offset: String(o) })} />
              </>
            ) : filterCount ? (
              <Empty title="No highlights match these filters.">
                <button type="button" className="btn btn-small" onClick={clear}>
                  Clear filters
                </button>
              </Empty>
            ) : (
              <div className="hl-welcome">
                <span className="hl-welcome-icon" aria-hidden="true">
                  <HighlighterIcon size={22} />
                </span>
                <h2>Collect what you find</h2>
                <p>
                  Select text in any message of a transcript and press <strong>Highlight</strong> (or <kbd>h</kbd>). Give it tags like <code>auditor-leak</code> or{" "}
                  <code>realism-break</code> and a note: it lands here, grouped by tag, ready to export into a write-up.
                </p>
                <p>
                  <Link to={projectPath(project)} className="btn btn-small btn-primary">
                    Open a run
                  </Link>
                </p>
              </div>
            )
          }
        </Async>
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
