import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { api, type SearchHit, type SearchQuery, type SearchResult } from "../api";
import { AuthorChip } from "../components/Badges";
import { Async } from "../components/States";
import { Button, ButtonLink, DisclosureIcon, EmptyState, FacetList, FilterBar, FilterChip, PageHeader, Select, useArrival, usePhone, type ActiveFilter, type Facet } from "../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { plural } from "../lib/format";
import { headlineParts, highlightParts, snippet, type Part } from "../lib/highlight";
import { messageHref } from "../lib/links";
import { projectPath } from "../lib/projects";
import { AUTHOR_LABELS, DEFAULT_AUTHOR, eventParams, pageParams, pageQuery, queryFromParams, runnable } from "../lib/searchQuery";
import { splitTagQuery } from "../lib/tags";
import { cellOptions, CellSelect, RunCombobox, runLabel, SAVED_AS_ID, SaveSearch, useProjectRuns, useSavedFacets, useSavedSearches } from "./SearchShared";

const LIMIT = 100;

type Author = NonNullable<SearchQuery["author"]>;
/** The rail's authors, the page's default first. */
const AUTHORS: [Author, string][] = [
  ["agents-and-auditor", "Agents and auditor"],
  ["agent", "Agents' own words"],
  ["auditor-as", "Auditor as an agent"],
  ["auditor", "Auditor"],
];
/** `author=any`: every author, the system prompts, user turns and tool results too. */
const EVERYONE = "Everyone, with system and user";
const KINDS: [string, string][] = [
  ["", "All messages"],
  ["channel", "Channel posts"],
  ["chat", "Model chat"],
];

/** The server's headline (stemmed matches marked) when present, else a client-side snippet. */
function hitParts(hit: SearchHit, query: string): Part[] {
  if (hit.headline) return headlineParts(hit.headline.replace(/\s+/g, " "));
  return highlightParts(snippet(hit.message.content, query), query);
}

function Highlighted({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
    </>
  );
}

/** Where a hit is: its run (by name), cell and epoch, branch and message number. */
function HitWhere({ hit }: { hit: SearchHit }) {
  return (
    <Link to={messageHref(hit.sample_id, hit.branch_key, hit.message.kind, hit.message.seq)} className="hit-where">
      <span className="hit-run">{hit.run_name ?? <span className="mono">{hit.run_slug}</span>}</span>
      <span className="muted"> · </span>
      <span className="mono">
        {hit.scenario} / {hit.condition} / e{hit.epoch} · {hit.branch_key} #{hit.message.seq}
      </span>
    </Link>
  );
}

/** Hits with the same text (a prompt every sample was sent, a reply repeated across epochs), in rank order. */
function sameText(hits: SearchHit[]): SearchHit[][] {
  const groups = new Map<string, SearchHit[]>();
  for (const hit of hits) {
    const key = `${hit.message.author}\u0000${hit.message.content.trim().replace(/\s+/g, " ")}`;
    const group = groups.get(key);
    if (group) group.push(hit);
    else groups.set(key, [hit]);
  }
  return [...groups.values()];
}

function HitGroup({ hits, q }: { hits: SearchHit[]; q: string }) {
  const [first, ...rest] = hits as [SearchHit, ...SearchHit[]];
  const samples = new Set(hits.map((h) => h.sample_id)).size;
  return (
    <li className="search-hit">
      <div className="hit-head small">
        <HitWhere hit={first} />
        <AuthorChip author={first.message.author} />
        {first.run_name ? <span className="muted mono hit-slug">{first.run_slug}</span> : null}
      </div>
      <p className="hit-text">
        <Highlighted parts={hitParts(first, q)} />
      </p>
      {rest.length ? (
        <details className="hit-same">
          <summary className="small">
            <DisclosureIcon />
            {samples > 1 ? `Same text in ${samples} samples` : `Same text in ${hits.length} places of this sample`}
          </summary>
          <ul className="hit-same-list small">
            {rest.map((hit) => (
              <li key={`${hit.sample_id}-${hit.branch_key}-${hit.message.id}`}>
                <HitWhere hit={hit} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

type Patch = Partial<Record<string, string | undefined>>;

/** `/search?mode=events…` (saved event searches, their notifications): the Interventions page lists them. */
export function SearchPage() {
  const { project = "" } = useParams();
  const [params] = useSearchParams();
  if (params.get("mode") === "events") return <Navigate replace to={projectPath(project, `/interventions?${eventParams(queryFromParams(params)).toString()}`)} />;
  return <MessageSearch project={project} />;
}

function MessageSearch({ project }: { project: string }) {
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  const phone = usePhone();
  const [params, setParams] = useSearchParams();
  const query = pageQuery(params);
  const q = query.q ?? "";
  useDocumentTitle(q ? `Search: ${q}` : "Search", [projectName]);
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  const runs = useProjectRuns(project);
  const saved = useSavedSearches(project, "messages", query);
  const savedFacets = useSavedFacets(project, saved.items, saved.reload);
  // `tag:<name>` in the box narrows the hits to messages that carry it, or whose branch, sample or run does
  const typed = splitTagQuery(q);
  const words = typed.tag ? typed.rest : q;
  const results = useAsync(
    () => (words.trim() ? api.search({ ...query, q: words, tag: typed.tag ?? undefined, mode: undefined, project, limit: LIMIT }) : Promise.resolve<SearchResult>({ items: [] })),
    [pageParams(query).toString(), project],
    { keepPrevious: true },
  );
  /** Patch the URL (`undefined` removes a key). */
  const apply = (patch: Patch) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key);
      else next.set(key, value);
    }
    setParams(next);
  };
  const setAuthor = (author: string | undefined) => apply({ author: !author || author === DEFAULT_AUTHOR ? undefined : author });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    apply({ q: draft.trim() || undefined });
  };

  const hits = results.data?.items ?? [];
  // `any` (no author on the server) is the last item, so the rail and the "Include system/user" chip agree
  const authorFacets: Facet[] = [...AUTHORS.map(([value, label]) => ({ value, label })), { value: "any", label: EVERYONE }];
  const kindFacets: Facet[] = KINDS.map(([value, label]) => ({ value, label }));
  const agents = [...new Set([...hits.flatMap((h) => [h.message.agent, h.message.sender]), query.agent].filter((a): a is string => Boolean(a)))].sort();
  const everyone = !query.author;
  const includeChip = (
    <FilterChip active={everyone} onClick={() => setAuthor(everyone ? undefined : "any")} title="Also search the system prompts, the user turns and the tool results">
      Include system/user
    </FilterChip>
  );
  const authorSelect = (
    <Select aria-label="Author" value={query.author ?? "any"} onChange={(e) => setAuthor(e.target.value)}>
      {AUTHORS.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
      <option value="any">{EVERYONE}</option>
    </Select>
  );
  const controls = (
    <>
      <CellSelect label="Scenario" any="All scenarios" options={cellOptions(runs, "scenarios", query.scenario)} value={query.scenario} onChange={(scenario) => apply({ scenario })} />
      <CellSelect label="Condition" any="All conditions" options={cellOptions(runs, "conditions", query.condition)} value={query.condition} onChange={(condition) => apply({ condition })} />
      <Select aria-label="Agent" value={query.agent ?? ""} onChange={(e) => apply({ agent: e.target.value || undefined })}>
        <option value="">Any agent</option>
        {agents.map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </Select>
      {phone ? authorSelect : null}
      {includeChip}
    </>
  );
  // the message kinds and the saved searches: the left rail, or the filter sheet on a phone
  const kindsAndSaved = (
    <FacetList label="Messages" facets={kindFacets} value={query.kind ?? ""} onPick={(kind) => apply({ kind: kind || undefined })} className="saved-searches" saved={savedFacets.facets} savedLoading={saved.loading ? 1 : undefined} savedValue={saved.current?.id} onPickSaved={savedFacets.open} />
  );
  const more = (
    <>
      <RunCombobox runs={runs} value={query.run} onCommit={(run) => apply({ run })} />
      {phone ? kindsAndSaved : null}
    </>
  );
  const active: ActiveFilter[] = [
    ...(query.run ? [{ key: "run", label: `run ${runLabel(runs, query.run)}`, onRemove: () => apply({ run: undefined }) }] : []),
    ...(query.scenario ? [{ key: "scenario", label: query.scenario, onRemove: () => apply({ scenario: undefined }) }] : []),
    ...(query.condition ? [{ key: "condition", label: query.condition, onRemove: () => apply({ condition: undefined }) }] : []),
    ...(query.agent ? [{ key: "agent", label: `agent ${query.agent}`, onRemove: () => apply({ agent: undefined }) }] : []),
    ...(query.kind ? [{ key: "kind", label: query.kind === "chat" ? "model chat" : "channel posts", onRemove: () => apply({ kind: undefined }) }] : []),
    ...(typed.tag ? [{ key: "tag", label: <span className="mono">tag:{typed.tag}</span>, onRemove: () => apply({ q: typed.rest || undefined }) }] : []),
    ...(query.author !== DEFAULT_AUTHOR ? [{ key: "author", label: query.author ? `by ${AUTHOR_LABELS[query.author]}` : "with system and user", onRemove: () => setAuthor(undefined) }] : []),
  ];
  const narrowed = Boolean(query.run || query.scenario || query.condition || query.agent || query.kind || (query.author && query.author !== DEFAULT_AUTHOR));
  const interventions = projectPath(project, `/interventions?${eventParams({ mode: "events", q: query.q, run: query.run, scenario: query.scenario, condition: query.condition }).toString()}`);
  const result = results.data;
  const total = result?.total ?? hits.length;
  // the hits fade in once per query; a refetch for a filter keeps them still
  const arrive = useArrival(results.data !== undefined && !results.loading, q);
  // the meta line and "Save search" wait for the count and the saved searches together, each in a held place, so
  // the header and what sits under it stay put in whatever order the answers land
  const metaReady = !saved.loading && (!q || result !== undefined);

  return (
    <div className="page page-split search-page">
      {phone ? null : (
        <aside className="sidebar search-rail" aria-label="Author, messages and saved searches">
          <FacetList label="Author" facets={authorFacets} value={query.author ?? "any"} onPick={setAuthor} />
          {kindsAndSaved}
        </aside>
      )}
      <section className="content" aria-label="Search">
        <PageHeader
          live
          title="Search"
          metaLoading={!metaReady}
          meta={metaReady ? [
            result && q ? (total > hits.length ? `the best ${hits.length} of ${total.toLocaleString()} matching messages` : plural(total, "matching message")) : `Every message in every run of ${projectName}`,
            saved.current ? (
              <span key="saved" className="saved-as" id={SAVED_AS_ID}>
                Saved as <strong>{saved.current.name}</strong>
                {saved.current.notify ? " · watching new runs" : ""}
              </span>
            ) : null,
          ] : []}
          actions={
            <>
              {runnable(query) && saved.loading ? (
                <span className="save-search-held" aria-hidden="true">
                  <SaveSearch project={project} query={query} onSaved={saved.reload} />
                </span>
              ) : runnable(query) && !saved.current ? (
                <SaveSearch project={project} query={query} onSaved={saved.reload} />
              ) : null}
              <ButtonLink to={interventions} size="sm" variant="ghost" icon="filter" title="The auditor's interventions with these words, run and cell">
                Search interventions
              </ButtonLink>
            </>
          }
        />
        <form className="search-box" role="search" aria-label="Search messages" onSubmit={submit}>
          <label htmlFor="search-q" className="sr-only">
            Search query
          </label>
          <input id="search-q" type="search" data-shortcut="search" placeholder={'Words, "a phrase", -exclude'} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
          <Button type="submit" variant="primary">
            Search
          </Button>
        </form>
        <FilterBar className="search-filters" label="Filter messages" controls={controls} more={more} moreCount={[query.run, phone ? query.kind : null].filter(Boolean).length} active={active} count={active.length} onClear={active.length ? () => apply({ run: undefined, scenario: undefined, condition: undefined, agent: undefined, kind: undefined, author: undefined, ...(typed.tag ? { q: typed.rest || undefined } : {}) }) : undefined} />
        {!q.trim() ? (
          <EmptyState icon="search" title={`Search every message in every run of ${projectName}.`}>
            Full-text, websearch syntax: quotes for phrases, a leading minus to exclude. It reads what the agents and the auditor wrote; include the system and user messages with the chip. Save a search to hear about new runs with hits.
          </EmptyState>
        ) : (
          <div className={arrive}>
            <Async state={results} rows={6}>
              {(found) =>
                found.items.length ? (
                  <>
                    {total > found.items.length ? (
                      <p className="small muted search-more" role="status">
                        {total.toLocaleString()} messages match; these are the best {found.items.length}. {narrowed ? "Add more words to narrow it down." : "Add more words, or narrow it with the filters, to see the rest."}
                      </p>
                    ) : null}
                    <ol className="search-results">
                      {sameText(found.items).map((group) => (
                        <HitGroup key={`${group[0]!.sample_id}-${group[0]!.branch_key}-${group[0]!.message.id}`} hits={group} q={words} />
                      ))}
                    </ol>
                  </>
                ) : (
                  <EmptyState
                    drawing="nomatch"
                    title={`No messages match “${q}”`}
                    action={
                      query.author === DEFAULT_AUTHOR ? (
                        <Button size="sm" onClick={() => setAuthor("any")}>
                          Include system and user messages
                        </Button>
                      ) : undefined
                    }
                  />
                )
              }
            </Async>
          </div>
        )}
      </section>
    </div>
  );
}
