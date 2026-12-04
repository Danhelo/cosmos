import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { api, type AdminFeedbackReport, type FeedbackInbox, type FeedbackStatus } from "../api";
import { FEEDBACK_SENT, KindIcon } from "../components/Feedback";
import { Pager } from "../components/Pager";
import { Async, ErrorBox, Loading } from "../components/States";
import { Avatar, Button, buttonClass, ButtonLink, EmptyState, FacetList, FilterBar, FilterChip, Icon, PageHeader, Textarea, usePhone, useToast, type ActiveFilter, type Facet } from "../components/ui";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMe, useReloadMe } from "../hooks";
import { KINDS, STATUS_HINT, STATUS_LABEL, contextParts, headline, pageLink, splitHeadline } from "../lib/feedback";
import { formatDate, plural, timeAgo } from "../lib/format";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { ADMIN_CRUMB } from "../lib/shell";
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
      <Avatar kind="user" login={user.login} src={user.avatar_url} />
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

/** Triage a report: its status (in the detail's header), the admin note and the GitHub issue (after the text). */
function useTriage(report: AdminFeedbackReport, onSaved: (report: AdminFeedbackReport) => void) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<{ on: "status" | "note"; text: string }>();
  const toast = useToast();
  useEffect(() => setError(undefined), [report.id]);
  const run = async (what: string, on: "status" | "note", work: () => Promise<void>) => {
    setBusy(what);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError({ on, text: errorText(e) });
    } finally {
      setBusy(undefined);
    }
  };
  const patch = (body: { status?: FeedbackStatus; admin_note?: string | null }, what: "status" | "note") =>
    run(what, what, async () => {
      onSaved(await api.triageFeedback(report.id, body));
      toast(what === "note" ? "Note saved" : `Report #${report.id} is now ${STATUS_LABEL[body.status!].toLowerCase()}`);
    });
  const createIssue = () =>
    run("issue", "note", async () => {
      const { url } = await api.feedbackIssue(report.id);
      onSaved({ ...report, github_issue_url: url });
      toast("GitHub issue created");
    });
  return { busy, error, patch, createIssue };
}

type Triage = ReturnType<typeof useTriage>;

function TriageError({ triage, on }: { triage: Triage; on: "status" | "note" }) {
  return triage.error?.on === on ? (
    <p className="error-text" role="alert">
      {triage.error.text}
    </p>
  ) : null;
}

/** The report's status as chips, at the top of the report: the admin's main action. */
function StatusPicker({ report, triage }: { report: AdminFeedbackReport; triage: Triage }) {
  return (
    <div className="fb-triage fb-triage-status">
      <div className="fb-triage-row">
        <span className="field-label" id={`fb-status-${report.id}`}>
          Status
        </span>
        <div className="fb-statuses" role="radiogroup" aria-labelledby={`fb-status-${report.id}`}>
          {STATUSES.map((status) => (
            <FilterChip
              key={status}
              role="radio"
              aria-checked={report.status === status}
              aria-pressed={undefined}
              active={report.status === status}
              className={`fb-status-pick fb-status-${status}`}
              disabled={triage.busy !== undefined}
              title={STATUS_HINT[status]}
              onClick={() => report.status !== status && void triage.patch({ status }, "status")}
            >
              {STATUS_LABEL[status]}
            </FilterChip>
          ))}
        </div>
      </div>
      <p className="small muted fb-triage-hint">The reporter sees the status (and is told when it changes), not the note.</p>
      <TriageError triage={triage} on="status" />
    </div>
  );
}

/** The admin note and the GitHub issue, after the report's text. */
function TriageNotes({ report, forwarding, triage }: { report: AdminFeedbackReport; forwarding: FeedbackInbox["forwarding"] | undefined; triage: Triage }) {
  const [note, setNote] = useState(report.admin_note ?? "");
  useEffect(() => setNote(report.admin_note ?? ""), [report.id, report.admin_note]);
  const saveNote = (event: FormEvent) => {
    event.preventDefault();
    void triage.patch({ admin_note: note.trim() || null }, "note");
  };
  const noteChanged = note.trim() !== (report.admin_note ?? "");
  const { busy } = triage;
  return (
    <div className="fb-triage">
      <form className="fb-note-form" onSubmit={saveNote}>
        <label className="field-label" htmlFor={`fb-note-${report.id}`}>
          Admin note
        </label>
        <Textarea id={`fb-note-${report.id}`} rows={3} maxLength={5000} value={note} placeholder="For the site admins only: what was done, where it is tracked…" onChange={(e) => setNote(e.target.value)} />
        <div className="form-actions">
          <Button type="submit" size="sm" variant={noteChanged ? "primary" : "secondary"} loading={busy === "note"} disabled={!noteChanged || busy !== undefined}>
            {busy === "note" ? "Saving…" : "Save note"}
          </Button>
        </div>
      </form>
      <div className="fb-issue">
        {report.github_issue_url ? (
          <a className={buttonClass({ size: "sm" })} href={report.github_issue_url} target="_blank" rel="noreferrer">
            <Icon name="external" size={14} />
            Open the GitHub issue
          </a>
        ) : forwarding?.available ? (
          <>
            <Button size="sm" loading={busy === "issue"} disabled={busy !== undefined} onClick={() => void triage.createIssue()}>
              {busy === "issue" ? "Creating…" : "Create GitHub issue"}
            </Button>
            <span className="small muted">
              On <span className="mono">{forwarding.repo}</span>: the text and page details, never the screenshot{report.project ? " or run names" : ""}.
            </span>
          </>
        ) : (
          <span className="small muted">GitHub issues are off: they need COSMOS_FEEDBACK_REPO and the GitHub App on that repository.</span>
        )}
      </div>
      <TriageError triage={triage} on="note" />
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
  const saved = (next: AdminFeedbackReport) => {
    setFresh(next);
    onChanged();
  };
  return <ReportDetail report={report} forwarding={forwarding} back={back} onSaved={saved} />;
}

/** A report: its kind, status and title, the status to change, its text, the note and the issue, then the page
 * details and the screenshot. */
function ReportDetail({ report, forwarding, back, onSaved }: { report: AdminFeedbackReport; forwarding: FeedbackInbox["forwarding"] | undefined; back: string; onSaved: (report: AdminFeedbackReport) => void }) {
  const triage = useTriage(report, onSaved);
  const { title, rest } = splitHeadline(report.body);
  return (
    <article className="panel fb-detail" aria-labelledby="fb-detail-title">
      <ButtonLink to={back} variant="ghost" size="sm" className="fb-back">
        ← All feedback
      </ButtonLink>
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
      <StatusPicker report={report} triage={triage} />
      {rest ? <p className="fb-report-text fb-detail-body">{rest}</p> : null}
      <TriageNotes report={report} forwarding={forwarding} triage={triage} />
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
    </article>
  );
}

type Filters = Partial<Record<(typeof KEYS)[number], string>>;
type SetFilters = (patch: Partial<Record<(typeof KEYS)[number], string | undefined>>) => void;

/** The inbox's facets: status, kind and project, with their counts (the left rail, or the filter sheet on phones). */
function InboxFacets({ inbox, filters, set }: { inbox: FeedbackInbox | undefined; filters: Filters; set: SetFilters }) {
  const facets = inbox?.facets ?? { status: {}, kind: {}, project: {} };
  const facet = (counts: Record<string, number>, label: (value: string) => ReactNode, order?: string[]): Facet[] =>
    (order ?? Object.keys(counts)).filter((value) => counts[value] !== undefined).map((value) => ({ value, label: label(value), count: counts[value] }));
  return (
    <>
      <FacetList label="Status" facets={facet(facets.status, (s) => STATUS_LABEL[s as FeedbackStatus] ?? s, STATUSES)} value={filters.status} onPick={(status) => set({ status, offset: undefined })} />
      <FacetList label="Kind" facets={facet(facets.kind, (k) => KINDS.find((x) => x.kind === k)?.label ?? k)} value={filters.kind} onPick={(kind) => set({ kind, offset: undefined })} />
      {Object.keys(facets.project).length ? (
        <FacetList label="Project" facets={facet(facets.project, (slug) => <span className="mono">{slug}</span>, Object.keys(facets.project).sort())} value={filters.project} onPick={(project) => set({ project, offset: undefined })} />
      ) : null}
    </>
  );
}

/** The reports as cards: kind, first line, who and when, status. */
function InboxList({ inbox, selected, search, filters, set }: { inbox: FeedbackInbox; selected: number | undefined; search: string; filters: Filters; set: SetFilters }) {
  const filtered = Boolean(filters.status || filters.kind || filters.project);
  return (
    <>
      {inbox.items.length ? (
        <ul className="fb-list" aria-label="Feedback reports">
          {inbox.items.map((report) => (
            <li key={report.id}>
              <Link to={`/admin/feedback/${report.id}${search}`} className={`fb-row${report.id === selected ? " active" : ""}`} aria-current={report.id === selected ? "page" : undefined}>
                <span className={`fb-row-kind fb-kind-${report.kind}`} title={KINDS.find((k) => k.kind === report.kind)?.label}>
                  <KindIcon kind={report.kind} size={16} />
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
      ) : filtered ? (
        <EmptyState
          drawing="nomatch"
          title="No reports match"
          action={
            <Button size="sm" onClick={() => set({ status: undefined, kind: undefined, project: undefined, offset: undefined })}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <EmptyState drawing="first" title="No feedback yet">
          Reports sent with Send feedback, in the account menu, land here.
        </EmptyState>
      )}
      <Pager offset={Number(filters.offset ?? 0)} limit={LIMIT} total={inbox.total} onChange={(offset) => set({ offset: offset ? String(offset) : undefined })} />
    </>
  );
}

export function AdminFeedbackPage() {
  const { id } = useParams();
  const selected = id && /^\d+$/.test(id) ? Number(id) : undefined;
  useDocumentTitle(selected ? `Feedback #${selected}` : "Feedback", [ADMIN_CRUMB]);
  const me = useMe();
  const admin = isSiteAdmin(me);
  const reloadMe = useReloadMe();
  const { search } = useLocation();
  const [filters, set] = useUrlFilters(KEYS);
  const inbox = useAsync(
    () => (admin ? api.feedbackInbox({ status: filters.status, kind: filters.kind, project: filters.project, limit: LIMIT, offset: filters.offset }) : new Promise<never>(() => undefined)),
    [admin, filters.status, filters.kind, filters.project, filters.offset],
    { keepPrevious: true },
  );
  const { reload } = inbox;
  useEffect(() => {
    window.addEventListener(FEEDBACK_SENT, reload);
    return () => window.removeEventListener(FEEDBACK_SENT, reload);
  }, [reload]);
  const changed = () => {
    reload();
    void reloadMe();
  };
  const phone = usePhone();
  const active: ActiveFilter[] = [
    ...(filters.status ? [{ key: "status", label: STATUS_LABEL[filters.status as FeedbackStatus] ?? filters.status, onRemove: () => set({ status: undefined, offset: undefined }) }] : []),
    ...(filters.kind ? [{ key: "kind", label: KINDS.find((k) => k.kind === filters.kind)?.label ?? filters.kind, onRemove: () => set({ kind: undefined, offset: undefined }) }] : []),
    ...(filters.project ? [{ key: "project", label: <span className="mono">{filters.project}</span>, onRemove: () => set({ project: undefined, offset: undefined }) }] : []),
  ];
  return (
    <>
      <PageHeader crumbs={[ADMIN_CRUMB, { label: "Feedback" }]} title="Feedback" meta={inbox.data ? [plural(inbox.data.total, "report")] : undefined} metaLoading={!inbox.data && !inbox.error} />
      {phone && !selected ? (
        <FilterBar
          label="Filter reports"
          controls={<InboxFacets inbox={inbox.data} filters={filters} set={set} />}
          active={active}
          count={active.length}
          onClear={() => set({ status: undefined, kind: undefined, project: undefined, offset: undefined })}
        />
      ) : null}
      <div className={`fb-inbox${selected ? " fb-inbox-open" : ""}`}>
        {phone ? null : (
          <aside className="fb-facets" aria-label="Filter reports">
            <InboxFacets inbox={inbox.data} filters={filters} set={set} />
          </aside>
        )}
        <section className="fb-inbox-list" aria-label="Inbox">
          <Async state={inbox} rows={6}>
            {(data) => <InboxList inbox={data} selected={selected} search={search} filters={filters} set={set} />}
          </Async>
        </section>
        {/* with no report open the list takes the width: a report opens beside it */}
        {selected ? (
          <section className="fb-inbox-detail" aria-label="Report">
            <FeedbackDetail id={selected} forwarding={inbox.data?.forwarding} back={`/admin/feedback${search}`} onChanged={changed} />
          </section>
        ) : null}
      </div>
    </>
  );
}
