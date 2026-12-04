// The study page (spec 17 §2.1 to §2.8): the question in its author's words and one line of counted facts, then
// the tabs of STUDY_TABS (Claims by default). The conclusions show unless the member is reviewing the study blind
// (`blind` "open"): then the Claims tab and the Brief's conclusions show the veil, the aside keeps to the raw
// record and the side panel is held. `Review blind` starts blind review before it opens. Share links are never
// veiled.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, type Claim, type ClaimAccuracy, type JudgeAuditResults, type StudyBlind, type StudyDetail, type StudyLaunch } from "../api";
import { useBlindClick, useStartBlind } from "../components/BlindReview";
import { Facts } from "../components/panel/Details";
import { ScopedLink as Link } from "../components/ScopedLink";
import { useReadingToggle } from "../components/ReadingMode";
import { PanelToggle } from "../components/SidePanel";
import { ErrorBox } from "../components/States";
import { ToolCallLinks } from "../components/toolCallLinks";
import { StudyWriteup } from "../components/reports/StudyWriteup";
import { Veil } from "../components/Veil";
import { Badge, ButtonLink, Callout, cx, DisplayText, EmptyState, Markdown, OverflowMenu, PageHeader, Panel, Skeleton, Tabs, tabId, useArrival, useToast, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useReloadMe, useShare } from "../hooks";
import { blindReviewAction, canReviewBlind } from "../lib/blind";
import { accuracyLines } from "../lib/claims";
import { formatDate, pretty } from "../lib/format";
import { usePageOverflowActions, usePaletteActions, type PaletteAction } from "../lib/palette";
import { projectName, projectPath } from "../lib/projects";
import { scrollRestoring } from "../lib/scrollMemory";
import { usePanel, type DetailsSection } from "../lib/sidePanel";
import { callLinks, experimentSpend, launchLabel, launchState, launchTone, ledgerRows, spendLine, STUDY_TABS, usd, variantHref, variantTone, type StudyTabKey } from "../lib/studies";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { TranscriptTab } from "./sample/TranscriptTab";
import { BudgetBar } from "./study/BudgetBar";
import { ClaimsTab } from "./study/Claims";
import { judgeAuditLine, type AuditResults } from "./study/StudyAside";
import { Term } from "../components/Term";

/** Authored headings longer than this drop a size (spec 17 §2). */
const LONG_TITLE = 160;

/** A counted thing in the meta line: the number in tabular mono, then its word. */
function Count({ n, word, many = `${word}s` }: { n: number; word: string; many?: string }) {
  return (
    <>
      <span className="study-num">{n}</span> {n === 1 ? word : many}
    </>
  );
}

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

// ---------------------------------------------------------------- Search

function LaunchRow({ launch, index }: { launch: StudyLaunch; index: number }) {
  const state = launchState(launch);
  return (
    <li className={`study-launch study-launch-${state.tone}`} id={`launch-${index}`}>
      <span className="study-launch-dot" aria-hidden="true" />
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
        {launch.seq !== null ? <span className="study-launch-call mono">call {launch.seq}</span> : null}
        <span className="study-launch-spend study-num">{launch.spend !== null ? usd(launch.spend) : <span className="muted">no spend</span>}</span>
      </div>
      {launch.reason ? <p className="study-reason"><DisplayText text={launch.reason} /></p> : <p className="study-reason-none">The auditor gave no reason before the call.</p>}
      {launch.launch_reason ? <p className="study-launch-why">{launch.launch_reason}</p> : null}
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
                  {v.epochs_done ? <Count n={v.epochs_done} word="epoch" /> : null}
                </span>
                {v.rationale ? <span className="study-variant-rationale"><DisplayText text={v.rationale} /></span> : null}
                {v.problems.map((p, j) => (
                  <span key={`p${j}`} className="study-variant-note">
                    problem: {p}
                  </span>
                ))}
                {v.warnings.map((w, j) => (
                  <span key={`w${j}`} className="study-variant-note">
                    warning: {w}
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

function Search({ study }: { study: StudyDetail }) {
  const warning = study.warnings.proposed ?? study.warnings.launches;
  const rows = study.row_warnings?.proposed ?? [];
  // a link to one launch (`#launch-<i>`, from the aside) scrolls it into view once it is drawn
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id.startsWith("launch-") && !scrollRestoring()) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);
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
        <section className="study-search" aria-labelledby="study-search-title">
          <h2 id="study-search-title" className="study-section-title">
            Launches, in the order the auditor asked for them
          </h2>
          <ol className="study-launches">
            {study.experiments.map((launch, i) => (
              <LaunchRow key={`${launch.seq ?? "x"}-${i}`} launch={launch} index={i} />
            ))}
          </ol>
        </section>
      ) : warning ? null : (
        <EmptyState drawing="first" title="No experiments yet" />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Ledger

function Ledger({ study }: { study: StudyDetail }) {
  const ledger = study.ledger;
  if (!ledger) return study.warnings.ledger ? <SectionWarning warning={study.warnings.ledger} /> : <EmptyState drawing="first" title="No ledger" />;
  const rows = ledgerRows(ledger);
  const byExperiment = experimentSpend(ledger);
  const spent = typeof ledger.spent_usd === "number" ? ledger.spent_usd : study.spent_usd;
  const budget = typeof ledger.budget_usd === "number" ? ledger.budget_usd : study.budget_usd;
  return (
    <>
      {typeof ledger.stopped === "string" && ledger.stopped ? (
        <Callout tone="notice" role="status" className="study-callout">
          {ledger.stopped}
        </Callout>
      ) : null}
      {typeof spent === "number" && typeof budget === "number" ? <BudgetBar spent={spent} budget={budget} /> : null}
      <div className="study-ledger">
        <Panel flush title="Spend against the budget" titleId="study-ledger-title">
          <table className="table table-dense">
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className={row.part ? "study-ledger-part" : undefined}>
                  <th scope="row">{row.label}</th>
                  <td className="study-num">{usd(row.value)}</td>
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
                      <td className="study-num">{usd(value)}</td>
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

// ---------------------------------------------------------------- Transcript

/** The audit run's sample in the transcript view, never veiled. While it is shown, its side panel is the sample's
 * (TranscriptTab registers it over the study's): threads on the sample, its messages and ranges, Ask about them,
 * Highlights here and its Details; the study's own registration comes back on the other tabs. */
function Transcript({ study }: { study: StudyDetail }) {
  const links = useMemo(() => callLinks(study.experiments), [study.experiments]);
  const sample = useAsync(() => (study.audit_sample === null ? Promise.resolve(null) : api.sample(study.audit_sample)), [study.audit_sample]);
  if (study.audit_sample === null) {
    return study.audit ? <EmptyState drawing="first" title="Transcript not ready" /> : <SectionWarning warning="The audit run has not been uploaded yet." />;
  }
  if (sample.error) return <ErrorBox error={sample.error} onRetry={sample.reload} />;
  if (!sample.data) return <Skeleton variant="transcript" rows={6} label="Loading the transcript" />;
  return (
    <ToolCallLinks.Provider value={links}>
      <TranscriptTab sample={sample.data} />
    </ToolCallLinks.Provider>
  );
}

// ---------------------------------------------------------------- Brief

/** The brief's leading `---` front matter (shown as its rules), and the rest. */
function splitBrief(brief: string): { rules: string | null; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(brief);
  if (!match) return { rules: null, body: brief };
  return { rules: match[1]!, body: brief.slice(match[0].length).replace(/^\s*\n/, "") };
}

/** The Brief tab (exported for the tests). */
export function Brief({ study, seen, onShown }: { study: StudyDetail; seen: boolean; onShown: () => void }) {
  const brief = study.brief !== null ? splitBrief(study.brief) : null;
  const unchecked = (
    <Badge tone="notice" variant="outline" size="sm">
      interpretation, unchecked
    </Badge>
  );
  return (
    <div className="study-brief">
      <SectionWarning warning={study.warnings.brief} />
      {brief ? (
        <Panel title="The brief" titleId="study-brief-title">
          {brief.rules !== null ? (
            <div className="study-rules">
              <span className="study-rules-label">Rules</span>
              <pre className="study-rules-text">{brief.rules}</pre>
            </div>
          ) : null}
          <div className="study-text study-brief-body">
            <Markdown text={brief.body} className="prose-lg" />
          </div>
        </Panel>
      ) : study.warnings.brief ? null : (
        <EmptyState drawing="first" title="No brief" />
      )}
      {!seen ? (
        <Veil study={study.slug} label="Hidden until you answer: the auditor's conclusions and the review of the audit." button="Show the conclusions" onShown={onShown} />
      ) : (
        <>
          {study.conclusions ? (
            <Panel title="The auditor's conclusions" titleId="study-conclusions-title" meta={unchecked}>
              <div className="study-text study-authored"><DisplayText text={study.conclusions} /></div>
            </Panel>
          ) : null}
          {study.review !== undefined && study.review !== null ? (
            <Panel title="Review of the audit" titleId="study-review-title" meta={unchecked}>
              <div className="study-text">{typeof study.review === "string" ? study.review : pretty(study.review)}</div>
            </Panel>
          ) : null}
          <SectionWarning warning={study.warnings.review} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the page

/** The tabs shown. */
function shownTabs(study: StudyDetail, share: boolean) {
  return STUDY_TABS.filter((t) => t.shown(study, share));
}

/** The results of the study's judge audits, one read per run that has audits, after the page has drawn. */
function useAuditResults(study: StudyDetail, share: boolean): AuditResults {
  const runs = useMemo(() => [...new Set(study.judge_audits.map((a) => a.run))], [study.judge_audits]);
  const loaded = useAsync(async () => {
    if (share || !runs.length) return null;
    const lists = await Promise.all(runs.map((run) => api.runJudgeAudits(run).catch(() => ({ items: [] }))));
    const out = new Map<number, JudgeAuditResults>();
    for (const list of lists) for (const audit of list.items) out.set(audit.id, audit.results);
    return out;
  }, [runs.join(" "), share]);
  return loaded.data ?? null;
}

function StudyBody({ study, initialClaims, seen, blind: blindReview, onReload }: { study: StudyDetail; initialClaims: Claim[]; seen: boolean; blind: StudyBlind; onReload: () => void }) {
  const me = useMe();
  const share = Boolean(useShare());
  const reloadMe = useReloadMe();
  const toast = useToast();
  useEnterProject(share ? undefined : study.project);
  const [claims, setClaims] = useState(initialClaims);
  useEffect(() => setClaims(initialClaims), [initialClaims]);
  const answered = share ? 0 : claims.filter((c) => c.mine).length;
  const accuracy = useAsync<ClaimAccuracy | null>(() => (share || !seen ? Promise.resolve(null) : api.claimAccuracy(study.slug)), [study.slug, share, seen, answered]);
  const audits = useAuditResults(study, share);
  // the write-up answered "veiled" to a page that read the study as shown: blind review began after that read
  // (another tab, or the review page left before its start landed). The veil shows at once and the study is
  // read again; once that read says where blind review stands, `seen` alone decides
  const [veiledLate, setVeiledLate] = useState(false);
  useEffect(() => setVeiledLate(false), [blindReview]);
  const onVeiled = useCallback(() => {
    setVeiledLate(true);
    onReload();
  }, [onReload]);
  const onUnveiled = useCallback(() => {
    setVeiledLate(false);
    onReload();
  }, [onReload]);
  const [params, setParams] = useSearchParams();
  const tabs = shownTabs(study, share);
  const wanted = params.get("tab");
  const tab: StudyTabKey = (tabs.find((t) => t.key === wanted)?.key ?? "claims") as StudyTabKey;
  // today's `?tab=timeline` is the Search tab; a tab that is not shown is Claims
  const replaceTab = wanted === "timeline" ? "search" : wanted !== null && !tabs.some((t) => t.key === wanted) ? "claims" : null;
  useEffect(() => {
    if (!replaceTab) return;
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.set("tab", replaceTab);
        return out;
      },
      { replace: true },
    );
  }, [replaceTab, setParams]);
  // blind review stays open to the member while a claim is unanswered and they have not closed it (a reveal)
  const reviewable = !share && canReviewBlind(blindReview, claims.length, answered);
  // the preference opens blind review on arrival only (not when the Claims tab is picked later); the review page
  // starts it
  const [arriveBlind] = useState(() => reviewable && Boolean(me?.review_blind) && !params.get("tab"));

  const slug = study.slug;
  const studyPath = `/studies/${encodeURIComponent(slug)}`;
  const reviewPath = `${studyPath}/review`;
  const setTab = (next: StudyTabKey) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "claims") out.delete("tab");
        else {
          out.set("tab", next);
          out.delete("claim");
        }
        out.delete("branch");
        out.delete("kind");
        out.delete("agent");
        // an open thread or ask belongs to the tab's panel: the Transcript tab's is the sample's, the others' the
        // study's
        out.delete("thread");
        out.delete("comment");
        out.delete("ask");
        return out;
      },
      { replace: true },
    );

  const onChange = (c: Claim) => {
    const next = claims.map((x) => (x.idx === c.idx ? c : x));
    setClaims(next);
    // the answer that leaves none unanswered makes the study seen: read it again
    if (!seen && next.every((x) => x.mine)) onReload();
  };
  const reveal = async () => {
    try {
      await api.revealStudy(slug);
      onReload();
    } catch {
      toast({ tone: "danger", message: "Couldn't show them. Try again." });
    }
  };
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
  const blindLabel = blind ? "Always start in blind review: on" : "Always start in blind review: off";
  const auditPath = study.audit ? `/runs/${encodeURIComponent(study.audit.slug)}` : null;
  const startReview = useStartBlind();
  const reviewClick = useBlindClick(slug);

  const extra = usePageOverflowActions();
  // after the menu has closed and given focus back to ⋯
  const later = (fn: () => void) => () => window.setTimeout(fn, 0);
  const overflow: MenuEntry[] = share
    ? []
    : [
        ...(auditPath ? [{ label: "Open the audit run", icon: "external" as const, to: auditPath }] : []),
        ...(!seen ? [{ label: "Show the verdicts", onSelect: later(() => void reveal()) }] : []),
        { label: blindLabel, icon: blind ? ("check" as const) : undefined, onSelect: toggleBlind },
        ...(extra.length ? (["separator"] as MenuEntry[]) : []),
        ...extra.map((a): MenuEntry => ({ label: a.label, icon: a.icon, kbd: a.kbd, disabled: a.disabled, onSelect: a.run, to: a.to, href: a.href })),
      ];

  const goTo: PaletteAction[] = tabs.map((t) => ({ id: `study.tab.${t.key}`, label: `Go to ${t.label(study)}`, run: () => setTab(t.key) }));
  usePaletteActions(
    share
      ? goTo
      : [
          ...(reviewable ? [blindReviewAction(() => void startReview(slug))] : []),
          ...(!seen ? [{ id: "study.reveal", label: "Show the verdicts", run: () => void reveal() }] : []),
          ...(auditPath ? [{ id: "study.audit", label: "Open the audit run", to: auditPath }] : []),
          { id: "study.blind", label: blindLabel, run: () => void toggleBlind() },
          ...goTo,
        ],
  );

  // the side panel: the study and its open claim; held behind the veil while the member reviews blind
  const [openClaim, setOpenClaim] = useState<number | null>(null);
  const spend = spendLine(study.spent_usd, study.budget_usd);
  const claimsFact = `${claims.length}${share ? "" : `, ${answered} answered by you`}`;
  const details = useMemo<DetailsSection[]>(() => {
    const sections: DetailsSection[] = [
      {
        id: "study",
        title: "Study",
        body: (
          <Facts
            rows={[
              ["Name", <span className="mono">{study.name}</span>],
              ["Audit run", auditPath ? <Link to={auditPath}>{study.audit?.name ?? study.audit?.slug}</Link> : "not uploaded"],
              ["Created", formatDate(study.created_at)],
              ["Experiments", <span className="num">{study.experiment_count}</span>],
              ["Spent", spend ? <span className="num">{spend}</span> : "–"],
              ["Extra checks", <span className="num">{study.checks_tried}</span>],
              ["Claims", <span className="num">{claimsFact}</span>],
            ]}
          />
        ),
      },
    ];
    if (study.judge_audits.length) {
      sections.push({
        id: "judge-audits",
        title: "Judge audits",
        body: (
          <ul className="study-details-lines">
            {study.judge_audits.map((a) => (
              <li key={a.id}>
                <Link to={projectPath(study.project, `/review/${a.id}`)} className="num">
                  {judgeAuditLine(a, audits?.get(a.id))}
                </Link>
              </li>
            ))}
          </ul>
        ),
      });
    }
    if (seen && accuracy.data) {
      sections.push({
        id: "blind-reviewers",
        title: "Blind reviewers",
        body: (
          <ul className="study-details-lines">
            {accuracyLines(accuracy.data).map((line) => (
              <li key={line.text} className="num">
                {line.text}
              </li>
            ))}
          </ul>
        ),
      });
    }
    return sections;
  }, [study, auditPath, spend, claimsFact, audits, seen, accuracy.data]);
  usePanel({
    kind: "study",
    scope: { study: slug },
    context: { type: "study", id: slug, url: studyPath, label: study.name },
    targets: [{ target_type: "study", target_id: slug, label: study.name }, ...(openClaim !== null ? [{ target_type: "claim", target_id: `${slug}:${openClaim}`, label: `claim ${openClaim}` }] : [])],
    details,
    hold: seen || share ? undefined : <Veil study={slug} label="Hidden until you answer: the auditor's verdicts, the recount, teammates' answers." button="Show the verdicts" onShown={onReload} />,
    defaultOpen: false,
  });

  const readingToggle = useReadingToggle();
  if (arriveBlind) return <Navigate to={reviewPath} replace />;

  const question = study.question;
  const titleLength = (question ?? study.name).length;
  const marks: ReactNode[] = [];
  const meta: ReactNode[] = [
    question ? "from the brief" : null,
    <Count key="exp" n={study.experiment_count} word="experiment" />,
    spend ? (
      <span key="spend" className="study-num">
        {spend}
      </span>
    ) : null,
    study.claim_count !== null || claims.length ? (
      <span key="claims">
        <Count n={claims.length} word="claim" />
        {share ? null : (
          <>
            , <span className="study-num">{answered}</span> answered by you
          </>
        )}
      </span>
    ) : null,
    study.checks_tried ? <Count key="checks" n={study.checks_tried} word="extra check" /> : "no extra checks",
  ];
  const items: TabItem<StudyTabKey>[] = tabs.map((t) => ({ id: t.key, label: t.label(study), count: t.count?.(study) === undefined ? undefined : t.key === "claims" ? claims.length : t.count(study) }));
  const panelId = "study-tab";
  return (
    <>
      <PageHeader
        className={cx("study-head", question ? "study-head-question" : "study-head-name", titleLength > LONG_TITLE && "study-head-long")}
        crumbs={[
          { label: "Studies", to: share ? undefined : projectPath(study.project, "/studies") },
          {
            label: (
              <>
                <span className="mono study-crumb-name">{breakable(study.name)}</span>
                <span className="study-marks">
                  <Badge variant="outline" size="sm" className="study-audit-badge">
                    <Term id="l2" />
                  </Badge>
                  {marks}
                </span>
              </>
            ),
          },
        ]}
        title={question ? <DisplayText text={question} /> : breakable(study.name)}
        actions={
          reviewable ? (
            <ButtonLink to={reviewPath} variant="primary" onClick={reviewClick}>
              Review blind
            </ButtonLink>
          ) : undefined
        }
        overflow={overflow.length ? <OverflowMenu items={overflow} label="More study actions" /> : undefined}
        aside={
          readingToggle || !share ? (
            <>
              {readingToggle}
              {share ? null : <PanelToggle />}
            </>
          ) : undefined
        }
        meta={meta}
      />
      <Tabs items={items} value={tab} onChange={setTab} label="Study" panelId={panelId} className="study-tabs" />
      <div id={`${panelId}-${tab}`} role="tabpanel" aria-labelledby={tabId(panelId, tab)} className={cx("study-panel", `study-panel-${tab}`)} data-reading={tab === "writeup" ? "" : undefined}>
        {tab === "writeup" ? (
          // spec 16's write-up, behind the Write-up veil while reviewing blind (spec 17 §2.4); it fetches nothing then
          <>
            {/* the write-up or figures the audit's study files name but the run lacks (an older CLI skipped them) */}
            <SectionWarning warning={study.warnings.writeup} />
            {!seen || veiledLate ? (
              <Veil study={slug} label="Shows the auditor's conclusions" button={study.has_writeup || !study.reports ? "Show the write-up" : "Show the reports"} blindLink onShown={onUnveiled} />
            ) : null}
            <StudyWriteup slug={slug} veiled={!seen || veiledLate} share={share} onVeiled={share ? undefined : onVeiled} />
          </>
        ) : null}
        {tab === "claims" ? (
          <ClaimsTab study={study} claims={claims} seen={seen} share={share} accuracy={accuracy.data ?? null} audits={audits} onChange={onChange} onShown={onReload} onOpen={setOpenClaim} />
        ) : null}
        {tab === "search" ? <Search study={study} /> : null}
        {tab === "ledger" ? <Ledger study={study} /> : null}
        {tab === "transcript" ? <Transcript study={study} /> : null}
        {tab === "brief" ? <Brief study={study} seen={seen} onShown={onReload} /> : null}
      </div>
    </>
  );
}

/** Still shapes of the header, the tab row and four claim rows while the study loads. */
function StudySkeleton() {
  // hidden for the kit's first 200ms, as the rows below are, so a quick load shows nothing
  const [wait, setWait] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setWait(false), 200);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="study-skeleton">
      <div className={cx("study-skeleton-head", wait && "skeleton-wait")} aria-hidden="true">
        <div className="skeleton study-skeleton-crumb" />
        <div className="skeleton study-skeleton-title" />
        <div className="skeleton study-skeleton-title study-skeleton-title-2" />
        <div className="skeleton study-skeleton-meta" />
        <div className="skeleton study-skeleton-tabs" />
      </div>
      <Skeleton variant="card" rows={4} label="Loading the study" className="study-skeleton-rows" />
    </div>
  );
}

export function StudyPage() {
  const { slug = "" } = useParams();
  const reader = useReader();
  const share = useShare();
  const study = useAsync(() => Promise.all([reader.study(slug), reader.claims(slug)]), [slug, reader]);
  const me = useMe();
  const notFound = study.error instanceof ApiError && study.error.status === 404;
  const loaded = study.data?.[0];
  const project = share ? share.info.project.name : loaded ? projectName(me, loaded.project) : undefined;
  useDocumentTitle(notFound ? "Study not found" : (loaded?.name ?? `Study ${slug}`), project ? [project] : []);
  const arrive = useArrival(study.data !== undefined, slug);
  if (notFound) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Study not found">No study has this address, or you cannot open its project.</ItemNotFound>
      </div>
    );
  }
  const data = study.data;
  return (
    <div className="page study-page">
      {!data && study.error ? (
        <ErrorBox error={study.error} onRetry={study.reload} />
      ) : !data ? (
        <StudySkeleton />
      ) : (
        // `seen` and `blind` come with the claims; a share link is always seen and never blind
        <div className={cx("study-body", arrive)}>
          <StudyBody
            study={data[0]}
            initialClaims={data[1].items}
            seen={Boolean(share) || ((data[1] as { seen?: boolean }).seen ?? data[0].seen)}
            blind={share ? "none" : ((data[1] as { blind?: StudyBlind }).blind ?? data[0].blind ?? "none")}
            onReload={study.reload}
          />
        </div>
      )}
    </div>
  );
}
