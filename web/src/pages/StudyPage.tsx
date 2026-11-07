import { useEffect, useMemo, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, type Claim, type StudyDetail, type StudyLaunch } from "../api";
import { ScopedLink as Link } from "../components/ScopedLink";
import { Async } from "../components/States";
import { ToolCallLinks } from "../components/toolCallLinks";
import { Badge, ButtonLink, Callout, EmptyState, OverflowMenu, PageHeader, Panel, Tabs, tabId, useToast, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useReloadMe, useShare } from "../hooks";
import { plural, pretty } from "../lib/format";
import { projectName, projectPath } from "../lib/projects";
import { callLinks, experimentSpend, launchLabel, launchTone, ledgerRows, spendLine, usd, variantHref, variantTone } from "../lib/studies";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { TranscriptTab } from "./sample/TranscriptTab";
import { ClaimsTab } from "./study/Claims";

type StudyTab = "claims" | "timeline" | "ledger" | "transcript" | "brief";
const TABS: StudyTab[] = ["claims", "timeline", "ledger", "transcript", "brief"];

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
  const rows = study.row_warnings?.proposed ?? [];
  return (
    <>
      <SectionWarning warning={warning} />
      {rows.length ? (
        <Callout tone="notice" role="status" title="Some proposed variants were read with problems" className="study-callout">
          <ul className="study-row-warnings">
            {rows.map((w, i) => (
              <li key={i} className="mono small">
                {w}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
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

const LABELS: Record<StudyTab, string> = { claims: "Claims", timeline: "Search timeline", ledger: "Ledger", transcript: "L2 transcript", brief: "Brief" };

function StudyBody({ study, initialClaims }: { study: StudyDetail; initialClaims: Claim[] }) {
  const me = useMe();
  const share = useShare();
  const reloadMe = useReloadMe();
  const toast = useToast();
  useEnterProject(share ? undefined : study.project);
  const [claims, setClaims] = useState(initialClaims);
  useEffect(() => setClaims(initialClaims), [initialClaims]);
  const accuracy = useAsync(() => (share ? Promise.resolve(null) : api.claimAccuracy(study.slug)), [study.slug, share, claims]);
  const [params, setParams] = useSearchParams();
  const tabs = share ? TABS.filter((t) => t !== "transcript") : TABS;
  const wanted = params.get("tab") as StudyTab | null;
  const tab: StudyTab = wanted && tabs.includes(wanted) ? wanted : "claims";
  const unanswered = share ? 0 : claims.filter((c) => !c.mine).length;
  // the preference opens blind review on arrival only (not when the Claims tab is picked later)
  const [startBlind] = useState(() => Boolean(me?.review_blind) && unanswered > 0 && !params.get("tab"));
  const setTab = (next: StudyTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "claims") out.delete("tab");
        else out.set("tab", next);
        out.delete("branch");
        out.delete("kind");
        out.delete("agent");
        return out;
      },
      { replace: true },
    );
  const items: TabItem<StudyTab>[] = tabs.map((id) => ({
    id,
    label: LABELS[id],
    ...(id === "timeline" ? { count: study.experiments.length } : id === "claims" ? { count: claims.length } : {}),
  }));
  const spend = spendLine(study.spent_usd, study.budget_usd);
  const meta = [
    plural(study.experiments.filter((e) => e.run).length, "experiment"),
    ...(spend ? [spend] : []),
    ...(study.claim_count !== null ? [plural(study.claim_count, "claim")] : []),
    `${plural(study.checks_tried, "check")} tried`,
  ];
  const blind = Boolean(me?.review_blind);
  const toggleBlind = async () => {
    try {
      await api.patchMe({ review_blind: !blind });
      await reloadMe();
      toast({ tone: "ok", message: !blind ? "Studies open in blind review while you have claims to answer." : "Studies open in the Read view." });
    } catch {
      toast({ tone: "danger", message: "Could not save the preference." });
    }
  };
  const overflow: MenuEntry[] = share
    ? []
    : [
        ...(study.audit ? [{ label: "Open the audit run", icon: "external" as const, to: `/runs/${encodeURIComponent(study.audit.slug)}` }] : []),
        { label: blind ? "Always start in blind review: on" : "Always start in blind review: off", icon: blind ? ("check" as const) : undefined, onSelect: toggleBlind },
      ];
  const panelId = "study-tab";
  if (startBlind) return <Navigate to={`/studies/${encodeURIComponent(study.slug)}/review`} replace />;
  return (
    <>
      <PageHeader
        crumbs={share ? [{ label: "Studies" }] : [{ label: projectName(me, study.project), to: projectPath(study.project) }, { label: "Studies" }]}
        title={breakable(study.name)}
        badges={
          <>
            {" "}
            <Badge variant="outline">L2 audit</Badge>
          </>
        }
        actions={
          unanswered > 0 ? (
            <ButtonLink to={`/studies/${encodeURIComponent(study.slug)}/review`} size="sm">
              Review {plural(unanswered, "claim")} blind
            </ButtonLink>
          ) : undefined
        }
        overflow={overflow.length ? <OverflowMenu items={overflow} label="More study actions" /> : undefined}
        meta={meta}
      />
      <Tabs items={items} value={tab} onChange={setTab} label="Study" panelId={panelId} className="study-tabs" />
      <div id={`${panelId}-${tab}`} role="tabpanel" aria-labelledby={tabId(panelId, tab)} className="study-panel">
        {tab === "claims" ? <ClaimsTab study={study} claims={claims} accuracy={accuracy.data ?? null} share={Boolean(share)} onChange={(c) => setClaims((all) => all.map((x) => (x.idx === c.idx ? c : x)))} /> : null}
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
  const reader = useReader();
  const study = useAsync(() => Promise.all([reader.study(slug), reader.claims(slug)]), [slug, reader]);
  const notFound = study.error instanceof ApiError && study.error.status === 404;
  useDocumentTitle(notFound ? "Study not found" : (study.data?.[0].name ?? `Study ${slug}`));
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
        {([data, claims]) => <StudyBody study={data} initialClaims={claims.items} />}
      </Async>
    </div>
  );
}
