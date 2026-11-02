import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type InstallationSetup, type SetupRepo } from "../api";
import { Feedback, useAction } from "../components/Forms";
import { RepoIcon } from "../components/Projects";
import { Async } from "../components/States";
import { Badge, Button, ButtonLink, buttonClass, Callout, Checkbox, EmptyState, Icon, PageHeader, Panel, Select, type Crumb } from "../components/ui";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { plural } from "../lib/format";
import { MAX_LINK_REPOS, firstChoice, linkable, newProjectLink } from "../lib/github";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { ADMIN_CRUMB } from "../lib/shell";
import { AppFacts } from "./SetupPage";

function RepoRow({ repo, checked, disabled, onToggle }: { repo: SetupRepo; checked: boolean; disabled: boolean; onToggle: (on: boolean) => void }) {
  const id = `setup-${repo.full_name}`;
  return (
    <li className={repo.linked ? "setup-repo is-linked" : "setup-repo"}>
      {repo.linked ? (
        <RepoIcon />
      ) : (
        <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} aria-describedby={`${id}-state`} />
      )}
      <span className="repo-name">
        <label htmlFor={repo.linked ? undefined : id} className="mono">
          {repo.full_name}
        </label>
        <span id={`${id}-state`} className="small muted">
          {repo.project ? (
            <>
              linked to <Link to={projectPath(repo.project.slug)}>{repo.project.name}</Link>
            </>
          ) : repo.linked ? (
            "linked to another project"
          ) : repo.default_branch ? (
            `not linked · default branch ${repo.default_branch}`
          ) : (
            "not linked"
          )}
        </span>
      </span>
      <span className="repo-badges">
        <Badge size="sm">{repo.private ? "private" : "public"}</Badge>
      </span>
    </li>
  );
}

/** Where the page sits: a section of site admin for site admins; after the projects for everyone else. */
function useSetupCrumbs(): Crumb[] {
  return isSiteAdmin(useMe()) ? [ADMIN_CRUMB] : [{ label: "Projects", to: "/" }];
}

function Setup({ setup, action, reload }: { setup: InstallationSetup; action: string | null; reload: () => void }) {
  const reloadMe = useReloadMe();
  const crumbs = useSetupCrumbs();
  const { installation, repos, projects } = setup;
  const open = linkable(repos);
  const [chosen, setChosen] = useState<string[]>(() => firstChoice(repos));
  const [project, setProject] = useState(projects[0]?.slug ?? "");
  const [linked, setLinked] = useState<string>();
  const link = useAction();
  useEffect(() => setChosen(firstChoice(repos)), [repos]);
  const toggle = (name: string, on: boolean) =>
    setChosen((prev) => (!on ? prev.filter((r) => r !== name) : prev.length < MAX_LINK_REPOS ? [...prev, name] : prev));
  // One link or project request takes at most MAX_LINK_REPOS repositories: a longer list is linked in turns.
  const capped = open.length > MAX_LINK_REPOS;
  const full = chosen.length >= MAX_LINK_REPOS;
  const all = open.length > 0 && chosen.length === Math.min(open.length, MAX_LINK_REPOS);
  const canAsk = setup.can_create || setup.project_creation !== "admin";
  const newLabel = setup.can_create || setup.project_creation === "open" ? "Create a project with them" : "Request a project with them";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project || !chosen.length) return;
    const ok = await link.run(() => api.linkInstallationRepos(installation.id, project, chosen));
    if (ok) {
      setLinked(project);
      reload();
      await reloadMe();
    }
  };

  return (
    <>
      <PageHeader
        crumbs={[...crumbs, { label: "GitHub App" }]}
        title={action === "update" ? "GitHub App updated" : "GitHub App installed"}
        meta={[
          <>
            On <strong>{installation.account_login}</strong> ({installation.account_type === "Organization" ? "organization" : "account"})
          </>,
          installation.target_repos === "all" ? "all repositories" : "selected repositories",
        ]}
        actions={
          <a className={buttonClass({ size: "sm" })} href={installation.manage_url} target="_blank" rel="noopener noreferrer">
            <Icon name="external" size={14} />
            Change repositories on GitHub
          </a>
        }
      />
      <div className="setup-body">
        {installation.suspended ? (
          <Callout tone="notice" role="status" title="This installation is suspended on GitHub">
            Its repositories stay linked but inactive: uploads from Actions and check runs stop until it is unsuspended.
          </Callout>
        ) : null}
        {linked ? (
          <Callout tone="ok" role="status">
            Linked to <strong>{projects.find((p) => p.slug === linked)?.name ?? linked}</strong>. Workflows of these repositories can now upload with their OIDC token.{" "}
            <Link to={projectPath(linked, "/settings/repos")}>Open its repository settings</Link>
          </Callout>
        ) : null}

        <Panel title="Repositories" titleId="setup-repos-heading" meta={`${repos.length} you can read`}>
          {repos.length ? (
            <>
              {open.length > 1 ? (
                <Checkbox
                  className="setup-all"
                  checked={all}
                  onChange={(e) => setChosen(e.target.checked ? open.slice(0, MAX_LINK_REPOS) : [])}
                  label={capped ? `Select the first ${MAX_LINK_REPOS} of ${open.length} unlinked` : `Select all ${open.length} unlinked`}
                />
              ) : null}
              {capped ? (
                <p className="small muted setup-cap" role="status">
                  {chosen.length} of at most {MAX_LINK_REPOS} chosen: link them, then come back for the next ones.
                </p>
              ) : null}
              <ul className="repo-list">
                {repos.map((r) => {
                  const checked = chosen.includes(r.full_name);
                  return <RepoRow key={r.full_name} repo={r} checked={checked} disabled={full && !checked} onToggle={(on) => toggle(r.full_name, on)} />;
                })}
              </ul>
              <p className="small muted setup-repos-note">
                Only repositories you can read are listed. A repository can be linked to one project; anyone who can read it on GitHub can open that project.
              </p>
            </>
          ) : (
            <EmptyState icon="git-branch" title="No repositories to show.">
              You cannot read any repository of this installation. Ask someone who can, or add repositories to it on GitHub.
            </EmptyState>
          )}
        </Panel>

        {open.length ? (
          <div className="setup-choices">
            <form className="panel form-panel" onSubmit={submit} aria-labelledby="setup-link-heading">
              <h2 id="setup-link-heading" className="panel-title">
                Link to a project
              </h2>
              {projects.length ? (
                <>
                  <p className="small muted">A project you administer.</p>
                  <div className="inline-form">
                    <label className="sr-only" htmlFor="setup-project">
                      Project
                    </label>
                    <Select id="setup-project" className="grow" value={project} onChange={(e) => setProject(e.target.value)} disabled={link.busy}>
                      {projects.map((p) => (
                        <option key={p.slug} value={p.slug}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                    <Button type="submit" variant="primary" loading={link.busy} disabled={!chosen.length}>
                      {link.busy ? "Linking…" : chosen.length ? `Link ${plural(chosen.length, "repository", "repositories")}` : "Choose repositories"}
                    </Button>
                  </div>
                </>
              ) : (
                <p className="small muted">You are not an admin of any project. Create one, or ask a project admin to link these repositories.</p>
              )}
              <Feedback error={link.error} />
            </form>
            <section className="panel form-panel" aria-labelledby="setup-new-heading">
              <h2 id="setup-new-heading" className="panel-title">
                New project
              </h2>
              {canAsk ? (
                <>
                  <p className="small muted">
                    {setup.can_create
                      ? "As a site admin you create it at once, with these repositories linked."
                      : setup.project_creation === "open"
                        ? "It is ready at once, with you as its admin."
                        : "A site admin reviews your request; once approved, you are its admin."}
                  </p>
                  {chosen.length ? (
                    <ButtonLink to={newProjectLink(chosen, installation.id)}>{newLabel}</ButtonLink>
                  ) : (
                    <Button disabled>Choose repositories</Button>
                  )}
                </>
              ) : (
                <p className="small muted">On this server only site admins create projects. Ask one to set up a project for these repositories.</p>
              )}
            </section>
          </div>
        ) : repos.length ? (
          <p className="small muted">Every repository here is linked already. Change a project's repositories under its settings.</p>
        ) : null}
      </div>
    </>
  );
}

/** Site admin › GitHub App without an installation: the App this server signs in and takes CI uploads with,
 * and the way to install it on repositories (or to register one under Server when there is none). */
function AppStatus() {
  const me = useMe();
  const setup = useAsync(() => api.setup(), []);
  const app = setup.data?.github_app;
  // The setup state has no install link for an App set by environment variables; a project's detail has it
  // (when COSMOS_GITHUB_APP_SLUG is set).
  const first = me?.projects[0]?.slug;
  const ask = (app?.source === "environment" || app?.source === "setup") && !app.install_url && !!first;
  const detail = useAsync(() => (ask && first ? api.project(first) : Promise.resolve(null)), [ask, first]);
  const installUrl = app?.install_url ?? detail.data?.github_app?.install_url ?? null;
  const linkKnown = !ask || !detail.loading;
  return (
    <>
      <PageHeader
        crumbs={[ADMIN_CRUMB, { label: "GitHub App" }]}
        title="GitHub App"
        meta={["Sign-in and CI uploads through GitHub"]}
        actions={
          app?.html_url ? (
            <a className={buttonClass({ size: "sm" })} href={app.html_url} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={14} />
              App on GitHub
            </a>
          ) : undefined
        }
      />
      <Async state={setup} rows={4}>
        {(s) => {
          const app = s.github_app;
          if (app?.unreadable && !app.source) {
            return (
              <Callout tone="notice" title="The stored App cannot be read">
                It was saved under another <code>COSMOS_SECRET_KEY</code>. <Link to="/admin/server">Register it again under Server</Link>.
              </Callout>
            );
          }
          if (app?.source === "oauth") {
            return (
              <EmptyState
                variant="page"
                icon="git-branch"
                title={app.stored ? "A GitHub App waits to take over sign-in." : "Sign-in uses an OAuth app, not a GitHub App."}
                action={
                  <ButtonLink to="/admin/server" size="sm" variant="primary">
                    {app.stored ? "See it under Server" : "Set up under Server"}
                  </ButtonLink>
                }
              >
                {app.stored ? (
                  <>
                    It signs people in once <code>COSMOS_GITHUB_CLIENT_ID</code> and <code>COSMOS_GITHUB_CLIENT_SECRET</code> are removed and the server
                    restarts; then you install it on repositories here.
                  </>
                ) : (
                  <>
                    <code>COSMOS_GITHUB_CLIENT_ID</code> holds an OAuth app, which asks for the <code>repo</code> scope. Register a GitHub App while it keeps
                    working; the App takes over once the OAuth app's variables are removed.
                  </>
                )}
              </EmptyState>
            );
          }
          if (!app?.source) {
            return (
              <EmptyState
                variant="page"
                icon="git-branch"
                title="No GitHub App yet."
                action={
                  <ButtonLink to="/admin/server" size="sm" variant="primary">
                    Set up under Server
                  </ButtonLink>
                }
              >
                People sign in, and CI uploads without tokens, through a GitHub App that this server owns. GitHub creates it in one step.
              </EmptyState>
            );
          }
          return (
            <Panel title="This server's App" titleId="github-app-heading" meta={app.source === "environment" ? "set by environment variables" : "registered here"}>
              <AppFacts app={app} />
              <EmptyState
                icon="git-branch"
                className="github-install"
                title="Install it on the repositories whose runs you share"
                action={
                  installUrl ? (
                    <a className={buttonClass({ variant: "primary", size: "sm" })} href={installUrl} target="_blank" rel="noopener noreferrer">
                      <Icon name="external" size={14} />
                      Install or change repositories
                    </a>
                  ) : undefined
                }
              >
                After an installation GitHub brings you back to this page, to link the installed repositories to a project or start a new one with them. A
                private App installs only on the account that owns it, and GitHub shows others a 404: to let other accounts install it, make it public in its
                settings on GitHub, under Advanced.
              </EmptyState>
              <p className="small muted github-app-source">
                {app.source === "setup" ? (
                  <>
                    To register another App or forget this one, see <Link to="/admin/server">Server</Link>.
                  </>
                ) : (
                  <>
                    It comes from <code>COSMOS_GITHUB_APP_ID</code> and the other <code>COSMOS_GITHUB_*</code> variables, which win over an App registered here.
                    {installUrl || !linkKnown ? null : (
                      <>
                        {" "}
                        Set <code>COSMOS_GITHUB_APP_SLUG</code> too for an install link here.
                      </>
                    )}
                  </>
                )}
              </p>
            </Panel>
          );
        }}
      </Async>
    </>
  );
}

/** `/github/setup?installation_id=&setup_action=`: where GitHub sends people after they install the App. Without
 * an installation it is the site admin's GitHub App section (`AppStatus`); others get a way back. */
export function GitHubSetupPage() {
  const [params] = useSearchParams();
  const id = Number(params.get("installation_id"));
  const valid = Number.isInteger(id) && id > 0;
  const admin = isSiteAdmin(useMe());
  const crumbs = useSetupCrumbs();
  useDocumentTitle("GitHub App", admin ? [ADMIN_CRUMB] : []);
  const setup = useAsync(() => (valid ? api.githubInstallation(id) : Promise.resolve(undefined)), [id, valid]);
  // The page sits in the site admin shell or a reading page (App.tsx), which give it its frame.
  if (valid) {
    return (
      <Async state={setup} rows={6}>
        {(data) => (data ? <Setup setup={data} action={params.get("setup_action")} reload={setup.reload} /> : null)}
      </Async>
    );
  }
  if (admin) return <AppStatus />;
  return <NoInstallation crumbs={crumbs} />;
}

/** `/github/setup` without an installation, for someone who is not a site admin: what the page is for, and
 * the App's install link when the server knows it (a project's detail carries it). */
function NoInstallation({ crumbs }: { crumbs: Crumb[] }) {
  const first = useMe()?.projects[0]?.slug;
  const detail = useAsync(() => (first ? api.project(first) : Promise.resolve(null)), [first]);
  const installUrl = detail.data?.github_app?.install_url ?? null;
  return (
    <>
      <PageHeader crumbs={[...crumbs, { label: "GitHub App" }]} title="GitHub App" />
      <EmptyState
        variant="page"
        icon="git-branch"
        title="No installation given."
        action={
          <>
            {installUrl ? (
              <a className={buttonClass({ variant: "primary", size: "sm" })} href={installUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="external" size={14} />
                Install the App on GitHub
              </a>
            ) : null}
            <ButtonLink to="/" size="sm">
              Back to your projects
            </ButtonLink>
          </>
        }
      >
        GitHub opens this page after you install the cosmos GitHub App, with the installation in its address. If GitHub answers 404 on the install
        page, the App is private to its owner's account: ask this server's admin to make it public.
      </EmptyState>
    </>
  );
}
