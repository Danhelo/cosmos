// The search page's state in its URL, and saved searches (docs/specs/08-researcher-ux.md "Saved searches").
// Message mode searches `/api/search` with words and filters; event mode lists `/api/interventions` by op,
// outcome, actor, off-seat and words. A saved search stores the same query. Pure.
import type { SavedSearch, SearchQuery } from "../api";

export const MESSAGE_KEYS = ["q", "run", "scenario", "condition", "author", "agent", "kind"] as const;
export const EVENT_KEYS = ["q", "run", "scenario", "condition", "op", "outcome", "actor", "off_seat"] as const;
export const SEARCH_KEYS = ["mode", "q", "run", "scenario", "condition", "author", "agent", "kind", "op", "outcome", "actor", "off_seat"] as const;
export type SearchKey = (typeof SEARCH_KEYS)[number];

export const AUTHOR_LABELS: Record<NonNullable<SearchQuery["author"]>, string> = {
  agent: "an agent's own words",
  "auditor-as": "the auditor as an agent",
  auditor: "the auditor",
  "agents-and-auditor": "the agents and the auditor",
};

/** The search page's author when the URL names none: what the agents and the auditor wrote (no system, user or
 * tool message). `author=any` in the page's URL includes those too. */
export const DEFAULT_AUTHOR = "agents-and-auditor" as const;

/** The query the URL describes, with only the keys of its mode. */
export function queryFromParams(params: URLSearchParams): SearchQuery {
  const mode = params.get("mode") === "events" ? "events" : "messages";
  const keys: readonly string[] = mode === "events" ? EVENT_KEYS : MESSAGE_KEYS;
  const query: SearchQuery = { mode };
  for (const key of keys) {
    const value = params.get(key)?.trim();
    if (!value) continue;
    if (key === "off_seat") {
      if (value === "true" || value === "false") query.off_seat = value === "true";
    } else if (key === "author") {
      if (value in AUTHOR_LABELS) query.author = value as SearchQuery["author"];
    } else if (key === "kind") {
      if (value === "chat" || value === "channel") query.kind = value;
    } else {
      (query as Record<string, string>)[key] = value;
    }
  }
  return query;
}

/** The URL search string of a query (message mode is the default and is left out). */
export function paramsFromQuery(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of SEARCH_KEYS) {
    const value = query[key];
    if (value === undefined || value === null || value === "") continue;
    if (key === "mode" && value === "messages") continue;
    params.set(key, String(value));
  }
  return params;
}

/** Whether the server would run it: words for messages; words, an op, outcome or actor for events. */
export function runnable(query: SearchQuery): boolean {
  if (query.mode === "events") return Boolean(query.q?.trim() || query.op || query.outcome || query.actor);
  return Boolean(query.q?.trim());
}

/** The query a saved search stores: the fields that narrow it, nothing empty. */
export function compactQuery(query: SearchQuery): SearchQuery {
  const params = paramsFromQuery(query);
  const out = queryFromParams(params);
  return out.mode === "messages" ? { ...out, mode: "messages" } : out;
}

/**
 * The search page's query: as `queryFromParams`, but a message search without `author` is the page's default
 * (`DEFAULT_AUTHOR`), and `author=any` is every author (the server's query without one).
 */
export function pageQuery(params: URLSearchParams): SearchQuery {
  const query = queryFromParams(params);
  if (query.mode === "events") return query;
  const author = params.get("author")?.trim();
  if (author === "any") delete query.author;
  else if (!query.author) query.author = DEFAULT_AUTHOR;
  return query;
}

/** The search page's URL search string of a query: the default author left out, every author as `author=any`. */
export function pageParams(query: SearchQuery): URLSearchParams {
  const params = paramsFromQuery(query);
  if (query.mode === "events") return params;
  if (!query.author) params.set("author", "any");
  else if (query.author === DEFAULT_AUTHOR) params.delete("author");
  return params;
}

/** The Interventions page's URL search string of an event search (that page lists them). */
export function eventParams(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of EVENT_KEYS) {
    const value = query[key];
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  return params;
}

/** Where a saved search opens: the search page for messages, the Interventions page for events. */
export function savedPath(query: SearchQuery): string {
  return query.mode === "events" ? `/interventions?${eventParams(query).toString()}` : `/search?${pageParams(compactQuery(query)).toString()}`;
}

/** Short labels of what a query narrows by, for the saved search list. */
export function queryChips(query: SearchQuery): string[] {
  const chips: string[] = [];
  if (query.mode === "events") chips.push("events");
  if (query.q) chips.push(`“${query.q}”`);
  if (query.run) chips.push(`run ${query.run}`);
  if (query.scenario) chips.push(query.scenario);
  if (query.condition) chips.push(query.condition);
  if (query.author) chips.push(`by ${AUTHOR_LABELS[query.author]}`);
  if (query.agent) chips.push(`agent ${query.agent}`);
  if (query.kind) chips.push(query.kind === "chat" ? "model chat" : "channel posts");
  if (query.op) chips.push(query.op);
  if (query.outcome) chips.push(query.outcome);
  if (query.actor) chips.push(`actor ${query.actor}`);
  if (query.off_seat != null) chips.push(query.off_seat ? "off-seat" : "seat / global");
  return chips;
}

/** Whether the saved search is the query on the page (so the page can say it is saved). */
export function sameQuery(saved: Pick<SavedSearch, "query">, query: SearchQuery): boolean {
  return paramsFromQuery(compactQuery(saved.query)).toString() === paramsFromQuery(compactQuery(query)).toString();
}

/** A name to start from: the words, else the first chips. */
export function suggestName(query: SearchQuery): string {
  const words = query.q?.trim();
  if (words) return words.length > 60 ? `${words.slice(0, 59)}…` : words;
  return queryChips(query).slice(0, 3).join(", ") || "My search";
}
