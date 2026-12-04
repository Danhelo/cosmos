// The Claims tab's aside (spec 17 §2.2): what the auditor tried, the blind reviewers' accuracy and the judge
// audits of the study's experiment runs, and the way to ask about the study. While the member reviews the study
// blind it keeps only what it tried and the judge audits.
import { Link } from "react-router-dom";
import type { ClaimAccuracy, JudgeAuditResults, StudyDetail, StudyJudgeAudit } from "../../api";
import { ScopedLink } from "../../components/ScopedLink";
import { Badge, DisplayText, Kbd } from "../../components/ui";
import { accuracyLines, SMALL_N } from "../../lib/claims";
import { auditLine } from "../../lib/judgeAudits";
import { chord } from "../../lib/palette";
import { projectPath } from "../../lib/projects";
import { openPanel, usePanelState } from "../../lib/sidePanel";
import { launchState } from "../../lib/studies";

/** The results of the study's judge audits by id, once loaded; null until then. */
export type AuditResults = Map<number, JudgeAuditResults> | null;

/** The aside shows this many launches, then `All {n} launches`. */
const LAUNCHES_SHOWN = 5;

function SmallN() {
  return (
    <Badge tone="notice" size="sm">
      small n
    </Badge>
  );
}

function Tried({ study }: { study: StudyDetail }) {
  const launches = study.experiments;
  if (!launches.length) return null;
  return (
    <section className="study-aside-section" aria-labelledby="study-tried-title">
      <h2 id="study-tried-title" className="study-aside-title">
        What it tried
      </h2>
      <ol className="study-tried">
        {launches.slice(0, LAUNCHES_SHOWN).map((launch, i) => {
          const state = launchState(launch);
          const ids = launch.variants.map((v) => v.id ?? "unnamed").join(" + ") || (launch.experiment ?? "Not launched");
          return (
            <li key={i} className={`study-tried-item study-tried-${state.tone}`}>
              <span className="study-tried-dot" aria-hidden="true" />
              <Link to={`?tab=search#launch-${i}`} className="study-tried-link">
                <span className="study-tried-head">
                  <span className="mono">{ids}</span> <span className="study-tried-state">{state.label}</span>
                </span>
                {state.note ? <span className="study-tried-note">{state.note}</span> : launch.reason ? <span className="study-tried-reason"><DisplayText text={launch.reason} /></span> : null}
              </Link>
            </li>
          );
        })}
      </ol>
      {launches.length > LAUNCHES_SHOWN ? (
        <Link to="?tab=search" className="study-aside-more">
          All {launches.length} launches
        </Link>
      ) : null}
    </section>
  );
}

function Reviewers({ accuracy }: { accuracy: ClaimAccuracy }) {
  return (
    <section className="study-aside-section study-accuracy" aria-labelledby="study-accuracy-title">
      <h2 id="study-accuracy-title" className="study-aside-title">
        Blind reviewers
      </h2>
      <ul className="study-aside-lines">
        {accuracyLines(accuracy).map((line) => (
          <li key={line.text}>
            <span className="num">{line.text}</span>
            {line.small ? <SmallN /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A judge audit's line: `{experiment} · {scorer}.{field}`, then its counts once they have loaded. */
export function judgeAuditLine(audit: StudyJudgeAudit, results: JudgeAuditResults | undefined): string {
  const head = `${audit.experiment ?? audit.run} · ${audit.scorer}.${audit.field}`;
  return results ? `${head} · ${auditLine(results)}` : head;
}

function Audits({ study, audits }: { study: StudyDetail; audits: AuditResults }) {
  if (!study.judge_audits.length) return null;
  return (
    <section className="study-aside-section" aria-labelledby="study-audits-title">
      <h2 id="study-audits-title" className="study-aside-title">
        Judge audits
      </h2>
      <ul className="study-aside-lines">
        {study.judge_audits.map((audit) => {
          const results = audits?.get(audit.id);
          return (
            <li key={audit.id}>
              <ScopedLink to={projectPath(study.project, `/review/${audit.id}`)} className="num">
                {judgeAuditLine(audit, results)}
              </ScopedLink>
              {results && results.n < SMALL_N ? <SmallN /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `Ask about this study`: opens the side panel's Ask tab (shown once spec 15's Ask tab is there). */
function Ask() {
  const { available } = usePanelState();
  if (!available.includes("ask")) return null;
  return (
    <button type="button" className="study-ask" onClick={() => openPanel("ask")}>
      <span className="study-ask-dot" aria-hidden="true" />
      <span className="study-ask-label">Ask about this study</span>
      <Kbd>{chord("J")}</Kbd>
    </button>
  );
}

export function StudyAside({ study, seen, share, accuracy, audits }: { study: StudyDetail; seen: boolean; share: boolean; accuracy: ClaimAccuracy | null; audits: AuditResults }) {
  return (
    <aside className="study-aside" aria-label="About this study">
      <Tried study={study} />
      {seen && accuracy ? <Reviewers accuracy={accuracy} /> : null}
      <Audits study={study} audits={audits} />
      {seen && !share ? <Ask /> : null}
    </aside>
  );
}
