import { useEffect, useRef, useState, type FormEvent } from "react";
import { NavLink, useNavigate, useParams } from "react-router-dom";
import { api, type GridKey, type GridSettings, type ProjectDetail, type ProjectMember, type ProjectRepo, type ProjectTag, type RepoCI, type Role, type TagColor } from "../api";
import { forgetProjectTags, TagChip } from "../components/Highlights";
import { Feedback, ReadOnly, useAction } from "../components/Forms";
import { ProjectAvatar, RepoIcon, RoleBadge, UsageBar } from "../components/Projects";
import { LiveLinks } from "../components/ShareButton";
import { Async, Empty } from "../components/States";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { GRID_KEYS, gridLabel } from "../lib/adapters";
import { formatBytes, formatDate, plural, timeAgo } from "../lib/format";
import { CI_OPTIONS } from "../lib/github";
import { normalizeTag } from "../lib/highlights";
import { bytesToGb, gbToBytes, hasRole, isSiteAdmin, normalizeRepo, projectPath, ROLES } from "../lib/projects";
import { AgentsTab } from "./ProjectAgentsTab";
import { HealthRulesTab } from "./settings/HealthRulesTab";

const WEBHOOK = /^https:\/\/[^\s/@]+\/\S*$/;

const TABS = [
  { id: "general", label: "General" },
  { id: "repos", label: "Repositories" },
  { id: "members", label: "Members" },
  { id: "tags", label: "Tags" },
  { id: "storage", label: "Storage" },
  { id: "health", label: "Health rules" },
  { id: "sharing", label: "Sharing" },
  { id: "agents", label: "Agents" },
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
  const [shareSlug, setShareSlug] = useState(project.settings.feedback_share_slug ?? false);
  const [webhook, setWebhook] = useState(project.settings.notify_webhook_url ?? "");
  const webhookBad = webhook.trim() !== "" && !WEBHOOK.test(webhook.trim());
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
    grid?.cols !== savedGrid?.cols ||
    shareSlug !== (project.settings.feedback_share_slug ?? false) ||
    (admin && (webhook.trim() || null) !== (project.settings.notify_webhook_url ?? null));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await save.run(
      () =>
        api.patchProject(project.slug, {
          name: name.trim(),
          description: description.trim(),
          settings: {
            repo_role: repoRole,
            repo_admins_are_admins: repoAdmins,
            default_branch: branch.trim() || null,
            grid,
            feedback_share_slug: shareSlug,
            ...(admin ? { notify_webhook_url: webhook.trim() || null } : {}),
          },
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
        <h3 className="sub-heading">Feedback</h3>
        <p className="muted small">
          Feedback sent from this project's pages can become issues on the cosmos GitHub repository, which people outside the project may read. They
          never include run names, transcript text or screenshots; by default they leave out the project's name too.
        </p>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <label className="check form-row-wide">
            <input type="checkbox" checked={shareSlug} onChange={(e) => setShareSlug(e.target.checked)} />
            Name this project (<span className="mono">{project.slug}</span>) in those GitHub issues
          </label>
        </fieldset>
        {admin ? (
          <>
            <h3 className="sub-heading">Chat notifications</h3>
            <p className="muted small">
              A Slack or Discord incoming webhook: cosmos posts the run&apos;s name, health and link there when a run is ready (with its regressions against the baseline, if any) or fails to parse. Only project admins see it.
            </p>
            <fieldset disabled={save.busy} className="form-grid">
              <label className="form-row form-row-wide">
                <span className="form-label">Webhook URL</span>
                <input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://hooks.slack.com/services/…" maxLength={500} aria-invalid={webhookBad || undefined} spellCheck={false} />
                {webhookBad ? <span className="field-error">An https URL, without a user name.</span> : null}
              </label>
            </fieldset>
          </>
        ) : null}
        {admin ? (
          <div className="form-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={!changed || save.busy || !name.trim() || gridClash || webhookBad}>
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

// --- tags -----------------------------------------------------------------------------------

type TagRow = Pick<ProjectTag, "tag" | "color" | "description"> & { key: number };

function TagsTab({ project, editor }: { project: ProjectDetail; editor: boolean }) {
  const loaded = useAsync(() => api.projectTags(project.slug), [project.slug]);
  const [rows, setRows] = useState<TagRow[]>();
  const [nextKey, setNextKey] = useState(1);
  const save = useAction();
  const vocabulary = loaded.data?.items.filter((t) => t.defined) ?? [];
  const undefinedTags = loaded.data?.items.filter((t) => !t.defined) ?? [];
  const colors: TagColor[] = loaded.data?.colors ?? ["gray"];
  useEffect(() => {
    if (loaded.data) setRows(loaded.data.items.filter((t) => t.defined).map((t, i) => ({ tag: t.tag, color: t.color, description: t.description, key: -1 - i })));
  }, [loaded.data]);
  const counts = new Map((loaded.data?.items ?? []).map((t) => [t.tag, t.count]));
  const edit = (key: number, patch: Partial<TagRow>) => setRows((all) => all?.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = (tag = "", color: TagColor = "gray") => {
    setRows((all) => [...(all ?? []), { tag, color, description: "", key: nextKey }]);
    setNextKey((k) => k + 1);
  };
  const problems = (rows ?? []).map((r, i, all) => {
    const tag = normalizeTag(r.tag);
    if (tag === null) return "letters, digits, - _ . : (up to 40)";
    if (all.findIndex((o) => normalizeTag(o.tag) === tag) !== i) return "listed twice";
    return null;
  });
  const dirty = JSON.stringify((rows ?? []).map(({ tag, color, description }) => [normalizeTag(tag), color, description.trim()])) !== JSON.stringify(vocabulary.map((t) => [t.tag, t.color, t.description]));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const items = (rows ?? []).map((r) => ({ tag: normalizeTag(r.tag)!, color: r.color, description: r.description.trim() }));
    if (await save.run(() => api.putProjectTags(project.slug, items), "Saved.")) {
      forgetProjectTags(project.slug);
      loaded.reload();
    }
  };
  return (
    <form className="panel form-panel" onSubmit={submit} aria-labelledby="tags-heading">
      <h2 id="tags-heading" className="panel-title">
        Highlight tags
      </h2>
      <p className="small muted tag-intro">
        The project&apos;s vocabulary for highlights, such as <code>auditor-leak</code>, <code>realism-break</code>, <code>harness-bug</code> or <code>interesting</code>. Each tag
        gets a colour on the board and a description that heads its section in the Markdown export. People can still use other tags; they show in gray.
      </p>
      {!editor ? <ReadOnly>Uploaders and admins edit the tags.</ReadOnly> : null}
      {rows === undefined ? (
        <Async state={loaded} rows={3}>
          {() => null}
        </Async>
      ) : (
        <fieldset disabled={!editor || save.busy}>
          {rows.length ? (
            <ul className="tag-editor">
              {rows.map((row, i) => (
                <li key={row.key}>
                  <TagChip tag={normalizeTag(row.tag) ?? (row.tag || "new tag")} color={row.color} count={counts.get(normalizeTag(row.tag) ?? "")} />
                  <label className="sr-only" htmlFor={`tag-${row.key}`}>
                    Tag
                  </label>
                  <input id={`tag-${row.key}`} value={row.tag} onChange={(e) => edit(row.key, { tag: e.target.value })} placeholder="tag" maxLength={41} aria-invalid={problems[i] ? true : undefined} className="tag-editor-name mono" spellCheck={false} />
                  <span className="tag-swatches" role="radiogroup" aria-label={`Colour of ${row.tag || "the new tag"}`}>
                    {colors.map((color) => (
                      <button key={color} type="button" role="radio" aria-checked={row.color === color} aria-label={color} title={color} className={`tag-swatch tag-${color}${row.color === color ? " active" : ""}`} onClick={() => edit(row.key, { color })} />
                    ))}
                  </span>
                  <label className="sr-only" htmlFor={`desc-${row.key}`}>
                    Description
                  </label>
                  <input id={`desc-${row.key}`} className="grow" value={row.description} onChange={(e) => edit(row.key, { description: e.target.value })} placeholder="What it means (optional)" maxLength={300} />
                  <button type="button" className="btn btn-ghost btn-small btn-danger" onClick={() => setRows((all) => all?.filter((r) => r.key !== row.key))} aria-label={`Remove ${row.tag || "this tag"}`}>
                    Remove
                  </button>
                  {problems[i] ? <span className="field-error tag-editor-error">{problems[i]}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No tags yet.">{editor ? <p>Add the tags your team uses to sort findings.</p> : null}</Empty>
          )}
          {editor ? (
            <div className="form-actions">
              <button type="button" className="btn btn-small" onClick={() => add()}>
                Add a tag
              </button>
              <button type="submit" className="btn btn-primary btn-small" disabled={!dirty || save.busy || problems.some(Boolean)}>
                {save.busy ? "Saving…" : "Save tags"}
              </button>
              <Feedback error={save.error} done={save.done} />
            </div>
          ) : null}
        </fieldset>
      )}
      {undefinedTags.length ? (
        <>
          <h3 className="sub-heading">Also in use</h3>
          <p className="small muted">Tags on highlights that are not in the vocabulary{editor ? "; click one to add it" : ""}.</p>
          <ul className="tag-in-use">
            {undefinedTags.map((t) => (
              <li key={t.tag}>
                {editor && !(rows ?? []).some((r) => normalizeTag(r.tag) === t.tag) ? (
                  <button type="button" className="tag-add" onClick={() => add(t.tag)} title={`Add ${t.tag} to the vocabulary`}>
                    <TagChip tag={t.tag} count={t.count} />
                  </button>
                ) : (
                  <TagChip tag={t.tag} count={t.count} />
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </form>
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

// --- sharing --------------------------------------------------------------------------------

const MAX_SHARE_DAYS = 365;

function SharingTab({ project, admin, onSaved }: { project: ProjectDetail; admin: boolean; onSaved: () => void }) {
  const sharing = project.settings.sharing ?? { enabled: false, max_days: 30 };
  const [enabled, setEnabled] = useState(sharing.enabled);
  const [forever, setForever] = useState(sharing.max_days === null);
  const [days, setDays] = useState(String(sharing.max_days ?? 30));
  const [all, setAll] = useState(false);
  const save = useAction();
  const uploader = hasRole(project.role, "uploader");
  const links = useAsync(
    () => (uploader ? api.shareLinks({ project: project.slug, status: all ? "all" : "live" }) : Promise.resolve({ items: [] })),
    [project.slug, uploader, all],
  );
  const parsed = Number(days);
  const daysOk = forever || (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_SHARE_DAYS);
  const maxDays = forever ? null : parsed;
  const changed = enabled !== sharing.enabled || (daysOk && maxDays !== sharing.max_days);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!daysOk) return;
    const ok = await save.run(() => api.patchProject(project.slug, { settings: { sharing: { enabled, max_days: maxDays } } }), enabled ? "Saved. Uploaders can share now." : "Saved. Share links are off.");
    if (ok) {
      onSaved();
      links.reload();
    }
  };
  return (
    <>
      <form className="panel form-panel" onSubmit={submit}>
        <h2 className="panel-title">Share links</h2>
        <p className="muted small">
          Read-only links to one run, sample, branch or range of messages, for people without an account: a reviewer, a collaborator at another lab, a
          paper&apos;s readers. A link reaches what it was made for and nothing else of the project. Uploaders and admins create them with the Share button;
          their creator and project admins revoke them.
        </p>
        {!admin ? <ReadOnly>Only project admins change these settings.</ReadOnly> : null}
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <label className="check form-row-wide">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Allow share links in {project.name}
          </label>
          <label className="form-row">
            <span className="form-label">Links expire within (days)</span>
            <input value={forever ? "" : days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} inputMode="numeric" disabled={forever} placeholder="no limit" aria-invalid={!daysOk ? true : undefined} />
          </label>
          <label className="check form-row-wide">
            <input type="checkbox" checked={forever} onChange={(e) => setForever(e.target.checked)} />
            Also allow links that never expire
          </label>
          {!daysOk ? <p className="form-row-wide error-text small">Enter a number of days from 1 to {MAX_SHARE_DAYS}.</p> : null}
        </fieldset>
        <p className="small muted">
          Turning sharing off closes every link at once; links that have not expired or been revoked open again if it is turned back on. The days count from
          each link&apos;s creation and apply to the links already made: lowering them, or no longer allowing links that never expire, shortens those links
          at once (older ones expire), and raising them again does not lengthen them.
        </p>
        {admin ? (
          <div className="form-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={!changed || !daysOk || save.busy}>
              {save.busy ? "Saving…" : "Save changes"}
            </button>
            <Feedback error={save.error} done={save.done} />
          </div>
        ) : null}
      </form>
      {uploader ? (
        <section className="panel" aria-labelledby="share-links-heading">
          <h2 id="share-links-heading" className="panel-title">
            {all ? "All links" : "Live links"}
            {links.data ? <span className="tab-count">{links.data.items.length}</span> : null}
            <label className="check push small">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              Show expired and revoked
            </label>
          </h2>
          <Async state={links} rows={3}>
            {({ items }) =>
              items.length ? (
                <LiveLinks links={items} onChanged={links.reload} showTarget />
              ) : (
                <p className="muted small">{all ? "No links yet." : "No live links."} Share a run, sample or branch from its page.</p>
              )
            }
          </Async>
        </section>
      ) : null}
    </>
  );
}

// --- page -----------------------------------------------------------------------------------

/** On phones the tabs scroll sideways: bring the active one into view, without scrolling the page. */
function revealActiveTab(nav: HTMLElement | null) {
  const active = nav?.querySelector<HTMLElement>(".active");
  if (!nav || !active) return;
  const box = nav.getBoundingClientRect();
  const tab = active.getBoundingClientRect();
  if (tab.right > box.right) nav.scrollLeft += tab.right - box.right + 16;
  else if (tab.left < box.left) nav.scrollLeft -= box.left - tab.left + 16;
}

export function ProjectSettingsPage() {
  const { project: slug = "", tab: wanted } = useParams();
  const tab: Tab = TABS.some((t) => t.id === wanted) ? (wanted as Tab) : "general";
  const project = useAsync(() => api.project(slug), [slug]);
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => revealActiveTab(tabs.current), [tab, project.data]);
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
              <nav className="tabs" aria-label="Settings sections" ref={tabs}>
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
                {tab === "tags" ? <TagsTab project={p} editor={hasRole(p.role, "uploader")} /> : null}
                {tab === "storage" ? <StorageTab project={p} onSaved={project.reload} /> : null}
                {tab === "health" ? <HealthRulesTab project={p} admin={admin} /> : null}
                {tab === "sharing" ? <SharingTab key={p.slug} project={p} admin={admin} onSaved={project.reload} /> : null}
                {tab === "agents" ? <AgentsTab project={p} canCreate={hasRole(p.role, "uploader")} admin={admin} onProjectSaved={project.reload} /> : null}
              </div>
            </>
          );
        }}
      </Async>
    </div>
  );
}
