import { useEffect, useState, type FormEvent } from "react";
import { NavLink, useNavigate, useParams } from "react-router-dom";
import { api, type GridKey, type GridSettings, type ProjectDetail, type ProjectMember, type ProjectRepo, type RepoCI, type Role } from "../api";
import { Feedback, ReadOnly, useAction } from "../components/Forms";
import { ProjectAvatar, RepoIcon, RoleBadge, UsageBar } from "../components/Projects";
import { Async, Empty } from "../components/States";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { GRID_KEYS, gridLabel } from "../lib/adapters";
import { formatBytes, formatDate, plural, timeAgo } from "../lib/format";
import { CI_OPTIONS } from "../lib/github";
import { bytesToGb, gbToBytes, hasRole, isSiteAdmin, normalizeRepo, projectPath, ROLES } from "../lib/projects";

const TABS = [
  { id: "general", label: "General" },
  { id: "repos", label: "Repositories" },
  { id: "members", label: "Members" },
  { id: "storage", label: "Storage" },
] as const;
type Tab = (typeof TABS)[number]["id"];

// --- general --------------------------------------------------------------------------------

function GeneralTab({ project, admin, onSaved }: { project: ProjectDetail; admin: boolean; onSaved: () => void }) {
  const me = useMe();
  const reloadMe = useReloadMe();
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [repoRole, setRepoRole] = useState(project.settings.repo_role);
  const [repoAdmins, setRepoAdmins] = useState(project.settings.repo_admins_are_admins);
  const [branch, setBranch] = useState(project.settings.default_branch ?? "");
  const [gridRows, setGridRows] = useState<GridKey | "">(project.settings.grid?.rows ?? "");
  const [gridCols, setGridCols] = useState<GridKey | "">(project.settings.grid?.cols ?? "");
  const save = useAction();
  const remove = useAction();
  // Both axes chosen: the project's grid; either left on the default: every run keeps its layout's grid.
  const grid: GridSettings | null = gridRows && gridCols ? { rows: gridRows, cols: gridCols } : null;
  const gridClash = grid !== null && grid.rows === grid.cols;
  const savedGrid = project.settings.grid ?? null;
  const changed =
    name.trim() !== project.name ||
    description.trim() !== project.description ||
    repoRole !== project.settings.repo_role ||
    repoAdmins !== project.settings.repo_admins_are_admins ||
    (branch.trim() || null) !== project.settings.default_branch ||
    grid?.rows !== savedGrid?.rows ||
    grid?.cols !== savedGrid?.cols;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await save.run(
      () =>
        api.patchProject(project.slug, {
          name: name.trim(),
          description: description.trim(),
          settings: { repo_role: repoRole, repo_admins_are_admins: repoAdmins, default_branch: branch.trim() || null, grid },
        }),
      "Saved.",
    );
    if (ok) {
      onSaved();
      reloadMe();
    }
  };
  const destroy = async () => {
    if (!window.confirm(`Delete the project “${project.name}”? Its runs and comments disappear at once and are removed for good after 30 days.`)) return;
    if (await remove.run(() => api.deleteProject(project.slug))) {
      await reloadMe();
      navigate("/");
    }
  };

  return (
    <>
      <form className="panel form-panel" onSubmit={submit}>
        <h2 className="panel-title">Project</h2>
        {!admin ? <ReadOnly>Only project admins change these settings.</ReadOnly> : null}
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <label className="form-row">
            <span className="form-label">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
          </label>
          <div className="form-row">
            <span className="form-label">URL</span>
            <span className="mono small form-static">{projectPath(project.slug)}</span>
          </div>
          <label className="form-row form-row-wide">
            <span className="form-label">Description</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={2000} placeholder="What this team evaluates" />
          </label>
        </fieldset>
        <h3 className="sub-heading">Repository access</h3>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <label className="form-row">
            <span className="form-label">People who can read a linked repo join as</span>
            <select value={repoRole} onChange={(e) => setRepoRole(e.target.value as "viewer" | "uploader")}>
              <option value="viewer">viewer</option>
              <option value="uploader">uploader</option>
            </select>
          </label>
          <label className="form-row">
            <span className="form-label">Default branch</span>
            <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={project.repos[0]?.default_branch ?? "the repository's"} maxLength={255} />
          </label>
          <label className="check form-row-wide">
            <input type="checkbox" checked={repoAdmins} onChange={(e) => setRepoAdmins(e.target.checked)} />
            Repository admins become project admins
          </label>
        </fieldset>
        <h3 className="sub-heading">Run grid</h3>
        <p className="muted small">
          How a run page groups its samples. By default ma-auto-evals runs show Scenario × Condition and other Inspect runs Task × Model; choose both
          axes to use one grid for every run of the project.
        </p>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <label className="form-row">
            <span className="form-label">Rows</span>
            <select value={gridRows} onChange={(e) => setGridRows(e.target.value as GridKey | "")}>
              <option value="">the run's default</option>
              {GRID_KEYS.map((key) => (
                <option key={key} value={key}>
                  {gridLabel(key)}
                </option>
              ))}
            </select>
          </label>
          <label className="form-row">
            <span className="form-label">Columns</span>
            <select value={gridCols} onChange={(e) => setGridCols(e.target.value as GridKey | "")}>
              <option value="">the run's default</option>
              {GRID_KEYS.map((key) => (
                <option key={key} value={key}>
                  {gridLabel(key)}
                </option>
              ))}
            </select>
          </label>
          {gridClash ? <p className="form-row-wide error-text small">Rows and columns must group by different things.</p> : null}
          {!gridClash && Boolean(gridRows) !== Boolean(gridCols) ? <p className="form-row-wide muted small">Choose both axes, or the runs keep their default grid.</p> : null}
        </fieldset>
        {admin ? (
          <div className="form-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={!changed || save.busy || !name.trim() || gridClash}>
              {save.busy ? "Saving…" : "Save changes"}
            </button>
            <Feedback error={save.error} done={save.done} />
          </div>
        ) : null}
      </form>
      {isSiteAdmin(me) ? (
        <section className="panel danger-zone" aria-labelledby="danger-heading">
          <h2 id="danger-heading" className="panel-title">
            Delete project
          </h2>
          <p className="small muted">Hides the project, its runs and comments from everyone at once. They are removed for good after 30 days. Only site admins can do this.</p>
          <button type="button" className="btn btn-small btn-danger" onClick={destroy} disabled={remove.busy}>
            Delete {project.name}
          </button>
          <Feedback error={remove.error} />
        </section>
      ) : null}
    </>
  );
}

// --- repos ----------------------------------------------------------------------------------

/** What the GitHub App does for the repository's Actions runs; project admins change it. */
function RepoCIOptions({ slug, repo, admin, onChanged }: { slug: string; repo: ProjectRepo; admin: boolean; onChanged: () => void }) {
  const save = useAction();
  const [ci, setCi] = useState<RepoCI>(repo.ci);
  useEffect(() => setCi(repo.ci), [repo.ci]);
  const toggle = async (key: keyof RepoCI, on: boolean) => {
    setCi((prev) => ({ ...prev, [key]: on }));
    if (await save.run(() => api.patchRepo(slug, repo.full_name, { [key]: on }))) onChanged();
    else setCi(repo.ci);
  };
  return (
    <div className="repo-ci">
      <fieldset disabled={!admin || save.busy} aria-label={`GitHub Actions options for ${repo.full_name}`}>
        {CI_OPTIONS.map((option) => (
          <label key={option.key} className="check" title={option.help}>
            <input type="checkbox" checked={ci[option.key]} onChange={(e) => toggle(option.key, e.target.checked)} />
            {option.label}
          </label>
        ))}
      </fieldset>
      {save.error ? <span className="error-text small">{save.error}</span> : null}
    </div>
  );
}

function ReposTab({ project, admin, onChanged }: { project: ProjectDetail; admin: boolean; onChanged: () => void }) {
  const [repo, setRepo] = useState("");
  const add = useAction();
  const remove = useAction();
  const normalized = normalizeRepo(repo);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!normalized) {
      add.setError("Enter a GitHub repository as owner/name.");
      return;
    }
    if (await add.run(() => api.addRepo(project.slug, normalized), `Linked ${normalized}.`)) {
      setRepo("");
      onChanged();
    }
  };
  const unlink = async (fullName: string) => {
    if (!window.confirm(`Unlink ${fullName}? People who are members only through it lose access at their next check.`)) return;
    if (await remove.run(() => api.removeRepo(project.slug, fullName))) onChanged();
  };
  return (
    <section className="panel" aria-labelledby="repos-heading">
      <h2 id="repos-heading" className="panel-title">
        Linked repositories <span className="muted small">{plural(project.repos.length, "repository", "repositories")}</span>
      </h2>
      <p className="small muted">
        Anyone who can read a linked repository on GitHub can open this project, as <strong>{project.settings.repo_role}</strong>
        {project.settings.repo_admins_are_admins ? " (repository admins as admin)" : ""}. A role you set for one of them under Members stays
        theirs. Access is checked when they sign in and again every hour.
      </p>
      {project.repos.length ? (
        <ul className="repo-list">
          {project.repos.map((r) => (
            <li key={r.full_name}>
              <RepoIcon />
              <span className="repo-name">
                <a href={`https://github.com/${r.full_name}`} target="_blank" rel="noopener noreferrer" className="mono">
                  {r.full_name}
                </a>
                <span className="small muted">
                  {r.default_branch ? `default branch ${r.default_branch}` : "default branch unknown"}
                  {r.added_at ? ` · linked ${timeAgo(r.added_at)}` : ""}
                </span>
              </span>
              <span className="repo-badges">
                {!r.active ? <span className="badge badge-warn">inactive</span> : null}
                {r.app_installed ? <span className="badge">app installed</span> : null}
              </span>
              {admin ? (
                <button type="button" className="btn btn-ghost btn-small btn-danger" onClick={() => unlink(r.full_name)} disabled={remove.busy}>
                  Unlink
                </button>
              ) : null}
              {project.github_app && r.app_installed ? <RepoCIOptions slug={project.slug} repo={r} admin={admin} onChanged={onChanged} /> : null}
              {project.github_app && !r.app_installed ? (
                <p className="repo-hint small warn-text">
                  {project.github_app.install_url ? (
                    <a href={project.github_app.install_url} target="_blank" rel="noopener noreferrer">
                      Install the cosmos App on {r.full_name}
                    </a>
                  ) : (
                    <>Install the cosmos App on {r.full_name}</>
                  )}{" "}
                  so its members can open this project, and for uploads from Actions and check runs.
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No linked repositories.">
          <p>Without one, only invited members and site admins can open this project.</p>
        </Empty>
      )}
      <Feedback error={remove.error} />
      {admin ? (
        <form className="inline-form" onSubmit={submit}>
          <label htmlFor="repo-input" className="sr-only">
            Repository
          </label>
          <input id="repo-input" className="grow" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name or https://github.com/owner/name" aria-invalid={repo && !normalized ? true : undefined} />
          <button type="submit" className="btn btn-primary btn-small" disabled={add.busy || !repo.trim()}>
            {add.busy ? "Checking…" : "Link repository"}
          </button>
        </form>
      ) : (
        <ReadOnly>Only project admins link repositories.</ReadOnly>
      )}
      {admin ? (
        <p className="small muted">
          You need read access to a repository to link it{project.github_app ? ", and the cosmos GitHub App installed on it" : ""}. A repository can be linked to one project
          only.
          {project.github_app?.install_url ? (
            <>
              {" "}
              <a href={project.github_app.install_url} target="_blank" rel="noopener noreferrer">
                Install the App
              </a>{" "}
              on more repositories: GitHub then brings you back here to link them.
            </>
          ) : null}
        </p>
      ) : null}
      <Feedback error={add.error} done={add.done} />
    </section>
  );
}

// --- members --------------------------------------------------------------------------------

function MemberRow({ slug, member, admin, self, onChanged }: { slug: string; member: ProjectMember; admin: boolean; self: boolean; onChanged: () => void }) {
  const action = useAction();
  const setRole = async (role: Role) => {
    if (await action.run(() => api.patchMember(slug, member.user.id, role))) onChanged();
  };
  const remove = async () => {
    if (!window.confirm(`Remove ${member.user.login} from this project?`)) return;
    if (await action.run(() => api.removeMember(slug, member.user.id))) onChanged();
  };
  return (
    <tr>
      <td>
        <span className="person">
          {member.user.avatar_url ? <img src={member.user.avatar_url} alt="" width={22} height={22} /> : <span className="avatar-fallback" aria-hidden="true">{member.user.login.slice(0, 1).toUpperCase()}</span>}
          <span>
            <strong>{member.user.login}</strong>
            {self ? <span className="muted small"> (you)</span> : null}
            {member.user.name ? <span className="muted small block">{member.user.name}</span> : null}
          </span>
        </span>
        {action.error ? <div className="error-text small">{action.error}</div> : null}
      </td>
      <td>
        {admin && !self ? (
          <select aria-label={`Role of ${member.user.login}`} value={member.role} onChange={(e) => setRole(e.target.value as Role)} disabled={action.busy}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        ) : (
          <RoleBadge role={member.role} />
        )}
      </td>
      <td className="hide-sm">
        {member.source === "repo" ? (
          <span className="badge" title={member.checked_at ? `Can read a linked repository; checked ${timeAgo(member.checked_at)}` : "Can read a linked repository"}>
            via repo
          </span>
        ) : (
          <span className="badge">invited</span>
        )}
      </td>
      <td className="small hide-sm" title={formatDate(member.created_at)}>
        {timeAgo(member.created_at)}
      </td>
      <td className="num">
        {admin && !self && member.source === "invite" ? (
          <button type="button" className="btn btn-ghost btn-small btn-danger" onClick={remove} disabled={action.busy}>
            Remove
          </button>
        ) : null}
      </td>
    </tr>
  );
}

function MembersTab({ project, admin }: { project: ProjectDetail; admin: boolean }) {
  const me = useMe();
  const members = useAsync(() => api.members(project.slug), [project.slug]);
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const invite = useAction();
  const cancel = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const name = login.trim().replace(/^@/, "");
    if (!name) return;
    const ok = await invite.run(() => api.invite(project.slug, name, role), `Invited ${name} as ${role}. They join when they next sign in (or at once if they have before).`);
    if (ok) {
      setLogin("");
      members.reload();
    }
  };
  return (
    <>
      {admin ? (
        <form className="panel form-panel" onSubmit={submit}>
          <h2 className="panel-title">Invite someone</h2>
          <div className="inline-form">
            <label className="sr-only" htmlFor="invite-login">
              GitHub login
            </label>
            <input id="invite-login" className="grow" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="GitHub login, e.g. octocat" maxLength={40} autoComplete="off" />
            <label className="sr-only" htmlFor="invite-role">
              Role
            </label>
            <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn-primary btn-small" disabled={invite.busy || !login.trim()}>
              {invite.busy ? "Inviting…" : "Invite"}
            </button>
          </div>
          <p className="small muted">Invites work before someone has ever signed in to cosmos. An invite wins over the role a linked repository gives.</p>
          <Feedback error={invite.error} done={invite.done} />
        </form>
      ) : null}
      <section className="panel" aria-labelledby="members-heading">
        <Async state={members} rows={4}>
          {({ items, invites }) => (
            <>
              <h2 id="members-heading" className="panel-title">
                Members <span className="muted small">{items.length}</span>
              </h2>
              {items.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">Person</th>
                        <th scope="col">Role</th>
                        <th scope="col" className="hide-sm">
                          Access
                        </th>
                        <th scope="col" className="hide-sm">
                          Joined
                        </th>
                        <th scope="col">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((m) => (
                        <MemberRow key={m.user.id} slug={project.slug} member={m} admin={admin} self={m.user.login === me?.login} onChanged={members.reload} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="No members yet." />
              )}
              <p className="small muted">Site admins can open every project; they are listed only when they are members too. People who join through a linked repository can be given another role, but not removed: unlink the repository or change their GitHub access instead.</p>
              {invites.length ? (
                <>
                  <h3 className="sub-heading">Pending invites</h3>
                  <ul className="invite-list">
                    {invites.map((i) => (
                      <li key={i.id}>
                        <span className="mono">{i.github_login}</span>
                        <RoleBadge role={i.role} />
                        <span className="small muted">
                          {i.invited_by ? `by ${i.invited_by} · ` : ""}
                          {timeAgo(i.created_at)}
                        </span>
                        {admin ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small push"
                            disabled={cancel.busy}
                            onClick={async () => {
                              if (await cancel.run(() => api.cancelInvite(project.slug, i.id))) members.reload();
                            }}
                          >
                            Cancel
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <Feedback error={cancel.error} />
                </>
              ) : null}
            </>
          )}
        </Async>
      </section>
    </>
  );
}

// --- storage --------------------------------------------------------------------------------

function StorageTab({ project, onSaved }: { project: ProjectDetail; onSaved: () => void }) {
  const me = useMe();
  const [gb, setGb] = useState(bytesToGb(project.quota_bytes));
  const save = useAction();
  useEffect(() => setGb(bytesToGb(project.quota_bytes)), [project.quota_bytes]);
  const parsed = gbToBytes(gb);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (parsed === undefined) return;
    if (await save.run(() => api.patchProject(project.slug, { quota_bytes: parsed }), "Quota saved.")) onSaved();
  };
  const quota = project.effective_quota_bytes;
  return (
    <section className="panel" aria-labelledby="storage-heading">
      <h2 id="storage-heading" className="panel-title">
        Storage
      </h2>
      <div className="stat-row">
        <div className="stat">
          <div className="stat-value">{formatBytes(project.bytes)}</div>
          <div className="stat-label">stored by {plural(project.runs, "run")}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{quota === null ? "∞" : formatBytes(quota)}</div>
          <div className="stat-label">{quota === null ? "no quota" : project.quota_bytes === null ? "quota (server default)" : "quota"}</div>
        </div>
      </div>
      <UsageBar bytes={project.bytes} quota={quota} />
      <p className="small muted">
        Each file counts once per project, however many runs share it. Uploads are refused while the project is over its quota; deleting runs frees space after 30 days.
      </p>
      {isSiteAdmin(me) ? (
        <form className="inline-form" onSubmit={submit}>
          <label className="field">
            <span className="field-label">Quota (GB)</span>
            <input value={gb} onChange={(e) => setGb(e.target.value)} inputMode="decimal" placeholder="server default" className="filter-small" aria-invalid={parsed === undefined ? true : undefined} />
          </label>
          <button type="submit" className="btn btn-small btn-primary" disabled={save.busy || parsed === undefined}>
            Save quota
          </button>
          <span className="small muted">Empty: the server default. 0: unlimited.</span>
        </form>
      ) : null}
      <Feedback error={save.error ?? (parsed === undefined ? "Enter a number of GB." : undefined)} done={save.done} />
    </section>
  );
}

// --- page -----------------------------------------------------------------------------------

export function ProjectSettingsPage() {
  const { project: slug = "", tab: wanted } = useParams();
  const tab: Tab = TABS.some((t) => t.id === wanted) ? (wanted as Tab) : "general";
  const project = useAsync(() => api.project(slug), [slug]);
  useDocumentTitle(`Settings · ${project.data?.name ?? slug}`);
  return (
    <div className="page page-narrow">
      <Async state={project} rows={6}>
        {(p) => {
          const admin = hasRole(p.role, "admin");
          return (
            <>
              <div className="page-head">
                <div className="project-title">
                  <ProjectAvatar slug={p.slug} name={p.name} size="lg" />
                  <div>
                    <p className="crumbs">{p.name}</p>
                    <h1>
                      Settings <RoleBadge role={p.role} />
                    </h1>
                  </div>
                </div>
              </div>
              <nav className="tabs" aria-label="Settings sections">
                {TABS.map((t) => (
                  <NavLink key={t.id} to={projectPath(p.slug, t.id === "general" ? "/settings" : `/settings/${t.id}`)} end className={({ isActive }) => (isActive || (t.id === "general" && tab === "general") ? "active" : "")}>
                    {t.label}
                    {t.id === "repos" ? <span className="tab-count">{p.repos.length}</span> : null}
                  </NavLink>
                ))}
              </nav>
              <div className="settings-body">
                {tab === "general" ? <GeneralTab key={p.slug} project={p} admin={admin} onSaved={project.reload} /> : null}
                {tab === "repos" ? <ReposTab project={p} admin={admin} onChanged={project.reload} /> : null}
                {tab === "members" ? <MembersTab project={p} admin={admin} /> : null}
                {tab === "storage" ? <StorageTab project={p} onSaved={project.reload} /> : null}
              </div>
            </>
          );
        }}
      </Async>
    </div>
  );
}
