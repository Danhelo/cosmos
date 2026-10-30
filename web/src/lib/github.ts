// The GitHub App (docs/specs/02-github-app.md): the setup page's links, repo CI options, CI run labels.
import type { RepoCI, RunSource, SetupRepo } from "../api";
import { parseRepos } from "./projects";

/** The repo CI options, in the order the settings page lists them. */
export const CI_OPTIONS: { key: keyof RepoCI; label: string; help: string }[] = [
  { key: "upload", label: "Uploads from Actions", help: "Workflows of this repository upload runs with their GitHub OIDC token, no stored secret." },
  { key: "check_run", label: "Check run", help: "A cosmos check on the uploaded commit, with the run's results." },
  { key: "comment", label: "PR comment", help: "One comment on the pull request with the same summary, updated on every upload." },
  { key: "pin_on_merge", label: "Pin on merge", help: "Pin a pull request's latest ready run when it is merged." },
];

/** The most repositories one link, new project or project request takes (the API's limit). */
export const MAX_LINK_REPOS = 20;

/** `/projects/new` filled in with repositories of an installation. */
export function newProjectLink(repos: string[], installationId: number): string {
  const query = new URLSearchParams({ repos: repos.join(","), installation_id: String(installationId) });
  return `/projects/new?${query.toString()}`;
}

/** What `/projects/new?repos=&installation_id=` asks for: valid repositories only (the first MAX_LINK_REPOS;
 * `dropped` counts the rest), and a positive id. */
export function readPrefill(search: URLSearchParams): { repos: string[]; installationId: number | null; dropped: number } {
  const all = parseRepos(search.get("repos") ?? "").repos;
  const repos = all.slice(0, MAX_LINK_REPOS);
  const id = Number(search.get("installation_id"));
  return { repos, installationId: Number.isInteger(id) && id > 0 && repos.length ? id : null, dropped: all.length - repos.length };
}

/** The setup page's selectable repositories: those not linked to any project yet. */
export function linkable(repos: SetupRepo[]): string[] {
  return repos.filter((r) => !r.linked).map((r) => r.full_name);
}

/** What the setup page chooses at first: the unlinked repositories, as many as one link takes. */
export function firstChoice(repos: SetupRepo[]): string[] {
  return linkable(repos).slice(0, MAX_LINK_REPOS);
}

/** "GitHub Actions · cosmos #7001" for a CI run (attempt shown when it is not the first); null otherwise. */
export function ciLabel(source: RunSource | undefined): string | null {
  if (!source || source.via !== "ci") return null;
  const workflow = source.workflow ?? "workflow";
  const run = source.run_id ? ` #${source.run_id}` : "";
  const attempt = source.run_attempt && source.run_attempt !== "1" ? ` (attempt ${source.run_attempt})` : "";
  return `GitHub Actions · ${workflow}${run}${attempt}`;
}
