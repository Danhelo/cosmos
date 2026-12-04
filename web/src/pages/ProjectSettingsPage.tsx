import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, type GridKey, type GridSettings, type ProjectDetail, type ProjectMember, type ProjectRepo, type ProjectTag, type RepoCI, type Role, type TagColor } from "../api";
import { forgetProjectTags, TagChip } from "../components/Highlights";
import { Feedback, ReadOnly, useAction } from "../components/Forms";
import { ProjectAvatar, RepoIcon, RoleBadge, UsageBar } from "../components/Projects";
import { scriptsLabel } from "../components/reports/FrameReport";
import { LiveLinks } from "../components/ShareButton";
import { ShellFrame } from "../components/Shells";
import { Async } from "../components/States";
import { Avatar, Badge, Button, Checkbox, EmptyState, Field, FilterChip, Icon, Input, PageHeader, Select, Textarea, useConfirm, useToast } from "../components/ui";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { GRID_KEYS, gridLabel } from "../lib/adapters";
import { formatBytes, formatDate, plural, timeAgo } from "../lib/format";
import { CI_OPTIONS } from "../lib/github";
import { normalizeTag } from "../lib/highlights";
import { bytesToGb, gbToBytes, hasRole, isSiteAdmin, normalizeRepo, projectPath, roleIn, ROLES, runsPath } from "../lib/projects";
import { SETTINGS_SECTIONS, settingsPath, settingsSections, settingsTab } from "../lib/shell";
import { HealthRulesTab } from "./settings/HealthRulesTab";
import { SaveBar } from "./settings/SaveBar";

const WEBHOOK = /^https:\/\/[^\s/@]+\/\S*$/;

// --- general --------------------------------------------------------------------------------

function GeneralTab({ project, admin, onSaved, onDiscard }: { project: ProjectDetail; admin: boolean; onSaved: () => void; onDiscard: () => void }) {
  const me = useMe();
  const reloadMe = useReloadMe();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [repoRole, setRepoRole] = useState(project.settings.repo_role);
  const [repoAdmins, setRepoAdmins] = useState(project.settings.repo_admins_are_admins);
  const [branch, setBranch] = useState(project.settings.default_branch ?? "");
  const [gridRows, setGridRows] = useState<GridKey | "">(project.settings.grid?.rows ?? "");
  const [gridCols, setGridCols] = useState<GridKey | "">(project.settings.grid?.cols ?? "");
  const [shareSlug, setShareSlug] = useState(project.settings.feedback_share_slug ?? false);
  const [webhook, setWebhook] = useState(project.settings.notify_webhook_url ?? "");
  const [scripts, setScripts] = useState(project.settings.reports?.scripts ?? true);
  const scriptsHint = useId();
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
    scripts !== (project.settings.reports?.scripts ?? true) ||
    (admin && (webhook.trim() || null) !== (project.settings.notify_webhook_url ?? null));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await save.run(() =>
      api.patchProject(project.slug, {
        name: name.trim(),
        description: description.trim(),
        settings: {
          repo_role: repoRole,
          repo_admins_are_admins: repoAdmins,
          default_branch: branch.trim() || null,
          grid,
          feedback_share_slug: shareSlug,
          reports: { scripts },
          ...(admin ? { notify_webhook_url: webhook.trim() || null } : {}),
        },
      }),
    );
    if (ok) {
      toast("Saved");
      onSaved();
      reloadMe();
    }
  };
  const destroy = async () => {
    const ok = await confirm({
      title: `Delete the project “${project.name}”?`,
      body: "Its runs and comments disappear for everyone at once and are removed for good after 30 days.",
      confirmLabel: "Delete project",
      typeToConfirm: project.slug,
    });
    if (!ok) return;
    if (await remove.run(() => api.deleteProject(project.slug))) {
      toast(`Deleted “${project.name}”`);
      await reloadMe();
      navigate("/");
    }
  };

  return (
    <>
      <form className="panel form-panel" onSubmit={submit} aria-labelledby="general-project">
        {!admin ? <ReadOnly>Only project admins change these settings.</ReadOnly> : null}
        <h2 className="form-section-title" id="general-project">
          Project
        </h2>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />}</Field>
          <div className="ui-field">
            <span className="field-label">URL</span>
            <span className="mono small form-static">{projectPath(project.slug)}</span>
          </div>
          <Field label="Description" className="form-row-wide">
            {(id) => <Textarea id={id} value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={2000} placeholder="What this team evaluates" />}
          </Field>
          {/* spec 16 §2.9: the switch for admins, its state as text for everyone else */}
          {admin ? (
            <div className="ui-field form-row-wide">
              <Checkbox label="Uploaded pages run their scripts" checked={scripts} onChange={(e) => setScripts(e.target.checked)} aria-describedby={scriptsHint} />
              <span className="field-help" id={scriptsHint}>
                In a sandboxed frame with no network. Turn off to show them as static pages.
              </span>
            </div>
          ) : (
            <span className="small form-static form-row-wide">{scriptsLabel(scripts)}</span>
          )}
        </fieldset>
        <h2 className="form-section-title">Repository access</h2>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <Field label="People who can read a linked repo join as">
            {(id) => (
              <Select id={id} value={repoRole} onChange={(e) => setRepoRole(e.target.value as "viewer" | "uploader")}>
                <option value="viewer">viewer</option>
                <option value="uploader">uploader</option>
              </Select>
            )}
          </Field>
          <Field label="Default branch">{(id) => <Input id={id} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={project.repos[0]?.default_branch ?? "the repository's"} maxLength={255} />}</Field>
          <Checkbox className="form-row-wide" label="Repository admins become project admins" checked={repoAdmins} onChange={(e) => setRepoAdmins(e.target.checked)} />
        </fieldset>
        <h2 className="form-section-title">Run grid</h2>
        <p className="muted small form-intro">
          How a run page groups its samples. By default multi-agent audits (ma-auto-evals runs) show Scenario × Condition and other Inspect runs Task × Model; choose both axes to use one grid for every
          run of the project.
        </p>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          {(
            [
              ["Rows", gridRows, setGridRows],
              ["Columns", gridCols, setGridCols],
            ] as const
          ).map(([label, value, setValue]) => (
            <Field key={label} label={label}>
              {(id) => (
                <Select id={id} value={value} onChange={(e) => setValue(e.target.value as GridKey | "")}>
                  <option value="">the run&apos;s default</option>
                  {GRID_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {gridLabel(key)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ))}
          {gridClash ? <p className="form-row-wide error-text small">Rows and columns must group by different things.</p> : null}
          {!gridClash && Boolean(gridRows) !== Boolean(gridCols) ? <p className="form-row-wide muted small">Choose both axes, or the runs keep their default grid.</p> : null}
        </fieldset>
        <h2 className="form-section-title">Feedback</h2>
        <p className="muted small form-intro">
          Feedback sent from this project&apos;s pages can become issues on the cosmos GitHub repository, which people outside the project may read. They never include run names,
          transcript text or screenshots; by default they leave out the project&apos;s name too.
        </p>
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <Checkbox
            className="form-row-wide"
            label={
              // one element, so the kit's flex label keeps the sentence on one line of text
              <span>
                Name this project (<span className="mono">{project.slug}</span>) in those GitHub issues
              </span>
            }
            checked={shareSlug}
            onChange={(e) => setShareSlug(e.target.checked)}
          />
        </fieldset>
        {admin ? (
          <>
            <h2 className="form-section-title">Chat notifications</h2>
            <p className="muted small form-intro">
              A Slack or Discord incoming webhook: cosmos posts the run&apos;s name, health and link there when a run is ready (with its regressions against the baseline, if any) or
              fails to parse. Only project admins see it.
            </p>
            <fieldset disabled={save.busy} className="form-grid">
              <Field label="Webhook URL" className="form-row-wide" error={webhookBad ? "An https URL, without a user name." : undefined}>
                {(id, describedBy) => (
                  <Input id={id} value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://hooks.slack.com/services/…" maxLength={500} aria-invalid={webhookBad || undefined} aria-describedby={describedBy} spellCheck={false} />
                )}
              </Field>
            </fieldset>
          </>
        ) : null}
        {admin ? <SaveBar dirty={changed} busy={save.busy} blocked={!name.trim() || gridClash || webhookBad} onDiscard={onDiscard} error={save.error} /> : null}
      </form>
      {isSiteAdmin(me) ? (
        <section className="panel danger-zone" aria-labelledby="danger-heading">
          <h2 id="danger-heading" className="form-section-title">
            Delete project
          </h2>
          <p className="small muted">Hides the project, its runs and comments from everyone at once. They are removed for good after 30 days. Only site admins can do this.</p>
          <Button variant="danger-ghost" size="sm" icon="trash" onClick={destroy} disabled={remove.busy}>
            Delete {project.name}…
          </Button>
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
          <Checkbox key={option.key} title={option.help} label={option.label} checked={ci[option.key]} onChange={(e) => toggle(option.key, e.target.checked)} />
        ))}
      </fieldset>
      {save.error ? <span className="error-text small">{save.error}</span> : null}
    </div>
  );
}

function ReposTab({ project, admin, onChanged }: { project: ProjectDetail; admin: boolean; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [repo, setRepo] = useState("");
  const add = useAction();
  const remove = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  const normalized = normalizeRepo(repo);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!normalized) {
      add.setError("Enter a GitHub repository as owner/name.");
      return;
    }
    if (await add.run(() => api.addRepo(project.slug, normalized))) {
      toast(`Linked ${normalized}`);
      setRepo("");
      onChanged();
    }
  };
  const unlink = async (fullName: string) => {
    const ok = await confirm({ title: `Unlink ${fullName}?`, body: "People who are members only through it lose access at their next check.", confirmLabel: "Unlink" });
    if (!ok) return;
    if (await remove.run(() => api.removeRepo(project.slug, fullName))) {
      toast(`Unlinked ${fullName}`);
      // its row (and the Unlink… that had focus) goes: the section's heading keeps the keyboard here
      heading.current?.focus();
      onChanged();
    }
  };
  return (
    <section className="panel" aria-labelledby="repos-heading">
      <h2 id="repos-heading" className="form-section-title" ref={heading} tabIndex={-1}>
        Linked repositories <span className="muted small">{plural(project.repos.length, "repository", "repositories")}</span>
      </h2>
      <p className="small muted form-intro">
        Anyone who can read a linked repository on GitHub (push to it, for a public one) can open this project, as <strong>{project.settings.repo_role}</strong>
        {project.settings.repo_admins_are_admins ? " (repository admins as admin)" : ""}. A role you set for one of them under Members stays theirs. Access is checked when they sign
        in and again every hour.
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
                {!r.active ? (
                  <Badge tone="notice" glyph="triangle">
                    inactive
                  </Badge>
                ) : null}
                {r.app_installed ? <Badge variant="outline">app installed</Badge> : null}
              </span>
              {admin ? (
                <span className="row-actions">
                  <Button variant="danger-ghost" size="sm" onClick={() => unlink(r.full_name)} disabled={remove.busy}>
                    Unlink…
                  </Button>
                </span>
              ) : null}
              {project.github_app && r.app_installed ? <RepoCIOptions slug={project.slug} repo={r} admin={admin} onChanged={onChanged} /> : null}
              {project.github_app && !r.app_installed ? (
                <p className="repo-hint small">
                  <Icon name="triangle" size={14} className="repo-hint-icon" />
                  <span>
                    {project.github_app.install_url ? (
                      <a href={project.github_app.install_url} target="_blank" rel="noopener noreferrer">
                        Install the cosmos App on {r.full_name}
                      </a>
                    ) : (
                      <>Install the cosmos App on {r.full_name}</>
                    )}{" "}
                    so its members can open this project, and for uploads from Actions and check runs.
                  </span>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState drawing="first" title="No linked repositories">
          Without one, only invited members and site admins can open this project.
        </EmptyState>
      )}
      <Feedback error={remove.error} />
      {admin ? (
        <form className="inline-form repo-add" onSubmit={submit}>
          <label htmlFor="repo-input" className="sr-only">
            Repository
          </label>
          <Input id="repo-input" className="grow" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name or https://github.com/owner/name" aria-invalid={repo && !normalized ? true : undefined} />
          <Button type="submit" variant="primary" size="sm" loading={add.busy} disabled={!repo.trim()}>
            {add.busy ? "Checking…" : "Link repository"}
          </Button>
        </form>
      ) : (
        <ReadOnly>Only project admins link repositories.</ReadOnly>
      )}
      {admin ? (
        <p className="small muted">
          You need push access to a repository to link it{project.github_app ? ", and the cosmos GitHub App installed on it" : ""}. A repository can be linked to one project only. Then anyone who can read it on GitHub opens the project (for a public repository, anyone who can push to it).
          {project.github_app?.install_url ? (
            <>
              {" "}
              <a href={project.github_app.install_url} target="_blank" rel="noopener noreferrer">
                Install the App
              </a>{" "}
              on more repositories: GitHub then brings you back here to link them. If GitHub answers with a 404, the App can only be installed on its
              owner's account; ask the site admin to make it public.
            </>
          ) : null}
        </p>
      ) : null}
      <Feedback error={add.error} />
    </section>
  );
}

// --- members --------------------------------------------------------------------------------

function MemberRow({ slug, member, admin, self, onChanged, onRemoved }: { slug: string; member: ProjectMember; admin: boolean; self: boolean; onChanged: () => void; onRemoved: () => void }) {
  const action = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const login = member.user.login;
  const setRole = async (role: Role) => {
    if (await action.run(() => api.patchMember(slug, member.user.id, role))) {
      toast(`${login} is now ${role}`);
      onChanged();
    }
  };
  const remove = async () => {
    const ok = await confirm({ title: `Remove ${login} from this project?`, body: "They lose access at once. Invite them again to bring them back.", confirmLabel: "Remove" });
    if (!ok) return;
    if (await action.run(() => api.removeMember(slug, member.user.id))) {
      toast(`Removed ${login}`);
      onRemoved();
    }
  };
  return (
    <tr>
      <td data-label="Person">
        <span className="person">
          <Avatar kind="user" login={login} src={member.user.avatar_url} />
          <span>
            <strong>{login}</strong>
            {self ? <span className="muted small"> (you)</span> : null}
            {member.user.name ? <span className="muted small block">{member.user.name}</span> : null}
          </span>
        </span>
        {action.error ? <div className="error-text small">{action.error}</div> : null}
      </td>
      <td data-label="Role">
        {admin && !self ? (
          <Select size="sm" aria-label={`Role of ${login}`} value={member.role} onChange={(e) => setRole(e.target.value as Role)} disabled={action.busy}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        ) : (
          <RoleBadge role={member.role} />
        )}
      </td>
      <td data-label="Access">
        {member.source === "repo" ? (
          <Badge variant="outline" title={member.checked_at ? `Can read a linked repository; checked ${timeAgo(member.checked_at)}` : "Can read a linked repository"}>
            via repo
          </Badge>
        ) : (
          <Badge variant="outline">invited</Badge>
        )}
      </td>
      <td className="small" data-label="Joined" title={formatDate(member.created_at)}>
        {timeAgo(member.created_at)}
      </td>
      <td className="row-actions">
        {admin && !self && member.source === "invite" ? (
          <Button variant="danger-ghost" size="sm" onClick={remove} disabled={action.busy} aria-label={`Remove ${login}…`}>
            Remove…
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

function MembersTab({ project, admin }: { project: ProjectDetail; admin: boolean }) {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const members = useAsync(() => api.members(project.slug), [project.slug]);
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const invite = useAction();
  const cancel = useAction();
  // a removed member's row or a cancelled invite goes with the button that had focus: the heading keeps it here
  const heading = useRef<HTMLHeadingElement>(null);
  const removed = () => {
    heading.current?.focus();
    members.reload();
  };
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
  const cancelInvite = async (id: number, who: string) => {
    const ok = await confirm({ title: `Cancel the invite to ${who}?`, body: "They will not join when they next sign in. You can invite them again.", confirmLabel: "Cancel invite" });
    if (ok && (await cancel.run(() => api.cancelInvite(project.slug, id)))) {
      toast(`Cancelled the invite to ${who}`);
      removed();
    }
  };
  return (
    <>
      {admin ? (
        <form className="panel form-panel" onSubmit={submit} aria-labelledby="invite-heading">
          <h2 className="form-section-title" id="invite-heading">
            Invite someone
          </h2>
          <div className="inline-form">
            <label className="sr-only" htmlFor="invite-login">
              GitHub login
            </label>
            <Input id="invite-login" className="grow" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="GitHub login, e.g. octocat" maxLength={40} autoComplete="off" />
            <label className="sr-only" htmlFor="invite-role">
              Role
            </label>
            <Select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="primary" size="sm" loading={invite.busy} disabled={!login.trim()}>
              {invite.busy ? "Inviting…" : "Invite"}
            </Button>
          </div>
          <p className="small muted">Invites work before someone has ever signed in to cosmos. An invite wins over the role a linked repository gives.</p>
          <Feedback error={invite.error} done={invite.done} />
        </form>
      ) : null}
      <section className="panel" aria-labelledby="members-heading">
        <Async state={members} rows={4}>
          {({ items, invites }) => (
            <>
              <h2 id="members-heading" className="form-section-title" ref={heading} tabIndex={-1}>
                Members <span className="muted small">{items.length}</span>
              </h2>
              {items.length ? (
                <div className="table-wrap">
                  <table className="table table-stack members-table">
                    <thead>
                      <tr>
                        <th scope="col">Person</th>
                        <th scope="col">Role</th>
                        <th scope="col">Access</th>
                        <th scope="col">Joined</th>
                        <th scope="col">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((m) => (
                        <MemberRow key={m.user.id} slug={project.slug} member={m} admin={admin} self={m.user.login === me?.login} onChanged={members.reload} onRemoved={removed} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState drawing="first" title="No members yet" />
              )}
              <p className="small muted">
                Site admins can open every project; they are listed only when they are members too. People who join through a linked repository can be given another role, but not
                removed: unlink the repository or change their GitHub access instead.
              </p>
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
                          <span className="row-actions push">
                            <Button variant="ghost" size="sm" disabled={cancel.busy} onClick={() => cancelInvite(i.id, i.github_login)}>
                              Cancel invite…
                            </Button>
                          </span>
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

/** A tag as it looks in a filter: its colour's dot, its name and how many highlights use it. */
function TagPreview({ tag, color, count }: { tag: string; color: TagColor; count?: number }) {
  return (
    <span className="chip filter-chip tag-preview">
      <span className={`chip-dot tag-dot-${color}`} aria-hidden="true" />
      <span className="filter-chip-label">{tag}</span>
      {count !== undefined ? <span className="filter-chip-count num">{count}</span> : null}
    </span>
  );
}

/** How many runs, samples, branches and messages carry each tag, each linked to the runs that carry it. */
function TagUses({ project, items }: { project: string; items: readonly ProjectTag[] }) {
  const used = items.filter((t) => t.tagged).sort((a, b) => (b.tagged ?? 0) - (a.tagged ?? 0) || a.tag.localeCompare(b.tag));
  return (
    <>
      <h3 className="sub-heading">Tagged</h3>
      {used.length ? (
        <>
          <p className="small muted">How many runs, samples, branches and messages carry each tag. Each opens the runs that carry it.</p>
          <ul className="tag-uses chip-list">
            {used.map((t) => (
              <li key={t.tag}>
                <Link to={runsPath(project, `?tag=${encodeURIComponent(t.tag)}`)} className="tag-use-link" aria-label={`${t.tag}: ${plural(t.tagged ?? 0, "use")}, show the runs`}>
                  <TagChip tag={t.tag} color={t.color} count={t.tagged} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="small muted">Nothing is tagged yet. Add a tag from a run&apos;s header, a sample, a branch or a message.</p>
      )}
    </>
  );
}

function TagsTab({ project, editor, onDiscard }: { project: ProjectDetail; editor: boolean; onDiscard: () => void }) {
  const toast = useToast();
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
    if (await save.run(() => api.putProjectTags(project.slug, items))) {
      toast("Saved");
      forgetProjectTags(project.slug);
      loaded.reload();
    }
  };
  return (
    <form className="panel form-panel" onSubmit={submit} aria-labelledby="tags-heading">
      <h2 id="tags-heading" className="form-section-title">
        Tags
      </h2>
      <p className="small muted tag-intro form-intro">
        The project&apos;s vocabulary for highlights and for the tags on runs, samples, branches and messages, such as <code>auditor-leak</code>, <code>realism-break</code>,{" "}
        <code>harness-bug</code> or <code>interesting</code>. Each tag gets a colour on the board and on its chips, and a description that heads its section in the Markdown export. People can
        still use other tags; they show in gray.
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
                  <TagPreview tag={normalizeTag(row.tag) ?? (row.tag || "new tag")} color={row.color} count={counts.get(normalizeTag(row.tag) ?? "")} />
                  <label className="sr-only" htmlFor={`tag-${row.key}`}>
                    Tag
                  </label>
                  <Input id={`tag-${row.key}`} value={row.tag} onChange={(e) => edit(row.key, { tag: e.target.value })} placeholder="tag" maxLength={41} aria-invalid={problems[i] ? true : undefined} className="tag-editor-name mono" spellCheck={false} />
                  <span className="tag-swatches" role="radiogroup" aria-label={`Colour of ${row.tag || "the new tag"}`}>
                    {colors.map((color) => (
                      <button key={color} type="button" role="radio" aria-checked={row.color === color} aria-label={color} title={color} className={`tag-swatch tag-${color}${row.color === color ? " active" : ""}`} onClick={() => edit(row.key, { color })} />
                    ))}
                    <span className="tag-swatch-name small muted" aria-hidden="true">
                      {row.color}
                    </span>
                  </span>
                  <label className="sr-only" htmlFor={`desc-${row.key}`}>
                    Description
                  </label>
                  <Input id={`desc-${row.key}`} className="grow" value={row.description} onChange={(e) => edit(row.key, { description: e.target.value })} placeholder="What it means (optional)" maxLength={300} />
                  {editor ? <Button variant="danger-ghost" size="sm" icon="trash" iconOnly title="Remove" onClick={() => setRows((all) => all?.filter((r) => r.key !== row.key))} aria-label={`Remove ${row.tag || "this tag"}`} /> : null}
                  {problems[i] ? <span className="field-error tag-editor-error">{problems[i]}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState drawing="first" title="No tags yet">
              {editor ? "Add the tags your team uses to sort findings." : null}
            </EmptyState>
          )}
          {editor ? (
            <div className="form-actions tag-actions">
              <Button size="sm" icon="plus" onClick={() => add()}>
                Add a tag
              </Button>
            </div>
          ) : null}
          {editor ? <SaveBar dirty={dirty} busy={save.busy} blocked={problems.some(Boolean)} label="Save tags" onDiscard={onDiscard} error={save.error} /> : null}
        </fieldset>
      )}
      {/* what is in use shows with the editor, not before it: drawn under the loading rows, it would move down
          when the editor takes their place */}
      {rows !== undefined && undefinedTags.length ? (
        <>
          <h3 className="sub-heading">Also in use</h3>
          <p className="small muted">Tags on highlights, runs, samples, branches or messages that are not in the vocabulary{editor ? "; click one to add it" : ""}.</p>
          <ul className="tag-in-use chip-list">
            {undefinedTags.map((t) => (
              <li key={t.tag}>
                {editor && !(rows ?? []).some((r) => normalizeTag(r.tag) === t.tag) ? (
                  <FilterChip dot="gray" count={t.count + (t.tagged ?? 0)} onClick={() => add(t.tag)} title={`Add ${t.tag} to the vocabulary`}>
                    {t.tag}
                  </FilterChip>
                ) : (
                  <TagPreview tag={t.tag} color="gray" count={t.count + (t.tagged ?? 0)} />
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {rows !== undefined ? <TagUses project={project.slug} items={loaded.data?.items ?? []} /> : null}
    </form>
  );
}

// --- storage --------------------------------------------------------------------------------

function StorageTab({ project, onSaved }: { project: ProjectDetail; onSaved: () => void }) {
  const me = useMe();
  const toast = useToast();
  const [gb, setGb] = useState(bytesToGb(project.quota_bytes));
  const save = useAction();
  useEffect(() => setGb(bytesToGb(project.quota_bytes)), [project.quota_bytes]);
  const parsed = gbToBytes(gb);
  const dirty = gb.trim() !== bytesToGb(project.quota_bytes).trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (parsed === undefined || !dirty) return;
    if (await save.run(() => api.patchProject(project.slug, { quota_bytes: parsed }))) {
      toast("Quota saved");
      onSaved();
    }
  };
  const quota = project.effective_quota_bytes;
  return (
    <section className="panel" aria-labelledby="storage-heading">
      <h2 id="storage-heading" className="form-section-title">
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
      <p className="small muted">Each file counts once per project, however many runs share it. Uploads are refused while the project is over its quota; deleting runs frees space after 30 days.</p>
      {isSiteAdmin(me) ? (
        // the same save bar as every settings form: Save once the quota changed, and Discard
        <form className="storage-quota" onSubmit={submit}>
          <Field label="Quota (GB)" hint="Empty: the server default. 0: unlimited." error={parsed === undefined ? "Enter a number of GB." : undefined}>
            {(id, describedBy) => <Input id={id} value={gb} onChange={(e) => setGb(e.target.value)} inputMode="decimal" placeholder="server default" className="filter-small" aria-invalid={parsed === undefined ? true : undefined} aria-describedby={describedBy} />}
          </Field>
          <SaveBar dirty={dirty} busy={save.busy} blocked={parsed === undefined} label="Save quota" onDiscard={() => setGb(bytesToGb(project.quota_bytes))} error={save.error} />
        </form>
      ) : null}
    </section>
  );
}

// --- sharing --------------------------------------------------------------------------------

const MAX_SHARE_DAYS = 365;

function SharingTab({ project, admin, onSaved, onDiscard }: { project: ProjectDetail; admin: boolean; onSaved: () => void; onDiscard: () => void }) {
  const toast = useToast();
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
    { keepPrevious: true },
  );
  const parsed = Number(days);
  const daysOk = forever || (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_SHARE_DAYS);
  const maxDays = forever ? null : parsed;
  const changed = enabled !== sharing.enabled || forever !== (sharing.max_days === null) || (!forever && days !== String(sharing.max_days ?? 30));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!daysOk) return;
    if (await save.run(() => api.patchProject(project.slug, { settings: { sharing: { enabled, max_days: maxDays } } }))) {
      toast(enabled ? "Saved. Uploaders can share now." : "Saved. Share links are off.");
      onSaved();
      links.reload();
    }
  };
  return (
    <>
      <form className="panel form-panel" onSubmit={submit} aria-labelledby="sharing-heading">
        <h2 className="form-section-title" id="sharing-heading">
          Share links
        </h2>
        <p className="muted small form-intro">
          Read-only links to one run, sample, branch or range of messages, for people without an account: a reviewer, a collaborator at another lab, a paper&apos;s readers. A link
          reaches what it was made for and nothing else of the project. Uploaders and admins create them with the Share button; their creator and project admins revoke them.
        </p>
        {!admin ? <ReadOnly>Only project admins change these settings.</ReadOnly> : null}
        <fieldset disabled={!admin || save.busy} className="form-grid">
          <Checkbox className="form-row-wide" label={`Allow share links in ${project.name}`} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <Field label="Links expire within (days)" error={!daysOk ? `Enter a number of days from 1 to ${MAX_SHARE_DAYS}.` : undefined}>
            {(id, describedBy) => (
              <Input id={id} value={forever ? "" : days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} inputMode="numeric" disabled={forever} placeholder="no limit" aria-invalid={!daysOk ? true : undefined} aria-describedby={describedBy} />
            )}
          </Field>
          <Checkbox className="form-row-wide" label="Also allow links that never expire" checked={forever} onChange={(e) => setForever(e.target.checked)} />
        </fieldset>
        <p className="small muted">
          Turning sharing off closes every link at once; links that have not expired or been revoked open again if it is turned back on. The days count from each link&apos;s creation
          and apply to the links already made: lowering them, or no longer allowing links that never expire, shortens those links at once (older ones expire), and raising them
          again does not lengthen them.
        </p>
        {admin ? <SaveBar dirty={changed} busy={save.busy} blocked={!daysOk} onDiscard={onDiscard} error={save.error} /> : null}
      </form>
      {uploader ? (
        <section className="panel" aria-labelledby="share-links-heading">
          <div className="share-links-head">
            <h2 id="share-links-heading" className="form-section-title">
              {all ? "All links" : "Live links"}
              {links.data ? <span className="muted small num">{links.data.items.length}</span> : null}
            </h2>
            <Checkbox className="small" label="Show expired and revoked" checked={all} onChange={(e) => setAll(e.target.checked)} />
          </div>
          <Async state={links} rows={3}>
            {({ items }) => <LiveLinks links={items} onChanged={links.reload} showTarget empty={`${all ? "No links yet." : "No live links."} Share a run, sample or branch from its page.`} />}
          </Async>
        </section>
      ) : null}
    </>
  );
}

// --- page -----------------------------------------------------------------------------------

/** `/p/<slug>/settings[/<section>]`: the project settings shell, its sections in four groups. */
export function ProjectSettingsPage() {
  const { project: slug = "", tab: wanted } = useParams();
  const { pathname } = useLocation();
  const tab = settingsTab(wanted);
  const project = useAsync(() => api.project(slug), [slug]);
  const role = roleIn(useMe(), slug);
  const name = project.data?.name ?? slug;
  const section = SETTINGS_SECTIONS.find((s) => s.id === tab)!;
  const crumbs = [
    { label: name, to: projectPath(slug) },
    // General is where "Settings" leads: no link to the page itself
    { label: "Settings", to: tab === "general" ? undefined : settingsPath(slug, "general") },
  ];
  useDocumentTitle(section.label, crumbs);
  // "Discard" puts the saved values back by mounting the section's form again
  const [version, setVersion] = useState(0);
  const discard = () => setVersion((v) => v + 1);
  return (
    <ShellFrame
      label="Project settings"
      // `/settings/general` and an unknown section open General, which stays marked in the nav
      sections={settingsSections(slug, { repos: project.data?.repos.length }, wanted && tab === "general" ? pathname : undefined)}
      head={
        <>
          <ProjectAvatar slug={slug} name={name} size="sm" />
          {/* the name on its own line (the nav is narrow), the caller's role under it (not on each section's title) */}
          <span className="shell-nav-names">
            <span className="shell-nav-name">{name}</span>
            {role ? <RoleBadge role={role} /> : null}
          </span>
        </>
      }
    >
      <Async state={project} rows={6}>
        {(p) => {
          const admin = hasRole(p.role, "admin");
          return (
            <>
              <PageHeader crumbs={[...crumbs, { label: section.label }]} title={section.label} />
              <div className="settings-body">
                {tab === "general" ? <GeneralTab key={`${p.slug}-${version}`} project={p} admin={admin} onSaved={project.reload} onDiscard={discard} /> : null}
                {tab === "repos" ? <ReposTab project={p} admin={admin} onChanged={project.reload} /> : null}
                {tab === "members" ? <MembersTab project={p} admin={admin} /> : null}
                {tab === "tags" ? <TagsTab key={version} project={p} editor={hasRole(p.role, "uploader")} onDiscard={discard} /> : null}
                {tab === "storage" ? <StorageTab project={p} onSaved={project.reload} /> : null}
                {tab === "health" ? <HealthRulesTab project={p} admin={admin} /> : null}
                {tab === "sharing" ? <SharingTab key={`${p.slug}-${version}`} project={p} admin={admin} onSaved={project.reload} onDiscard={discard} /> : null}
              </div>
            </>
          );
        }}
      </Async>
    </ShellFrame>
  );
}
