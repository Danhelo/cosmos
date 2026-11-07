import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, type StudyDetail, type StudyLaunch } from "../api";
import { Async } from "../components/States";
import { ToolCallLinks } from "../components/toolCallLinks";
import { Badge, Callout, EmptyState, OverflowMenu, PageHeader, Panel, Tabs, tabId, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { plural, pretty } from "../lib/format";
import { projectName, projectPath } from "../lib/projects";
import { callLinks, experimentSpend, launchLabel, launchTone, ledgerRows, spendLine, usd, variantHref, variantTone } from "../lib/studies";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { TranscriptTab } from "./sample/TranscriptTab";

type StudyTab = "timeline" | "ledger" | "transcript" | "brief";
const TABS: StudyTab[] = ["timeline", "ledger", "transcript", "brief"];

/** A section's problem in its place: a file the parser could not read (danger), or the audit run not there yet. */
function SectionWarning({ warning }: { warning: string | undefined }) {
  if (!warning) return null;
  const file = warning.startsWith("study/");
  return (
    <Callout tone={file ? "danger" : "notice"} role={file ? "alert" : "status"} title={file ? "This part of the audit could not be read" : undefined} className="study-callout">
      <span className={file ? "mono small" : undefined}>{warning}</span>
    </Callout>
  );
}

function LaunchRow({ launch }: { launch: StudyLaunch }) {
  return (
    <li className="study-launch">
      <div className="study-launch-head">
        {launch.run ? (
          <Link to={`/runs/${encodeURIComponent(launch.run.slug)}`} className="study-launch-name">
            {launch.experiment ?? launch.run.name ?? launch.run.slug}
          </Link>
        ) : (
          <span className="study-launch-name">{launch.experiment ?? "Not launched"}</span>
        )}
        <Badge tone={launchTone(launch.status)} size="sm">
          {launchLabel(launch.status)}
        </Badge>
        {launch.seq !== null ? <span className="muted small mono">call {launch.seq}</span> : null}
        <span className="study-launch-spend num small">{launch.spend !== null ? usd(launch.spend) : <span className="muted">no spend</span>}</span>
      </div>
      {launch.reason ? <p className="study-reason">{launch.reason}</p> : <p className="study-reason muted small">L2 gave no reason before the call.</p>}
      {launch.launch_reason ? <p className="small muted">{launch.launch_reason}</p> : null}
      {launch.variants.length ? (
        <ul className="study-variants">
          {launch.variants.map((v, i) => {
            const href = variantHref(launch, v);
            return (
              <li key={`${v.id ?? ""}-${i}`} className="study-variant">
                <span className="study-variant-head">
                  {href ? (
                    <Link to={href} className="mono">
                      {v.id ?? "unnamed"}
                    </Link>
                  ) : (
                    <span className="mono">{v.id ?? "unnamed"}</span>
                  )}
                  <Badge tone={variantTone(v.status)} variant="outline" size="sm">
                    {v.status}
                  </Badge>
                  {v.epochs_done ? <span className="muted small num">{plural(v.epochs_done, "epoch")}</span> : null}
                </span>
                {v.rationale ? <span className="small">{v.rationale}</span> : null}
                {[...v.problems, ...v.warnings].map((p, j) => (
                  <span key={j} className="small muted study-variant-note">
                    {p}
                  </span>
                ))}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function Timeline({ study }: { study: StudyDetail }) {
  const warning = study.warnings.proposed ?? study.warnings.launches;
  return (
    <>
      <SectionWarning warning={warning} />
      {study.experiments.length ? (
        <Panel flush title="Launches, in the order L2 asked for them" titleId="study-timeline-title">
          <ol className="study-launches">
            {study.experiments.map((launch, i) => (
              <LaunchRow key={`${launch.seq ?? "x"}-${i}`} launch={launch} />
            ))}
          </ol>
        </Panel>
      ) : warning ? null : (
        <EmptyState icon="info" title="No experiments yet." />
      )}
    </>
  );
}

function Ledger({ study }: { study: StudyDetail }) {
  const ledger = study.ledger;
  if (!ledger) return study.warnings.ledger ? <SectionWarning warning={study.warnings.ledger} /> : <EmptyState icon="info" title="No ledger." />;
  const rows = ledgerRows(ledger);
  const byExperiment = experimentSpend(ledger);
  return (
    <>
      {typeof ledger.stopped === "string" && ledger.stopped ? (
        <Callout tone="notice" role="status" className="study-callout">
          {ledger.stopped}
        </Callout>
      ) : null}
      <div className="study-ledger">
        <Panel flush title="Spend against the budget" titleId="study-ledger-title">
          <table className="table table-dense">
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className={row.part ? "study-ledger-part" : undefined}>
                  <th scope="row">{row.label}</th>
                  <td className="num">{usd(row.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        {byExperiment.length ? (
          <Panel flush title="By experiment" titleId="study-ledger-exp-title">
            <table className="table table-dense">
              <tbody>
                {byExperiment.map(([name, value]) => {
                  const run = study.experiments.find((e) => e.experiment === name)?.run;
                  return (
                    <tr key={name}>
                      <th scope="row">{run ? <Link to={`/runs/${encodeURIComponent(run.slug)}`}>{name}</Link> : name}</th>
                      <td className="num">{usd(value)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>
        ) : null}
      </div>
    </>
  );
}

function Transcript({ study }: { study: StudyDetail }) {
  const links = useMemo(() => callLinks(study.experiments), [study.experiments]);
  const sample = useAsync(() => (study.audit_sample === null ? Promise.resolve(null) : api.sample(study.audit_sample)), [study.audit_sample]);
  if (study.audit_sample === null) {
    return <EmptyState icon="info" title={study.audit ? "L2's transcript is not ready yet." : "The audit run has not been uploaded yet."} />;
  }
  return (
    <Async state={sample} rows={6}>
      {(data) =>
        data ? (
          <ToolCallLinks.Provider value={links}>
            <TranscriptTab sample={data} />
          </ToolCallLinks.Provider>
        ) : null
      }
    </Async>
  );
}

function Brief({ study }: { study: StudyDetail }) {
  return (
    <div className="study-brief">
      <SectionWarning warning={study.warnings.brief} />
      {study.brief !== null ? (
        <Panel title="The brief" titleId="study-brief-title">
          <div className="study-text">{study.brief}</div>
        </Panel>
      ) : study.warnings.brief ? null : (
        <EmptyState icon="info" title="No brief." />
      )}
      {study.conclusions ? (
        <Panel title="L2's conclusions" titleId="study-conclusions-title" meta={<Badge tone="notice" variant="outline" size="sm">interpretation, unchecked</Badge>}>
          <div className="study-text">{study.conclusions}</div>
        </Panel>
      ) : null}
      {study.review !== undefined && study.review !== null ? (
        <Panel title="Review of the audit" titleId="study-review-title" meta={<Badge tone="notice" variant="outline" size="sm">interpretation, unchecked</Badge>}>
          <div className="study-text">{typeof study.review === "string" ? study.review : pretty(study.review)}</div>
        </Panel>
      ) : null}
      <SectionWarning warning={study.warnings.review} />
    </div>
  );
}

const LABELS: Record<StudyTab, string> = { timeline: "Search timeline", ledger: "Ledger", transcript: "L2 transcript", brief: "Brief" };

function StudyBody({ study }: { study: StudyDetail }) {
  const me = useMe();
  useEnterProject(study.project);
  const [params, setParams] = useSearchParams();
  const wanted = params.get("tab") as StudyTab | null;
  const tab: StudyTab = wanted && TABS.includes(wanted) ? wanted : "timeline";
  const setTab = (next: StudyTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "timeline") out.delete("tab");
        else out.set("tab", next);
        out.delete("branch");
        out.delete("kind");
        out.delete("agent");
        return out;
      },
      { replace: true },
    );
  const items: TabItem<StudyTab>[] = TABS.map((id) => ({ id, label: LABELS[id], ...(id === "timeline" ? { count: study.experiments.length } : {}) }));
  const spend = spendLine(study.spent_usd, study.budget_usd);
  const meta = [
    plural(study.experiments.filter((e) => e.run).length, "experiment"),
    ...(spend ? [spend] : []),
    ...(study.claim_count !== null ? [plural(study.claim_count, "claim")] : []),
    `${plural(study.checks_tried, "check")} tried`,
  ];
  const overflow: MenuEntry[] = study.audit ? [{ label: "Open the audit run", icon: "external", to: `/runs/${encodeURIComponent(study.audit.slug)}` }] : [];
  const panelId = "study-tab";
  return (
    <>
      <PageHeader
        crumbs={[{ label: projectName(me, study.project), to: projectPath(study.project) }, { label: "Studies" }]}
        title={breakable(study.name)}
        badges={
          <>
            {" "}
            <Badge variant="outline">L2 audit</Badge>
          </>
        }
        overflow={overflow.length ? <OverflowMenu items={overflow} label="More study actions" /> : undefined}
        meta={meta}
      />
      <Tabs items={items} value={tab} onChange={setTab} label="Study" panelId={panelId} className="study-tabs" />
      <div id={`${panelId}-${tab}`} role="tabpanel" aria-labelledby={tabId(panelId, tab)} className="study-panel">
        {tab === "timeline" ? <Timeline study={study} /> : null}
        {tab === "ledger" ? <Ledger study={study} /> : null}
        {tab === "transcript" ? <Transcript study={study} /> : null}
        {tab === "brief" ? <Brief study={study} /> : null}
      </div>
    </>
  );
}

export function StudyPage() {
  const { slug = "" } = useParams();
  const study = useAsync(() => api.study(slug), [slug]);
  const notFound = study.error instanceof ApiError && study.error.status === 404;
  useDocumentTitle(notFound ? "Study not found" : (study.data?.name ?? `Study ${slug}`));
  if (notFound) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Study not found">No study has this address, or you cannot open its project.</ItemNotFound>
      </div>
    );
  }
  return (
    <div className="page">
      <Async state={study} rows={8}>
        {(data) => <StudyBody study={data} />}
      </Async>
    </div>
  );
}
