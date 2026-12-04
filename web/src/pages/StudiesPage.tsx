// The project's studies (`/p/:project/studies`, docs/specs/14 §2.9), newest first. No column shows an outcome:
// the list rows carry none, whether or not the viewer has seen a study.
import { Link, useParams } from "react-router-dom";
import { api, type StudySummary } from "../api";
import { PanelToggle } from "../components/SidePanel";
import { Badge, Button, Callout, EmptyState, PageHeader, Skeleton, useArrival, usePhone } from "../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { formatDate, plural } from "../lib/format";
import { GUIDE_PATH } from "../lib/guide";
import { endedCell, isNew, studyCardLine, studyCells } from "../lib/home";
import { projectName } from "../lib/projects";
import { usePanel } from "../lib/sidePanel";

/** The project's studies, newest first. */
async function loadStudies(project: string): Promise<{ items: StudySummary[] }> {
  const list = await api.studies(project);
  return { items: [...list.items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)) };
}

function StudyName({ study, since }: { study: StudySummary; since: string | null }) {
  return (
    <span className="studies-name">
      <Link to={`/studies/${encodeURIComponent(study.slug)}`} className="studies-name-link" title={study.name}>
        {study.name}
      </Link>
      {isNew(study.created_at, since) ? (
        <Badge variant="outline" size="sm" className="home-new">
          new
        </Badge>
      ) : null}
    </span>
  );
}

function Ended({ study }: { study: StudySummary }) {
  const ended = endedCell(study);
  return (
    <span className="studies-ended">
      <span data-tone={ended.tone} title={ended.at ? formatDate(ended.at) : undefined}>
        {ended.text}
      </span>
      <span className="row-marks" />
    </span>
  );
}

export function StudiesPage() {
  const { project = "" } = useParams();
  // keyed by project, so switching projects never shows the last one's studies while the next one's load
  return <StudiesOf key={project} project={project} />;
}

function StudiesOf({ project }: { project: string }) {
  const name = projectName(useMe(), project);
  useDocumentTitle("Studies", [name]);
  const phone = usePhone();
  const state = useAsync(() => loadStudies(project), [project]);
  // the start of "since you were here", for the "new" badge: read apart, so the list never waits on Home's
  // data, and no badge when Home cannot say
  const since = useAsync(() => api.home(project).then((h) => h.since, () => null), [project]).data ?? null;
  const data = state.data;
  const arrive = useArrival(data !== undefined, project);
  usePanel({ kind: "list", scope: { project }, context: { type: "project", id: project, url: `/p/${project}/studies`, label: "this project" } });

  let body;
  if (!data) {
    body =
      state.error && !state.loading ? (
        <Callout tone="danger" role="alert" title="Studies did not load." className="studies-error">
          <Button size="sm" onClick={state.reload}>
            Try again
          </Button>
        </Callout>
      ) : (
        <Skeleton variant="table" rows={5} label="Loading the studies" />
      );
  } else if (!data.items.length) {
    body = (
      <EmptyState
        drawing="first"
        title="No studies yet"
        variant="page"
        heading="h2"
        command={`cosmos upload <audit-folder> --project ${project}`}
        action={<Link to={GUIDE_PATH}>Getting started</Link>}
        className={arrive}
      >
        A study is an automated audit's question with the runs it launched to answer it, its claims and its write-up, each claim checked against the logs.
        Studies come from ma-auto-evals' L2 auditor; plain Inspect runs never make one, so this page stays empty for them.
      </EmptyState>
    );
  } else if (phone) {
    body = (
      <ul className={`studies-cards${arrive ? ` ${arrive}` : ""}`}>
        {data.items.map((study) => (
          <li key={study.slug} className="studies-card">
            <StudyName study={study} since={since} />
            <span className="small muted num">{studyCardLine(study)}</span>
            <span className="small">
              <Ended study={study} />
            </span>
          </li>
        ))}
      </ul>
    );
  } else {
    body = (
      <table className={`table studies-table${arrive ? ` ${arrive}` : ""}`}>
        <thead>
          <tr>
            <th scope="col">Study</th>
            <th scope="col" className="num">
              Experiments
            </th>
            <th scope="col" className="num">
              Claims
            </th>
            <th scope="col" className="num">
              Answered by you
            </th>
            <th scope="col" className="num">
              Spent
            </th>
            <th scope="col">Ended</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((study) => {
            const cells = studyCells(study);
            return (
              <tr key={study.slug}>
                <td>
                  <StudyName study={study} since={since} />
                </td>
                <td className="num">{study.experiment_count}</td>
                <td className="num">{cells.claims}</td>
                <td className="num">{cells.answered}</td>
                <td className="num">{cells.spent}</td>
                <td>
                  <Ended study={study} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  return (
    <div className="page studies-page">
      <PageHeader title="Studies" meta={data?.items.length ? [plural(data.items.length, "study", "studies")] : undefined} aside={<PanelToggle />} />
      {body}
    </div>
  );
}
