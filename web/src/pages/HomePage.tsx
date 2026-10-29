import { Link, Navigate, useSearchParams } from "react-router-dom";
import { api, type ProjectSummary } from "../api";
import { ProjectAvatar, RequestStatusBadge, RoleBadge } from "../components/Projects";
import { Async, Empty, Loading } from "../components/States";
import { useAsync, useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, plural, timeAgo } from "../lib/format";
import { isSiteAdmin, projectPath } from "../lib/projects";

function ProjectCard({ project, current }: { project: ProjectSummary; current: boolean }) {
  return (
    <li>
      <Link to={projectPath(project.slug)} className={`project-card${current ? " project-card-current" : ""}`}>
        <div className="project-card-head">
          <ProjectAvatar slug={project.slug} name={project.name} size="lg" />
          <div className="project-card-title">
            <strong>{project.name}</strong>
            <span className="mono small muted">{project.slug}</span>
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

function MyRequests() {
  const requests = useAsync(() => api.projectRequests(), []);
  const items = requests.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="panel" aria-labelledby="my-requests-heading">
      <h2 id="my-requests-heading" className="panel-title">
        Your project requests
      </h2>
      <ul className="request-mini-list">
        {items.slice(0, 5).map((r) => (
          <li key={r.id}>
            <span>
              <strong>{r.name}</strong> <span className="mono small muted">{r.slug}</span>
            </span>
            <RequestStatusBadge status={r.status} />
            {r.project ? (
              <Link to={projectPath(r.project)} className="small">
                Open
              </Link>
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

function NoProjects() {
  const me = useMe()!;
  const canAsk = me.project_creation !== "admin" || isSiteAdmin(me);
  return (
    <div className="page page-narrow">
      <div className="hero">
        <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true" className="hero-mark">
          <circle cx="24" cy="24" r="17" fill="none" stroke="currentColor" strokeWidth="2.5" />
          <circle cx="24" cy="24" r="5" fill="currentColor" />
          <circle cx="38" cy="10" r="3" fill="currentColor" opacity="0.5" />
        </svg>
        <h1>Welcome to cosmos, {me.name ?? me.login}</h1>
        <p className="muted">
          You are not in any project yet. A project holds one team's eval runs, comments and settings, and only its
          members can see them.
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
                <Link to="/projects/new" className="btn btn-primary btn-small">
                  {me.project_creation === "open" ? "Create a project" : "Request a project"}
                </Link>
              </>
            ) : (
              <p className="small muted">On this server only site admins create projects. Ask one to set it up.</p>
            )}
          </div>
        </div>
      </div>
      <MyRequests />
    </div>
  );
}

export function HomePage() {
  useDocumentTitle("Projects");
  const me = useMe();
  const { slug } = useCurrentProject();
  const [params] = useSearchParams();
  const projects = useAsync(() => api.projects(), []);
  if (!me) return <div className="page"><Loading rows={6} /></div>;
  // Links from before projects (`/?pr=22&sha=…`) open in the current project.
  if (slug && [...params.keys()].length) return <Navigate to={projectPath(slug, `?${params.toString()}`)} replace />;
  if (!me.projects.length) return <NoProjects />;
  if (me.projects.length === 1) return <Navigate to={projectPath(me.projects[0]!.slug)} replace />;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="muted small">{plural(me.projects.length, "project")} you can open</p>
        </div>
        <div className="head-actions">
          {isSiteAdmin(me) ? (
            <Link to="/admin/projects" className="btn btn-small">
              Manage projects
            </Link>
          ) : null}
          {me.project_creation !== "admin" || isSiteAdmin(me) ? (
            <Link to="/projects/new" className="btn btn-small btn-primary">
              {isSiteAdmin(me) ? "New project" : "Request a project"}
            </Link>
          ) : null}
        </div>
      </div>
      <Async state={projects} rows={4}>
        {({ items }) =>
          items.length ? (
            <ul className="project-grid">
              {items.map((p) => (
                <ProjectCard key={p.slug} project={p} current={p.slug === slug} />
              ))}
            </ul>
          ) : (
            <Empty title="No projects." />
          )
        }
      </Async>
    </div>
  );
}
