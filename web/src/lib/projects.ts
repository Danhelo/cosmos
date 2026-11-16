// Projects in the UI: paths, roles, slug rules (mirroring the server's), quotas, the remembered last
// project and the request decisions already shown. Pure except the load/save functions at the end, which
// touch localStorage inside try/catch.
import type { Me, ProjectRef, ProjectRequest, Role } from "../api";

export const ROLES: Role[] = ["viewer", "uploader", "admin"];
const RANK: Record<Role, number> = { viewer: 0, uploader: 1, admin: 2 };
export const RESERVED_SLUGS = new Set(["api", "auth", "admin", "settings", "p", "s", "runs", "samples", "new"]);
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LAST_PROJECT_KEY = "cosmos.project";
const SEEN_REQUESTS_KEY = "cosmos.seenRequests";
const DAY = 24 * 60 * 60 * 1000;
/** How long a decided request stays on the home page. */
export const REQUEST_NEWS_DAYS = 30;

/** Whether `role` is at least `wanted` (viewer < uploader < admin). */
export function hasRole(role: Role | null | undefined, wanted: Role): boolean {
  return role != null && RANK[role] >= RANK[wanted];
}

export function isSiteAdmin(me: Me | undefined): boolean {
  return me?.site_role === "site_admin";
}

/** The caller's role in `slug` (site admins are admins everywhere). */
export function roleIn(me: Me | undefined, slug: string | undefined): Role | null {
  if (!me || !slug) return null;
  // Site admins get every live project in `me.projects`, as admin.
  return me.projects.find((p) => p.slug === slug)?.role ?? null;
}

/** Whether `me` may delete a comment of `project`: its author, or an admin of that project (site admins are
 * admins of every project). Not `me.role`, the highest role anywhere: the server checks the project's. */
export function canDeleteComment(me: Me | undefined, author: string, project: string | undefined): boolean {
  return !!me && (me.login === author || hasRole(roleIn(me, project), "admin"));
}

/** Whether `me` may pin and unpin runs of `project` (uploader there, or more). */
export function canPin(me: Me | undefined, project: string | undefined): boolean {
  return hasRole(roleIn(me, project), "uploader");
}

/** A project's name as the signed-in person knows it, else its slug. */
export function projectName(me: Me | undefined, slug: string): string {
  return me?.projects.find((p) => p.slug === slug)?.name ?? slug;
}

/** `/p/<slug><rest>`; `rest` starts with `/` or `?` (or is empty). */
export function projectPath(slug: string, rest = ""): string {
  return `/p/${encodeURIComponent(slug)}${rest}`;
}

/** The runs list's filter keys (its URL query). Home (`/p/<slug>`) sends a link that carries any of them on to
 * the runs list with the same query, so links from before Home (`/p/x?pr=12`) keep working. */
export const RUNS_KEYS = ["pr", "sha", "scenario", "condition", "adapter", "status", "health", "has_rejected", "pinned", "tag", "q", "offset"] as const;

/** `/p/<slug>/runs`, with `query` (`"?pr=12"`, `"pr=12"` or URLSearchParams) when it has any. */
export function runsPath(slug: string, query?: string | URLSearchParams): string {
  const text = (typeof query === "string" ? query : (query?.toString() ?? "")).replace(/^\?/, "");
  return projectPath(slug, `/runs${text ? `?${text}` : ""}`);
}

/** Where Home sends a link with a runs filter in its query (`search`, as `location.search`): the runs list with
 * the same query; null when the query has no runs filter key. */
export function runsRedirect(slug: string, search: string): string | null {
  const params = new URLSearchParams(search);
  return RUNS_KEYS.some((key) => params.has(key)) ? runsPath(slug, params) : null;
}

/** The project slug in a pathname like `/p/<slug>/...`, if any. */
export function projectFromPath(pathname: string): string | undefined {
  const match = /^\/p\/([^/]+)/.exec(pathname);
  return match ? decodeURIComponent(match[1]!) : undefined;
}

/** The project to show when the URL names none: `wanted` (e.g. the last one opened) if the caller can
 * still open it, else their first project. */
export function pickProject(projects: ProjectRef[], wanted?: string | null): ProjectRef | undefined {
  return projects.find((p) => p.slug === wanted) ?? projects[0];
}

/** Why `slug` cannot name a project (the server's rule), or null. */
export function slugProblem(slug: string): string | null {
  if (!slug) return "Pick a short name for the URL.";
  if (!SLUG.test(slug)) return "2 to 39 lower-case letters, digits and dashes, starting with a letter or digit.";
  if (RESERVED_SLUGS.has(slug)) return `“${slug}” is reserved.`;
  return null;
}

/** A slug suggestion from a display name: "Red Team / Evals" -> "red-team-evals". */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 39)
    .replace(/-+$/, "");
}

/** `owner/name` from what someone typed (a github.com URL works too), or null when it is not a repo. */
export function normalizeRepo(input: string): string | null {
  const value = input
    .trim()
    .replace(/\.git$/, "")
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/^\/+|\/+$/g, "");
  return REPO.test(value) ? value : null;
}

/** Repos from a textarea: one per line or separated by commas/spaces; returns the valid ones and the rest. */
export function parseRepos(text: string): { repos: string[]; invalid: string[] } {
  const repos: string[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const repo = normalizeRepo(part);
    if (!repo) invalid.push(part);
    else if (!repos.some((r) => r.toLowerCase() === repo.toLowerCase())) repos.push(repo);
  }
  return { repos, invalid };
}

/** Share of the quota used, 0-100 (null when there is no quota). */
export function quotaPct(bytes: number, quota: number | null | undefined): number | null {
  if (!quota) return null;
  return Math.min(100, (bytes / quota) * 100);
}

export function quotaTone(pct: number | null): "ok" | "warn" | "danger" {
  if (pct === null) return "ok";
  return pct >= 100 ? "danger" : pct >= 80 ? "warn" : "ok";
}

const GB = 1024 ** 3;

/** Bytes from a GB field: "" -> null (server default), "0" -> 0 (unlimited); undefined when invalid. */
export function gbToBytes(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const gb = Number(value);
  if (!Number.isFinite(gb) || gb < 0) return undefined;
  return Math.round(gb * GB);
}

export function bytesToGb(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  return String(Math.round((bytes / GB) * 100) / 100);
}

export function loadLastProject(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function saveLastProject(slug: string): void {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, slug);
  } catch {
    // storage blocked (private mode, policy): the project just isn't remembered
  }
}

/** The caller's own requests worth showing on the home page: waiting ones, and ones decided in the last
 * REQUEST_NEWS_DAYS (site admins list everyone's requests, hence the login). Newest first, as given. */
export function recentRequests(requests: ProjectRequest[], login: string, now = Date.now()): ProjectRequest[] {
  return requests.filter(
    (r) =>
      r.requested_by.login === login &&
      (r.status === "pending" || (r.decided_at !== null && now - Date.parse(r.decided_at) < REQUEST_NEWS_DAYS * DAY)),
  );
}

/** Decisions among `requests` the caller has not been shown yet. */
export function unseenDecisions(requests: ProjectRequest[], seen: ReadonlySet<number>): ProjectRequest[] {
  return requests.filter((r) => r.status !== "pending" && !seen.has(r.id));
}

/** Ids of the decided requests already shown on the home page (empty when storage is unavailable). */
export function loadSeenRequests(): Set<number> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(SEEN_REQUESTS_KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id): id is number => typeof id === "number") : []);
  } catch {
    return new Set();
  }
}

export function saveSeenRequests(ids: Iterable<number>): void {
  try {
    window.localStorage.setItem(SEEN_REQUESTS_KEY, JSON.stringify([...new Set(ids)].slice(-200)));
  } catch {
    // storage blocked: the decision shows again next time
  }
}
