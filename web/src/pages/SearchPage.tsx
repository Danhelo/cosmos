import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, type SavedSearch, type SearchHit, type SearchQuery, type SearchResult } from "../api";
import { AuthorChip } from "../components/Badges";
import { BellIcon } from "../components/Bell";
import { DebouncedInput } from "../components/DebouncedInput";
import { Feedback, useAction } from "../components/Forms";
import { Pager } from "../components/Pager";
import { Async, Empty } from "../components/States";
import { useAsync, useDismiss, useDocumentTitle, useMe } from "../hooks";
import { headlineParts, highlightParts, snippet, type Part } from "../lib/highlight";
import { plural } from "../lib/format";
import { messageHref } from "../lib/links";
import { AUTHOR_LABELS, paramsFromQuery, queryChips, queryFromParams, runnable, sameQuery, suggestName } from "../lib/searchQuery";
import { AuditTable } from "./InterventionsPage";

const LIMIT = 100;
const EVENT_LIMIT = 50;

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

function ResultCount({ result, narrowed }: { result: SearchResult; narrowed: boolean }) {
  const total = result.total ?? result.items.length;
  if (total <= result.items.length) return <p className="muted small">{plural(total, "matching message")}</p>;
  return (
    <p className="notice small" role="status">
      {total.toLocaleString()} messages match; showing the best {result.items.length}. {narrowed ? "Add more words to narrow it down." : "Add more words, or narrow it with the filters, to see the rest."}
    </p>
  );
}

type Patch = Partial<Record<keyof SearchQuery, string | undefined>>;

/** The filters next to the text box: run, scenario and condition, then the mode's own. */
function SearchFilters({ query, onChange }: { query: SearchQuery; onChange: (patch: Patch) => void }) {
  const text = (key: keyof SearchQuery, label: string) => (
    <DebouncedInput key={key} type="text" aria-label={label} placeholder={label} value={String(query[key] ?? "")} onCommit={(v) => onChange({ [key]: v.trim() || undefined })} className="filter-small" />
  );
  const select = (key: keyof SearchQuery, label: string, options: [string, string][]) => (
    <label key={key} className="field">
      <span className="sr-only">{label}</span>
      <select value={query[key] == null ? "" : String(query[key])} onChange={(e) => onChange({ [key]: e.target.value || undefined })} aria-label={label}>
        <option value="">{label}: any</option>
        {options.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="filters search-filters" role="group" aria-label="Filters">
      {text("run", "Run slug")}
      {text("scenario", "Scenario")}
      {text("condition", "Condition")}
      {query.mode === "events" ? (
        <>
          {text("op", "Op")}
          {select("outcome", "Outcome", [
            ["applied", "applied"],
            ["rejected", "rejected"],
          ])}
          {text("actor", "Actor")}
          {select("off_seat", "Seat", [
            ["true", "off-seat"],
            ["false", "seat / global"],
          ])}
        </>
      ) : (
        <>
          {select("author", "Author", Object.entries(AUTHOR_LABELS))}
          {text("agent", "Agent")}
          {select("kind", "Messages", [
            ["channel", "channel posts"],
            ["chat", "model chat"],
          ])}
        </>
      )}
    </div>
  );
}

/** "Save search": a name and whether new runs should be checked for hits. */
function SaveSearch({ project, query, onSaved }: { project: string; query: SearchQuery; onSaved: () => void }) {
  const ref = useDismiss<HTMLDetailsElement>();
  const [name, setName] = useState(suggestName(query));
  const [notify, setNotify] = useState(true);
  const save = useAction();
  useEffect(() => setName(suggestName(query)), [query]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await save.run(() => api.createSavedSearch({ project, name: name.trim(), query, notify }))) {
      if (ref.current) ref.current.open = false;
      onSaved();
    }
  };
  return (
    <details className="save-search" ref={ref}>
      <summary className="btn btn-small">Save search</summary>
      <form className="save-search-form" onSubmit={submit}>
        <label className="form-row">
          <span className="form-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required autoFocus />
        </label>
        <label className="check">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Tell me when a new run has hits
        </label>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary btn-small" disabled={save.busy || !name.trim()}>
            {save.busy ? "Saving…" : "Save"}
          </button>
          <Feedback error={save.error} />
        </div>
      </form>
    </details>
  );
}

/** The caller's saved searches in this project: open one, watch it for new runs, or delete it. */
function SavedSearches({ items, current, onChanged }: { items: SavedSearch[]; current: SearchQuery; onChanged: () => void }) {
  const action = useAction();
  if (!items.length) return null;
  const toggle = (s: SavedSearch) => action.run(() => api.patchSavedSearch(s.id, { notify: !s.notify })).then((ok) => ok && onChanged());
  const remove = (s: SavedSearch) => {
    if (window.confirm(`Delete the saved search “${s.name}”?`)) void action.run(() => api.deleteSavedSearch(s.id)).then((ok) => ok && onChanged());
  };
  return (
    <section className="saved-searches" aria-label="Saved searches">
      <span className="side-heading">Saved</span>
      <ul>
        {items.map((s) => (
          <li key={s.id} className={sameQuery(s, current) ? "current" : undefined}>
            <Link to={s.url} title={queryChips(s.query).join(" · ")} aria-current={sameQuery(s, current) ? "true" : undefined}>
              {s.query.mode === "events" ? <span className="saved-mode">events</span> : null}
              {s.name}
            </Link>
            <button
              type="button"
              className={`saved-bell${s.notify ? " on" : ""}`}
              onClick={() => toggle(s)}
              aria-pressed={s.notify}
              aria-label={s.notify ? `Stop telling me about new hits of ${s.name}` : `Tell me about new hits of ${s.name}`}
              title={s.notify ? "You hear about new runs with hits. Click to stop." : "Click to hear about new runs with hits"}
            >
              <BellIcon />
            </button>
            <button type="button" className="saved-remove" onClick={() => remove(s)} aria-label={`Delete saved search ${s.name}`} title="Delete">
              ×
            </button>
          </li>
        ))}
      </ul>
      <Feedback error={action.error} />
    </section>
  );
}

function MessageResults({ project, query }: { project: string; query: SearchQuery }) {
  const q = query.q ?? "";
  const results = useAsync(
    () => (q.trim() ? api.search({ ...query, mode: undefined, project, limit: LIMIT }) : Promise.resolve<SearchResult>({ items: [] })),
    [paramsFromQuery(query).toString(), project],
  );
  const narrowed = Boolean(query.run || query.scenario || query.condition || query.author || query.agent || query.kind);
  return (
    <Async state={results} rows={6}>
      {(result) =>
        result.items.length ? (
          <>
            <ResultCount result={result} narrowed={narrowed} />
            <ol className="search-results">
              {result.items.map((hit) => (
                <li key={`${hit.sample_id}-${hit.branch_key}-${hit.message.id}`} className="search-hit">
                  <div className="hit-head small">
                    <Link to={messageHref(hit.sample_id, hit.branch_key, hit.message.kind, hit.message.seq)} className="mono">
                      {hit.scenario}/{hit.condition}/e{hit.epoch} · {hit.branch_key} #{hit.message.seq}
                    </Link>
                    <AuthorChip author={hit.message.author} />
                    <span className="muted push mono">{hit.run_slug}</span>
                  </div>
                  <p className="hit-text">
                    <Highlighted parts={hitParts(hit, q)} />
                  </p>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <Empty title={narrowed ? `No messages match “${q}” with these filters.` : `No messages match “${q}”.`} />
        )
      }
    </Async>
  );
}

function EventResults({ project, query, offset, onOffset }: { project: string; query: SearchQuery; offset: number; onOffset: (o: number) => void }) {
  const events = useAsync(
    () => api.interventions({ project, q: query.q, run: query.run, scenario: query.scenario, condition: query.condition, op: query.op, outcome: query.outcome, actor: query.actor, off_seat: query.off_seat ?? undefined, limit: EVENT_LIMIT, offset }),
    [paramsFromQuery(query).toString(), project, offset],
  );
  return (
    <Async state={events} rows={6}>
      {(page) =>
        page.items.length ? (
          <>
            <p className="muted small">{plural(page.total, "intervention")}</p>
            <AuditTable rows={page.items} />
            <Pager offset={offset} limit={EVENT_LIMIT} total={page.total} onChange={onOffset} />
          </>
        ) : (
          <Empty title="No interventions match." />
        )
      }
    </Async>
  );
}

export function SearchPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  const [params, setParams] = useSearchParams();
  const query = queryFromParams(params);
  const offset = Number(params.get("offset") ?? 0);
  const q = query.q ?? "";
  const events = query.mode === "events";
  useDocumentTitle(q ? `Search: ${q}` : `Search · ${projectName}`);
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  const saved = useAsync(() => api.savedSearches(project), [project]);
  /** Patch the URL; any change but paging starts on the first page again. */
  const apply = (patch: Patch & { offset?: string }) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key);
      else next.set(key, value);
    }
    if (!("offset" in patch)) next.delete("offset");
    setParams(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    apply({ q: draft.trim() || undefined });
  };
  const setMode = (mode: "messages" | "events") => setParams(paramsFromQuery({ ...query, mode }));
  const current = saved.data?.items.find((s) => sameQuery(s, query));
  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <p className="crumbs">{projectName}</p>
          <h1>Search</h1>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Search in">
          <button type="button" role="radio" aria-checked={!events} className={!events ? "active" : ""} onClick={() => setMode("messages")}>
            Messages
          </button>
          <button type="button" role="radio" aria-checked={events} className={events ? "active" : ""} onClick={() => setMode("events")}>
            Interventions
          </button>
        </div>
      </div>
      {/* the save form is its own form: forms must not nest */}
      <div className="filters search-form">
        <form className="search-box" role="search" onSubmit={submit}>
          <label htmlFor="search-q" className="sr-only">
            Search query
          </label>
          <input
            id="search-q"
            type="search"
            data-shortcut="search"
            className="grow"
            placeholder={events ? "Words in an op's reason, payload or text" : 'Words, "a phrase", -exclude'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn btn-primary btn-small">
            Search
          </button>
        </form>
        {runnable(query) && !current ? <SaveSearch project={project} query={query} onSaved={saved.reload} /> : null}
        {current ? (
          <span className="small saved-as" role="status">
            Saved as <strong>{current.name}</strong>
            {current.notify ? " · watching new runs" : ""}
          </span>
        ) : null}
      </div>
      <SearchFilters query={query} onChange={apply} />
      <SavedSearches items={saved.data?.items ?? []} current={query} onChanged={saved.reload} />
      {!runnable(query) ? (
        events ? (
          <Empty title="Search the auditor's interventions.">
            <p>Pick an op, an outcome or an actor, or type words from an op&apos;s reason or text. Save the search to hear about new runs with hits.</p>
          </Empty>
        ) : (
          <Empty title={`Search every message in every run of ${projectName}.`}>
            <p>Full-text, websearch syntax: quotes for phrases, a leading minus to exclude. Narrow it by run, scenario, author or agent, and save it to hear about new hits.</p>
          </Empty>
        )
      ) : events ? (
        <EventResults project={project} query={query} offset={offset} onOffset={(o) => apply({ offset: String(o) })} />
      ) : (
        <MessageResults project={project} query={query} />
      )}
    </div>
  );
}
