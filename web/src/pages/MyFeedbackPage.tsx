import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, type FeedbackReport } from "../api";
import { FEEDBACK_SENT, KindIcon, useOpenFeedback } from "../components/Feedback";
import { Async } from "../components/States";
import { Button, EmptyState, PageHeader } from "../components/ui";
import { useAsync, useDocumentTitle, useReloadMe } from "../hooks";
import { KINDS, STATUS_HINT, STATUS_LABEL, STATUS_TONE, pageLink, splitHeadline } from "../lib/feedback";
import { formatDate, timeAgo } from "../lib/format";
import { ACCOUNT_CRUMB } from "../lib/shell";

export function FeedbackStatus({ status }: { status: FeedbackReport["status"] }) {
  return (
    <span className={`badge fb-status ${STATUS_TONE[status]}`} title={STATUS_HINT[status]}>
      {STATUS_LABEL[status]}
    </span>
  );
}

export function KindBadge({ kind }: { kind: FeedbackReport["kind"] }) {
  return (
    <span className={`fb-kind-badge fb-kind-${kind}`}>
      <KindIcon kind={kind} />
      {KINDS.find((k) => k.kind === kind)?.label ?? kind}
    </span>
  );
}

/** A report's text: the first lines, all of it on request. */
function ReportText({ body }: { body: string }) {
  const long = body.length > 360 || body.split("\n").length > 5;
  const [all, setAll] = useState(false);
  return (
    <>
      <p className={`fb-report-text${long && !all ? " fb-clamp" : ""}`}>{body}</p>
      {long ? (
        <Button variant="ghost" size="sm" className="fb-more" onClick={() => setAll((v) => !v)} aria-expanded={all}>
          {all ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </>
  );
}

function MyReport({ report, updated }: { report: FeedbackReport; updated: boolean }) {
  const link = pageLink(report.context);
  const { title, rest } = splitHeadline(report.body);
  return (
    <li className={`panel fb-report${updated ? " fb-report-updated" : ""}`}>
      <div className="fb-report-head">
        <KindBadge kind={report.kind} />
        <strong className="fb-report-title">{title}</strong>
        {updated ? <span className="badge badge-new">updated</span> : null}
        <FeedbackStatus status={report.status} />
      </div>
      {rest ? <ReportText body={rest} /> : null}
      <p className="small muted fb-report-meta">
        <span title={formatDate(report.created_at)}>#{report.id} · sent {timeAgo(report.created_at)}</span>
        {link ? (
          <>
            {" · from "}
            <Link to={link} className="mono">
              {report.context.path}
            </Link>
          </>
        ) : null}
        {report.screenshot_url ? (
          <>
            {" · "}
            <a href={report.screenshot_url} target="_blank" rel="noreferrer">
              screenshot
            </a>
          </>
        ) : null}
        {report.github_issue_url ? (
          <>
            {" · "}
            <a href={report.github_issue_url} target="_blank" rel="noreferrer">
              GitHub issue
            </a>
          </>
        ) : null}
      </p>
      <p className="small fb-report-state">
        <span className="muted">{STATUS_HINT[report.status]}</span>
        {report.updated_at !== report.created_at ? <span className="muted"> · updated {timeAgo(report.updated_at)}</span> : null}
      </p>
    </li>
  );
}

export function MyFeedbackPage() {
  useDocumentTitle("My feedback", [ACCOUNT_CRUMB]);
  const openFeedback = useOpenFeedback();
  const reloadMe = useReloadMe();
  const reports = useAsync(() => api.myFeedback({ limit: 100 }), []);
  // Reports whose status changed since the last visit stay marked for this visit; the server forgets them.
  const [updated, setUpdated] = useState<ReadonlySet<number>>(() => new Set());
  const marked = useRef(false);
  useEffect(() => {
    const data = reports.data;
    if (!data || marked.current) return;
    marked.current = true;
    const ids = data.items.filter((r) => r.unread).map((r) => r.id);
    if (!ids.length) return;
    setUpdated(new Set(ids));
    api.markFeedbackRead().then(reloadMe, () => undefined);
  }, [reports.data, reloadMe]);
  const { reload } = reports;
  useEffect(() => {
    window.addEventListener(FEEDBACK_SENT, reload);
    return () => window.removeEventListener(FEEDBACK_SENT, reload);
  }, [reload]);

  return (
    <>
      <PageHeader
        crumbs={[ACCOUNT_CRUMB, { label: "My feedback" }]}
        title="My feedback"
        actions={
          <Button variant="primary" size="sm" icon="comment" onClick={openFeedback}>
            Send feedback
          </Button>
        }
      />
      <p className="muted">What you sent and where it stands. The cosmos admins read every report and move it from New to Triaged, Planned and Done.</p>
      <Async state={reports} rows={4}>
        {(data) =>
          data.items.length ? (
            <ul className="fb-reports">
              {data.items.map((report) => (
                <MyReport key={report.id} report={report} updated={updated.has(report.id)} />
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="comment"
              title="No feedback yet."
              action={
                <Button size="sm" onClick={openFeedback}>
                  Send feedback
                </Button>
              }
            >
              Found a bug, have an idea or a question? Send feedback, in the Help menu at the top of every page, sends it with the page you are on.
            </EmptyState>
          )
        }
      </Async>
    </>
  );
}
