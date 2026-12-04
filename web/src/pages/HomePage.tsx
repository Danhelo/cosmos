// Home (`/p/:project`, docs/specs/14 §2.8): what is new since the viewer was last here, the project's newest
// study as a card and the five newest runs. Every word is a fixed label, a count or the auditor's own words.
import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type ProjectHome } from "../api";
import { FirstRun } from "../components/FirstRun";
import { AgentsBlock } from "../components/home/AgentsBlock";
import { RunRow } from "../components/home/RunRow";
import { StudyCard } from "../components/home/StudyCard";
import { Facts } from "../components/panel/Details";
import { PanelToggle } from "../components/SidePanel";
import { Button, Callout, PageHeader, Skeleton, useArrival } from "../components/ui";
import { WelcomeCallout } from "../components/WelcomeCallout";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, formatDate, timeAgo } from "../lib/format";
import { homeHeading } from "../lib/home";
import { listPollDelay } from "../lib/liveRun";
import { useLivePoll } from "../components/livePoll";
import { hasRole, projectName, roleIn, runsPath } from "../lib/projects";
import { usePanel, type DetailsSection } from "../lib/sidePanel";

/** The Details tab's "Project" section, from `/home`'s project block. */
function projectDetails(project: ProjectHome["project"]): DetailsSection[] {
  const created = new Date(project.created_at);
  return [
    {
      id: "home-project",
      title: "Project",
      body: (
        <Facts
          rows={[
            ["Repositories", <span className="num">{project.repos}</span>],
            ["Members", <span className="num">{project.members}</span>],
            ["Storage", <span className="num">{project.quota_bytes === null ? formatBytes(project.bytes) : `${formatBytes(project.bytes)} of ${formatBytes(project.quota_bytes)}`}</span>],
            ["Created", <span title={formatDate(project.created_at)}>{Number.isNaN(created.getTime()) ? "–" : created.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</span>],
          ]}
        />
      ),
    },
  ];
}

/** Still shapes of the header line, the card (three bars and a row of four) and five run rows. */
function HomeLoading() {
  return (
    <div className="home-loading">
      <Skeleton variant="text" rows={1} label="Loading Home" className="home-loading-head" />
      <div className="panel home-loading-card">
        <Skeleton variant="text" rows={3} label="Loading the study" />
        <Skeleton variant="card" rows={4} label="Loading the facts" className="home-loading-facts" />
      </div>
      <Skeleton variant="table" rows={5} label="Loading the runs" />
    </div>
  );
}

export function HomePage() {
  const { project = "" } = useParams();
  // keyed by project, so switching projects never shows the last one's Home while the next one's loads
  return <HomeOf key={project} project={project} />;
}

function HomeOf({ project }: { project: string }) {
  const me = useMe();
  const name = projectName(me, project);
  useDocumentTitle(name);
  const home = useAsync(() => api.home(project), [project]);
  const data = home.data;
  // live runs (spec 21) move on: Home asks again every minute while one is listed, never otherwise
  useLivePoll((hidden) => listPollDelay(data?.runs, hidden), home.reload);
  const arrive = useArrival(data !== undefined, project);
  const agents = useMemo(() => <AgentsBlock project={project} />, [project]);
  usePanel({
    kind: "home",
    scope: { project },
    context: { type: "project", id: project, url: `/p/${project}`, label: "this project" },
    threadsLead: agents,
    details: data ? projectDetails(data.project) : undefined,
  });

  if (!data) {
    if (home.error && !home.loading) {
      return (
        <div className="page page-reading home">
          <Callout tone="danger" role="alert" title="Home did not load." className="home-error">
            <Button size="sm" onClick={home.reload}>
              Try again
            </Button>
          </Callout>
        </div>
      );
    }
    return (
      <div className="page page-reading home">
        <HomeLoading />
      </div>
    );
  }

  const heading = homeHeading(data);
  const empty = !data.study && data.runs_total === 0;
  return (
    <div className={`page page-reading home${arrive ? ` ${arrive}` : ""}`}>
      <PageHeader
        title={heading.title}
        meta={
          heading.time && data.since
            ? [
                <span key="since" title={formatDate(data.since)}>
                  {timeAgo(data.since)}
                </span>,
              ]
            : undefined
        }
        aside={<PanelToggle />}
      />
      {empty ? (
        <FirstRun project={project} canUpload={hasRole(roleIn(me, project), "uploader")} />
      ) : (
        <>
          {data.study ? <StudyCard study={data.study} /> : null}
          {data.runs.length ? (
            <section className="home-runs" aria-labelledby="home-runs-title">
              <div className="home-runs-head">
                <h2 id="home-runs-title">Runs</h2>
                <Link to={runsPath(project)} className="home-runs-all small">
                  All {data.runs_total}
                </Link>
              </div>
              <ul className="home-run-list">
                {data.runs.map((run) => (
                  <RunRow key={run.slug} run={run} />
                ))}
              </ul>
            </section>
          ) : null}
          <WelcomeCallout />
        </>
      )}
    </div>
  );
}
