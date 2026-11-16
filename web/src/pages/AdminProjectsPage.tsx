import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type ProjectRequest, type ProjectUsage } from "../api";
import { Feedback, useAction } from "../components/Forms";
import { ProjectAvatar, RequestStatusBadge, UsageBar } from "../components/Projects";
import { CountBadge } from "../components/Badges";
import { Async } from "../components/States";
import { Avatar, Badge, Button, ButtonLink, DisclosureIcon, EmptyState, PageHeader, Skeleton, useToast } from "../components/ui";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { gbToBytes, isSiteAdmin, projectPath, slugProblem } from "../lib/projects";
import { ADMIN_CRUMB, adminAttention } from "../lib/shell";

const NEVER = () => new Promise<never>(() => undefined);

function Requester({ request }: { request: ProjectRequest }) {
  const who = request.requested_by;
  return (
    <span className="person">
      <Avatar kind="user" login={who.login} src={who.avatar_url} />
      <span>
        <strong>{who.login}</strong>
        {who.name ? <span className="muted small"> · {who.name}</span> : null}
      </span>
    </span>
  );
}

function PendingRequest({ request, onDecided }: { request: ProjectRequest; onDecided: () => void }) {
  const [mode, setMode] = useState<"idle" | "approve" | "decline">("idle");
  const [slug, setSlug] = useState(request.slug);
  const [name, setName] = useState(request.name);
  const [quota, setQuota] = useState("");
  const [note, setNote] = useState("");
  const action = useAction();
  const toast = useToast();
  const problem = slugProblem(slug.trim());
  const quotaBytes = gbToBytes(quota);
  // The buttons and the forms replace each other: focus goes to the form's first field, and back to the
  // button that opened it on Cancel.
  const nameRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  const declineRef = useRef<HTMLButtonElement>(null);
  const last = useRef(mode);
  useEffect(() => {
    const from = last.current;
    if (from === mode) return;
    last.current = mode;
    if (mode === "approve") nameRef.current?.focus();
    else if (mode === "decline") noteRef.current?.focus();
    else (from === "decline" ? declineRef : approveRef).current?.focus();
  }, [mode]);

  const approve = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || quotaBytes === undefined || !name.trim()) return;
    const body: { slug?: string; name?: string; quota_bytes?: number | null } = {};
    if (slug.trim() !== request.slug) body.slug = slug.trim();
    if (name.trim() !== request.name) body.name = name.trim();
    if (quotaBytes !== null) body.quota_bytes = quotaBytes;
    if (await action.run(() => api.approveRequest(request.id, body))) {
      toast(`Created ${name.trim()}`);
      onDecided();
    }
  };
  const decline = async (event: FormEvent) => {
    event.preventDefault();
    if (await action.run(() => api.declineRequest(request.id, note.trim() || undefined))) {
      toast(`Declined the request for ${request.name}`);
      onDecided();
    }
  };

  return (
    <li className="request-card">
      <div className="request-card-head">
        <ProjectAvatar slug={request.slug} name={request.name} size="md" />
        <div className="request-card-title">
          <strong>{request.name}</strong>
          <span className="mono small muted">/p/{request.slug}</span>
        </div>
        <span className="request-card-when push">
          <Badge tone="notice" glyph="clock" size="sm">
            pending
          </Badge>
          <span className="small muted" title={formatDate(request.created_at)}>
            {timeAgo(request.created_at)}
          </span>
        </span>
      </div>
      <dl className="request-facts">
        <div>
          <dt>Asked by</dt>
          <dd>
            <Requester request={request} />
          </dd>
        </div>
        {request.description ? (
          <div>
            <dt>Description</dt>
            <dd>{request.description}</dd>
          </div>
        ) : null}
        <div>
          <dt>Repositories</dt>
          <dd>
            {request.repos.length ? (
              <ul className="chip-list">
                {request.repos.map((r) => (
                  <li key={r}>
                    <a href={`https://github.com/${r}`} target="_blank" rel="noopener noreferrer" className="chip mono">
                      {r}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="muted">none (invite-only)</span>
            )}
          </dd>
        </div>
        {request.reason ? (
          <div>
            <dt>Why</dt>
            <dd className="request-reason">{request.reason}</dd>
          </div>
        ) : null}
      </dl>

      {mode === "idle" ? (
        <div className="form-actions">
          <Button variant="primary" size="sm" ref={approveRef} onClick={() => setMode("approve")}>
            Approve…
          </Button>
          <Button size="sm" ref={declineRef} onClick={() => setMode("decline")}>
            Decline…
          </Button>
        </div>
      ) : null}

      {mode === "approve" ? (
        <form className="request-decision" onSubmit={approve}>
          <fieldset className="form-grid" disabled={action.busy}>
            <label className="form-row">
              <span className="form-label">Name</span>
              <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
            </label>
            <label className="form-row">
              <span className="form-label">Slug</span>
              <input className="mono" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} maxLength={39} aria-invalid={problem ? true : undefined} />
              {problem ? <span className="field-error">{problem}</span> : null}
            </label>
            <label className="form-row">
              <span className="form-label">Quota (GB)</span>
              <input value={quota} onChange={(e) => setQuota(e.target.value)} inputMode="decimal" placeholder="server default" aria-invalid={quotaBytes === undefined ? true : undefined} />
              <span className={quotaBytes === undefined ? "field-error" : "field-help"}>{quotaBytes === undefined ? "Enter a number of GB." : "Empty: the server default. 0: unlimited."}</span>
            </label>
          </fieldset>
          <p className="small muted">{request.requested_by.login} becomes the project's admin.</p>
          <div className="form-actions">
            <Button type="submit" variant="primary" size="sm" loading={action.busy} disabled={!!problem || quotaBytes === undefined || !name.trim()}>
              {action.busy ? "Creating…" : "Create the project"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("idle")} disabled={action.busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      {mode === "decline" ? (
        <form className="request-decision" onSubmit={decline}>
          <label className="form-row form-row-wide">
            <span className="form-label">Note for {request.requested_by.login} (optional)</span>
            <textarea ref={noteRef} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} placeholder="Why, or what to do instead" />
          </label>
          <div className="form-actions">
            <Button type="submit" variant="danger" size="sm" loading={action.busy}>
              {action.busy ? "Declining…" : "Decline request"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("idle")} disabled={action.busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      <Feedback error={action.error} />
    </li>
  );
}

/** Still shapes of the waiting requests (`/api/me` counts them) and the decided line, while the requests load. */
function RequestsLoading({ waiting }: { waiting: number }) {
  return (
    <div className="request-skeleton">
      <Skeleton variant="card" rows={Math.min(waiting, 3)} label="Loading the requests" className="request-skeleton-cards" />
      <Skeleton variant="text" rows={1} label="Loading the requests" className="request-skeleton-decided" />
    </div>
  );
}

function DecidedList({ items }: { items: ProjectRequest[] }) {
  if (!items.length) return null;
  return (
    <details className="decided">
      <summary>
        <DisclosureIcon />
        Decided requests <span className="muted small">{items.length}</span>
      </summary>
      <ul className="request-list">
        {items.slice(0, 30).map((r) => (
          <li key={r.id} className="request-item">
            <div className="request-item-head">
              <strong>{r.name}</strong>
              <span className="mono small muted">{r.slug}</span>
              <RequestStatusBadge status={r.status} />
              <span className="small muted push">
                {r.requested_by.login}
                {r.decided_by ? ` · ${r.status} by ${r.decided_by.login}` : ""}
                {r.decided_at ? ` ${timeAgo(r.decided_at)}` : ""}
              </span>
            </div>
            {r.note ? <p className="small muted request-note">{r.note}</p> : null}
            {r.project ? (
              <Link to={projectPath(r.project)} className="small">
                Open project
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function ProjectRow({ project }: { project: ProjectUsage }) {
  return (
    <tr>
      <td>
        <Link to={projectPath(project.slug)} className="project-cell">
          <ProjectAvatar slug={project.slug} name={project.name} size="sm" />
          <span>
            <strong>{project.name}</strong>
            <span className="mono small muted block">{project.slug}</span>
          </span>
        </Link>
      </td>
      <td className="num">{project.runs}</td>
      <td className="num hide-sm">{project.members ?? "–"}</td>
      <td className="usage-cell">
        <UsageBar bytes={project.bytes} quota={project.quota_bytes} compact />
      </td>
      <td className="small hide-sm">{project.last_run_at ? timeAgo(project.last_run_at) : <span className="muted">never</span>}</td>
      <td className="num">
        <ButtonLink to={projectPath(project.slug, "/settings")} variant="ghost" size="sm" icon="gear">
          Settings<span className="sr-only"> of {project.name}</span>
        </ButtonLink>
      </td>
    </tr>
  );
}

export function AdminProjectsPage() {
  useDocumentTitle("Projects & requests", [ADMIN_CRUMB]);
  const me = useMe();
  const reloadMe = useReloadMe();
  const admin = isSiteAdmin(me);
  // Nothing is fetched until we know the viewer is a site admin (others would only collect 403s).
  const requests = useAsync(
    () =>
      admin
        ? Promise.all([api.projectRequests("pending", 500), api.projectRequests(undefined, 50)]).then(([waiting, recent]) => ({
            pending: waiting.items,
            decided: recent.items.filter((r) => r.status !== "pending"),
          }))
        : NEVER(),
    [admin],
  );
  const stats = useAsync(() => (admin ? api.adminStats() : NEVER()), [admin]);
  const decided = () => {
    requests.reload();
    stats.reload();
    reloadMe();
  };
  const pending = requests.data?.pending ?? [];
  return (
    <>
      <PageHeader
        crumbs={[ADMIN_CRUMB, { label: "Projects & requests" }]}
        title="Projects & requests"
        actions={
          <ButtonLink to="/projects/new" variant="primary" size="sm" icon="plus">
            New project
          </ButtonLink>
        }
      />
      <section className="panel" aria-labelledby="requests-heading">
        <h2 id="requests-heading" className="form-section-title">
          Project requests {pending.length ? <CountBadge count={pending.length} needsAction /> : null}
        </h2>
        {requests.data === undefined && !requests.error && adminAttention(me).requests ? (
          <RequestsLoading waiting={adminAttention(me).requests} />
        ) : (
          <Async state={requests} rows={3}>
            {({ decided: recent }) => (
              <>
                {pending.length ? (
                  <ul className="request-cards">
                    {pending.map((r) => (
                      <PendingRequest key={r.id} request={r} onDecided={decided} />
                    ))}
                  </ul>
                ) : (
                  <EmptyState drawing="clear" title="No requests waiting">
                    {me?.project_creation === "open"
                      ? "Projects are created without review on this server (COSMOS_PROJECT_CREATION=open)."
                      : me?.project_creation === "admin"
                        ? "Only site admins create projects on this server (COSMOS_PROJECT_CREATION=admin)."
                        : "New requests appear here."}
                  </EmptyState>
                )}
                <DecidedList items={recent} />
              </>
            )}
          </Async>
        )}
      </section>
      <section className="panel" aria-labelledby="projects-heading">
        <h2 id="projects-heading" className="form-section-title">
          Projects
        </h2>
        <Async state={stats} rows={4}>
          {(s) => {
            const projects = s.per_project ?? [];
            return projects.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Project</th>
                      <th scope="col" className="num">
                        Runs
                      </th>
                      <th scope="col" className="num hide-sm">
                        Members
                      </th>
                      <th scope="col">Storage</th>
                      <th scope="col" className="hide-sm">
                        Last upload
                      </th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => (
                      <ProjectRow key={p.slug} project={p} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState drawing="first" title="No projects yet" />
            );
          }}
        </Async>
      </section>
    </>
  );
}
