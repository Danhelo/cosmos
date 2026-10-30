import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { api, type AdminFeedbackReport, type FeedbackInbox, type FeedbackStatus } from "../api";
import { FEEDBACK_SENT, KindIcon } from "../components/Feedback";
import { Pager } from "../components/Pager";
import { Async, Empty, ErrorBox, Loading } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { KINDS, STATUS_HINT, STATUS_LABEL, contextParts, headline, pageLink, splitHeadline } from "../lib/feedback";
import { formatDate, timeAgo } from "../lib/format";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { AdminNav } from "./AdminPage";
import { FeedbackStatus as StatusBadge, KindBadge } from "./MyFeedbackPage";

const KEYS = ["status", "kind", "project", "offset"] as const;
const LIMIT = 50;
const STATUSES = Object.keys(STATUS_LABEL) as FeedbackStatus[];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The reporter as a small avatar and their login. */
function Reporter({ report }: { report: AdminFeedbackReport }) {
  const { user } = report;
  return (
    <span className="fb-reporter">
      {user.avatar_url ? <img src={user.avatar_url} alt="" width={18} height={18} /> : <span className="avatar-fallback" aria-hidden="true">{user.login.slice(0, 1).toUpperCase()}</span>}
      <span>{user.login}</span>
    </span>
  );
}

/** The page details of a report, one row each, as the reporter saw them before sending. */
function ContextTable({ report }: { report: AdminFeedbackReport }) {
  const parts = contextParts(report.context);
  const link = pageLink(report.context);
  if (!parts.length) return <p className="muted small">The reporter sent no page details.</p>;
  return (
    <div className="panel-table-wrap">
      <table className="panel-table fb-context">
        <caption className="sr-only">Page details</caption>
        <tbody>
          {parts.map((part) => (
            <tr key={part.key} className={part.key.startsWith("error:") ? "fb-context-error" : undefined}>
              <th scope="row">{part.label}</th>
              <td className="mono">
                {part.key === "page" && link ? <Link to={link}>{part.value}</Link> : part.value}
                {part.title && part.title !== part.value ? <div className="muted fb-frame">{part.title.slice(part.value.length).trim()}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Triage({ report, forwarding, onSaved }: { report: AdminFeedbackReport; forwarding: FeedbackInbox["forwarding"] | undefined; onSaved: (report: AdminFeedbackReport) => void }) {
  const [note, setNote] = useState(report.admin_note ?? "");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setNote(report.admin_note ?? "");
    setError(undefined);
    setSaved(false);
  }, [report.id, report.admin_note]);

  const patch = async (body: { status?: FeedbackStatus; admin_note?: string | null }, what: string) => {
    setBusy(what);
    setError(undefined);
    setSaved(false);
    try {
      onSaved(await api.triageFeedback(report.id, body));
      if (what === "note") setSaved(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const saveNote = (event: FormEvent) => {
    event.preventDefault();
    void patch({ admin_note: note.trim() || null }, "note");
  };
  const createIssue = async () => {
    setBusy("issue");
    setError(undefined);
    try {
      const { url } = await api.feedbackIssue(report.id);
      onSaved({ ...report, github_issue_url: url });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const noteChanged = note.trim() !== (report.admin_note ?? "");

  return (
    <div className="fb-triage">
      <div className="fb-triage-row">
        <span className="field-label" id={`fb-status-${report.id}`}>
          Status
        </span>
        <div className="fb-statuses" role="radiogroup" aria-labelledby={`fb-status-${report.id}`}>
          {STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              role="radio"
              aria-checked={report.status === status}
              className={`fb-status-pick fb-status-${status}${report.status === status ? " active" : ""}`}
              disabled={busy !== undefined}
              title={STATUS_HINT[status]}
              onClick={() => report.status !== status && void patch({ status }, "status")}
            >
              {STATUS_LABEL[status]}
            </button>
          ))}
        </div>
      </div>
      <p className="small muted fb-triage-hint">The reporter sees the status (and is told when it changes), not the note.</p>
      <form className="fb-note-form" onSubmit={saveNote}>
        <label className="field-label" htmlFor={`fb-note-${report.id}`}>
          Admin note
        </label>
        <textarea id={`fb-note-${report.id}`} rows={3} maxLength={5000} value={note} placeholder="For the site admins only: what was done, where it is tracked…" onChange={(e) => setNote(e.target.value)} />
        <div className="form-actions">
          <button type="submit" className="btn btn-small" disabled={!noteChanged || busy !== undefined}>
            {busy === "note" ? "Saving…" : "Save note"}
          </button>
          {saved && !noteChanged ? <span className="ok-text small">Saved</span> : null}
        </div>
      </form>
      <div className="fb-issue">
        {report.github_issue_url ? (
          <a className="btn btn-small" href={report.github_issue_url} target="_blank" rel="noreferrer">
            Open the GitHub issue
          </a>
        ) : forwarding?.available ? (
          <>
            <button type="button" className="btn btn-small" disabled={busy !== undefined} onClick={() => void createIssue()}>
              {busy === "issue" ? "Creating…" : "Create GitHub issue"}
            </button>
            <span className="small muted">
              On <span className="mono">{forwarding.repo}</span>: the text and page details, never the screenshot{report.project ? " or run names" : ""}.
            </span>
          </>
        ) : (
          <span className="small muted">GitHub issues are off: they need COSMOS_FEEDBACK_REPO and the GitHub App on that repository.</span>
        )}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FeedbackDetail({ id, forwarding, back, onChanged }: { id: number; forwarding: FeedbackInbox["forwarding"] | undefined; back: string; onChanged: () => void }) {
  const item = useAsync(() => api.feedbackItem(id), [id]);
  const [fresh, setFresh] = useState<AdminFeedbackReport>();
  useEffect(() => setFresh(undefined), [id]);
  const report = fresh?.id === id ? fresh : item.data;
  if (item.error) return <ErrorBox error={item.error} onRetry={item.reload} />;
  if (!report) return <Loading rows={6} />;
  const { title, rest } = splitHeadline(report.body);
  const saved = (next: AdminFeedbackReport) => {
    setFresh(next);
    onChanged();
  };
  return (
    <article className="panel fb-detail" aria-labelledby="fb-detail-title">
      <Link to={back} className="fb-back small">
        ← All feedback
      </Link>
      <header className="fb-detail-head">
        <div className="fb-detail-tags">
          <KindBadge kind={report.kind} />
          <StatusBadge status={report.status} />
          <span className="muted small mono">#{report.id}</span>
        </div>
        <h2 id="fb-detail-title">{title}</h2>
        <p className="small muted fb-detail-meta">
          <Reporter report={report} />
          {report.user.name ? <span> ({report.user.name})</span> : null}
          <span title={formatDate(report.created_at)}> · {timeAgo(report.created_at)}</span>
          {report.project ? (
            <>
              {" · "}
              <Link to={projectPath(report.project)} className="mono">
                {report.project}
              </Link>
            </>
          ) : null}
        </p>
      </header>
      {rest ? <p className="fb-report-text fb-detail-body">{rest}</p> : null}
      <h3 className="sub-heading">Page details</h3>
      <ContextTable report={report} />
      {report.screenshot_url ? (
        <>
          <h3 className="sub-heading">Screenshot</h3>
          <a href={report.screenshot_url} target="_blank" rel="noreferrer" className="fb-screenshot-link" title="Open the screenshot full size">
            <img className="fb-screenshot" src={report.screenshot_url} alt={`Screenshot attached to report ${report.id}`} loading="lazy" />
          </a>
        </>
      ) : null}
      <h3 className="sub-heading">Triage</h3>
      <Triage report={report} forwarding={forwarding} onSaved={saved} />
    </article>
  );
}

function FacetChips({ label, values, current, all, onPick, render }: { label: string; values: Record<string, number>; current: string | undefined; all: number; onPick: (value: string | undefined) => void; render: (value: string) => string }) {
  return (
    <div className="fb-chips" role="group" aria-label={label}>
      <button type="button" className={`fb-chip${current ? "" : " active"}`} aria-pressed={!current} onClick={() => onPick(undefined)}>
        All <span className="fb-chip-count">{all}</span>
      </button>
      {Object.entries(values).map(([value, count]) => (
        <button key={value} type="button" className={`fb-chip${current === value ? " active" : ""}`} aria-pressed={current === value} onClick={() => onPick(current === value ? undefined : value)}>
          {render(value)} <span className="fb-chip-count">{count}</span>
        </button>
      ))}
    </div>
  );
}

function InboxList({ inbox, selected, search, filters, set }: { inbox: FeedbackInbox; selected: number | undefined; search: string; filters: Partial<Record<(typeof KEYS)[number], string>>; set: (patch: Partial<Record<(typeof KEYS)[number], string | undefined>>) => void }) {
  const { facets } = inbox;
  const statusAll = Object.values(facets.status).reduce((a, b) => a + b, 0);
  const kindAll = Object.values(facets.kind).reduce((a, b) => a + b, 0);
  const projects = Object.keys(facets.project).sort();
  const filtered = Boolean(filters.status || filters.kind || filters.project);
  return (
    <>
      <div className="fb-filters">
        <FacetChips label="Status" values={facets.status} current={filters.status} all={statusAll} onPick={(status) => set({ status })} render={(s) => STATUS_LABEL[s as FeedbackStatus] ?? s} />
        <div className="fb-filter-row">
          <FacetChips label="Kind" values={facets.kind} current={filters.kind} all={kindAll} onPick={(kind) => set({ kind })} render={(k) => KINDS.find((x) => x.kind === k)?.label ?? k} />
          {projects.length ? (
            <label className="field">
              <span className="field-label">Project</span>
              <select value={filters.project ?? ""} onChange={(e) => set({ project: e.target.value || undefined })}>
                <option value="">all</option>
                {projects.map((slug) => (
                  <option key={slug} value={slug}>
                    {slug} ({facets.project[slug]})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>
      {inbox.items.length ? (
        <ul className="fb-list" aria-label="Feedback reports">
          {inbox.items.map((report) => (
            <li key={report.id}>
              <Link to={`/admin/feedback/${report.id}${search}`} className={`fb-row${report.id === selected ? " active" : ""}`} aria-current={report.id === selected ? "page" : undefined}>
                <span className={`fb-row-kind fb-kind-${report.kind}`} title={KINDS.find((k) => k.kind === report.kind)?.label}>
                  <KindIcon kind={report.kind} size={15} />
                </span>
                <span className="fb-row-main">
                  <span className="fb-row-title">{headline(report.body)}</span>
                  <span className="fb-row-meta small muted">
                    {report.user.login}
                    {report.project ? ` · ${report.project}` : ""} · {timeAgo(report.created_at)}
                    {report.screenshot_url ? " · screenshot" : ""}
                    {report.context.errors?.length ? ` · ${report.context.errors.length} error${report.context.errors.length === 1 ? "" : "s"}` : ""}
                  </span>
                </span>
                <StatusBadge status={report.status} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title={filtered ? "No report matches these filters." : "No feedback yet."}>{filtered ? null : <p>Reports sent with the Feedback button land here.</p>}</Empty>
      )}
      <Pager offset={Number(filters.offset ?? 0)} limit={LIMIT} total={inbox.total} onChange={(offset) => set({ offset: offset ? String(offset) : undefined })} />
    </>
  );
}

export function AdminFeedbackPage() {
  const { id } = useParams();
  const selected = id && /^\d+$/.test(id) ? Number(id) : undefined;
  useDocumentTitle(selected ? `Feedback #${selected}` : "Feedback");
  const me = useMe();
  const admin = isSiteAdmin(me);
  const reloadMe = useReloadMe();
  const { search } = useLocation();
  const [filters, set] = useUrlFilters(KEYS);
  const inbox = useAsync(
    () => (admin ? api.feedbackInbox({ status: filters.status, kind: filters.kind, project: filters.project, limit: LIMIT, offset: filters.offset }) : new Promise<never>(() => undefined)),
    [admin, filters.status, filters.kind, filters.project, filters.offset],
  );
  const { reload } = inbox;
  useEffect(() => {
    window.addEventListener(FEEDBACK_SENT, reload);
    return () => window.removeEventListener(FEEDBACK_SENT, reload);
  }, [reload]);
  if (me && !admin) return <div className="page"><Empty title="Site admins only." /></div>;
  const changed = () => {
    reload();
    void reloadMe();
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Admin</h1>
          <AdminNav pending={me?.pending_requests ?? 0} />
        </div>
      </div>
      <div className={`fb-inbox${selected ? " fb-inbox-open" : ""}`}>
        <section className="fb-inbox-list" aria-label="Inbox">
          <Async state={inbox} rows={6}>
            {(data) => <InboxList inbox={data} selected={selected} search={search} filters={filters} set={set} />}
          </Async>
        </section>
        <section className="fb-inbox-detail" aria-label="Report">
          {selected ? (
            <FeedbackDetail id={selected} forwarding={inbox.data?.forwarding} back={`/admin/feedback${search}`} onChanged={changed} />
          ) : (
            <div className="fb-pick muted">
              <KindIcon kind="question" size={22} />
              <p>Pick a report to read it, see its page details and screenshot, and triage it.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
