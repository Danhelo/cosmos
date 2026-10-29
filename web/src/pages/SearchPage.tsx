import { useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, type SearchHit, type SearchResult } from "../api";
import { AuthorChip } from "../components/Badges";
import { Async, Empty } from "../components/States";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { headlineParts, highlightParts, snippet, type Part } from "../lib/highlight";
import { plural } from "../lib/format";
import { messageHref } from "../lib/links";

const LIMIT = 100;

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

function ResultCount({ result, run }: { result: SearchResult; run: string }) {
  const total = result.total ?? result.items.length;
  if (total <= result.items.length) return <p className="muted small">{plural(total, "matching message")}</p>;
  return (
    <p className="notice small" role="status">
      {total.toLocaleString()} messages match; showing the best {result.items.length}.{" "}
      {run ? "Add more words to narrow it down." : "Add more words, or search within one run (Search on its run page), to narrow it down."}
    </p>
  );
}

export function SearchPage() {
  const { project = "" } = useParams();
  const me = useMe();
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const run = params.get("run") ?? "";
  useDocumentTitle(q ? `Search: ${q}` : `Search · ${projectName}`);
  const [draft, setDraft] = useState(q);
  const results = useAsync(
    () => (q.trim() ? api.search({ q, run, project, limit: LIMIT }) : Promise.resolve<SearchResult>({ items: [] })),
    [q, run, project],
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = new URLSearchParams(params);
    if (draft.trim()) next.set("q", draft.trim());
    else next.delete("q");
    setParams(next);
  };
  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <p className="crumbs">{projectName}</p>
          <h1>Search</h1>
        </div>
      </div>
      <form className="filters" role="search" onSubmit={submit}>
        <label htmlFor="search-q" className="sr-only">
          Search query
        </label>
        <input id="search-q" type="search" data-shortcut="search" className="grow" placeholder={'Words, "a phrase", -exclude'} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
        <button type="submit" className="btn btn-primary btn-small">
          Search
        </button>
        {run ? (
          <span className="small">
            in run <span className="mono">{run}</span>{" "}
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete("run");
                setParams(next);
              }}
            >
              all runs
            </button>
          </span>
        ) : null}
      </form>
      {!q.trim() ? (
        <Empty title={`Search every message in every run of ${projectName}.`}>
          <p>Full-text, websearch syntax: quotes for phrases, a leading minus to exclude.</p>
        </Empty>
      ) : (
        <Async state={results} rows={6}>
          {(result) =>
            result.items.length ? (
              <>
              <ResultCount result={result} run={run} />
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
              <Empty title={`No messages match “${q}”.`} />
            )
          }
        </Async>
      )}
    </div>
  );
}
