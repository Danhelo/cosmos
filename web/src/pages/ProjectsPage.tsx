import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { api, type ProjectRequest, type ProjectSummary } from "../api";
import { ProjectAvatar, RequestStatusBadge, RoleBadge } from "../components/Projects";
import { Async, Loading } from "../components/States";
import { Badge, ButtonLink, EmptyState, PageHeader } from "../components/ui";
import { WelcomeCallout } from "../components/WelcomeCallout";
import { useAsync, useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, formatDate, plural, timeAgo } from "../lib/format";
import { GUIDE_PATH } from "../lib/guide";
import { isSiteAdmin, loadSeenRequests, projectPath, recentRequests, runsPath, saveSeenRequests, unseenDecisions } from "../lib/projects";

function ProjectCard({ project, current }: { project: ProjectSummary; current: boolean }) {
  return (
    <li>
      <Link to={projectPath(project.slug)} className="project-card">
        <div className="project-card-head">
          <ProjectAvatar slug={project.slug} name={project.name} size="lg" />
          <div className="project-card-title">
            <strong>{project.name}</strong>
            <span className="small muted project-card-meta">
              <span className="mono">{project.slug}</span>
              {/* the project the switcher opens: said in words (a quiet badge that wraps as one piece), not with
                  an edge that reads as focus */}
              {current ? (
                <Badge variant="outline" size="sm">
                  last opened
                </Badge>
              ) : null}
            </span>
          </div>
          <RoleBadge role={project.role} />
        </div>
        {project.description ? <p className="project-card-desc">{project.description}</p> : <p className="project-card-desc muted">No description.</p>}
        <dl className="project-card-stats">
          <div>
            <dt>Runs</dt>
            <dd>{project.runs}</dd>
          </div>
          <div>
            <dt>Last upload</dt>
            <dd>{project.last_run_at ? timeAgo(project.last_run_at) : "never"}</dd>
          </div>
          <div>
            <dt>Stored</dt>
            <dd>{formatBytes(project.bytes)}</dd>
          </div>
        </dl>
      </Link>
    </li>
  );
}

/** The caller's waiting and recently decided project requests; `fresh` marks decisions not shown before. */
function RequestNews({ requests, fresh }: { requests: ProjectRequest[]; fresh: ReadonlySet<number> }) {
  if (!requests.length) return null;
  return (
    <section className="panel" aria-labelledby="my-requests-heading">
      <h2 id="my-requests-heading" className="panel-title">
        Your project requests
      </h2>
      <ul className="request-mini-list">
        {requests.slice(0, 5).map((r) => (
          <li key={r.id} className={fresh.has(r.id) ? "request-news" : undefined}>
            <ProjectAvatar slug={r.slug} name={r.name} size="sm" />
            <span className="request-mini-name">
              <strong>{r.name}</strong> <span className="mono small muted">{r.slug}</span>
            </span>
            <RequestStatusBadge status={r.status} />
            {fresh.has(r.id) ? <span className="badge badge-new">new</span> : null}
            <span className="small muted push" title={formatDate(r.decided_at ?? r.created_at)}>
              {r.decided_at ? `${r.status === "approved" ? "approved" : "declined"} ${timeAgo(r.decided_at)}` : `asked ${timeAgo(r.created_at)}`}
            </span>
            {r.note ? <q className="request-mini-note small">{r.note}</q> : null}
            {r.project ? (
              <ButtonLink to={projectPath(r.project)} size="sm">
                Open
              </ButtonLink>
            ) : null}
          </li>
        ))}
      </ul>
      <Link to="/projects/new" className="small">
        See all requests
      </Link>
    </section>
  );
}

function NoProjects({ requests, fresh }: { requests: ProjectRequest[]; fresh: ReadonlySet<number> }) {
  const me = useMe()!;
  const canAsk = me.project_creation !== "admin" || isSiteAdmin(me);
  return (
    <div className="page page-form-wide">
      <div className="hero">
        <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true" className="hero-mark">
          <circle className="brand-ring" cx="24" cy="24" r="17" fill="none" strokeWidth="2.5" />
          <circle className="brand-dot" cx="24" cy="24" r="5" />
          <circle className="hero-satellite" cx="38" cy="10" r="3" />
        </svg>
        <h1>Welcome to cosmos, {me.name ?? me.login}</h1>
        <p className="muted">
          You are not in any project yet. A project holds one team's eval runs, comments and settings, and only its
          members can see them.
        </p>
        <p className="small">
          New here? <Link to={GUIDE_PATH}>Getting started</Link> shows how cosmos works, from an upload to an agent answering in a thread.
        </p>
        <div className="hero-ways">
          <div className="hero-way">
            <strong>Join a team's project</strong>
            <p className="small muted">
              Ask one of its admins to invite your GitHub login <code>{me.login}</code>, or get read access to a GitHub
              repository linked to it. It shows up here on your next visit.
            </p>
          </div>
          <div className="hero-way">
            <strong>Start your own</strong>
            {canAsk ? (
              <>
                <p className="small muted">
                  {me.project_creation === "open" ? "Create a project for your team; it is ready at once." : "Ask for a project for your team; a site admin approves it."}
                </p>
                <ButtonLink to="/projects/new" variant="primary" size="sm">
                  {me.project_creation === "open" ? "Create a project" : "Request a project"}
                </ButtonLink>
              </>
            ) : (
              <p className="small muted">On this server only site admins create projects. Ask one to set it up.</p>
            )}
          </div>
        </div>
      </div>
      <RequestNews requests={requests} fresh={fresh} />
    </div>
  );
}

/** `/`: the projects the caller can open, their project requests and the welcome note; straight into the only
 * project when there is one. */
export function ProjectsPage() {
  const me = useMe();
  useDocumentTitle("Projects");
  const { slug } = useCurrentProject();
  const [params] = useSearchParams();
  const projects = useAsync(() => api.projects(), []);
  const requests = useAsync(() => api.projectRequests(undefined, 50), []);
  const [seen] = useState(loadSeenRequests); // as it was when the page opened
  const mine = me ? recentRequests(requests.data?.items ?? [], me.login) : [];
  const fresh = new Set(unseenDecisions(mine, seen).map((r) => r.id));
  const freshKey = [...fresh].join(",");
  useEffect(() => {
    if (freshKey) saveSeenRequests([...seen, ...freshKey.split(",").map(Number)]);
  }, [freshKey, seen]);
  if (!me) return <div className="page"><Loading rows={6} /></div>;
  // Links from before projects (`/?pr=22&sha=…`) open the current project's runs (the mock's own knobs,
  // `?mock_slow=1` and the like, are not such a link).
  if (slug && [...params.keys()].some((key) => !key.startsWith("mock_"))) return <Navigate to={runsPath(slug, params)} replace />;
  if (!me.projects.length) return <NoProjects requests={mine} fresh={fresh} />;
  if (me.projects.length === 1) {
    // Straight into the only project, unless a site admin has decided one of the caller's requests since
    // they last looked: the decision shows here once.
    if (requests.loading && !requests.data) return <div className="page"><Loading rows={6} /></div>;
    if (!fresh.size) return <Navigate to={projectPath(me.projects[0]!.slug)} replace />;
  }
  return (
    <div className="page">
      <PageHeader
        compact
        title="Projects"
        meta={[`${plural(me.projects.length, "project")} you can open`]}
        actions={
          me.project_creation !== "admin" || isSiteAdmin(me) ? (
            <ButtonLink to="/projects/new" variant="primary" size="sm" icon="plus">
              New project…
            </ButtonLink>
          ) : null
        }
      />
      <WelcomeCallout />
      <RequestNews requests={mine} fresh={fresh} />
      <Async state={projects} rows={4}>
        {({ items }) =>
          items.length ? (
            <ul className="project-grid">
              {items.map((p) => (
                <ProjectCard key={p.slug} project={p} current={p.slug === slug} />
              ))}
            </ul>
          ) : (
            <EmptyState drawing="first" title="No projects yet" />
          )
        }
      </Async>
    </div>
  );
}
