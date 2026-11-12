import { Link } from "react-router-dom";
import type { HomeStudy } from "../../api";
import { formatDate } from "../../lib/format";
import { auditState, claimsLine, MAX_MARKS, studyDoors, studyFacts } from "../../lib/home";
import { Badge, ButtonLink, cx, IdentityChip, Panel } from "../ui";

/**
 * The project's newest study on Home (docs/specs/14 §2.8): what the auditor tested in its own words, the counted
 * facts, the viewer's own answers and the doors, one of them primary. Nothing here is a conclusion: the doors
 * follow spec 17's `seen` and never decide the veil.
 */
export function StudyCard({ study }: { study: HomeStudy }) {
  const nameId = `home-study-${study.slug}`;
  const base = `/studies/${encodeURIComponent(study.slug)}`;
  const state = auditState(study);
  const facts = studyFacts(study);
  const claims = claimsLine(study.claims);
  const doors = studyDoors(study);
  return (
    <Panel as="section" className="home-study" aria-labelledby={nameId}>
      <div className="home-study-main">
        <div className="home-study-top">
          <IdentityChip kind="author" tone="auditor" className="home-study-kind">
            L2 audit
          </IdentityChip>
          <Link id={nameId} to={base} className="home-study-name" title={study.name}>
            {study.name}
          </Link>
          {study.new ? (
            <Badge variant="outline" className="home-new">
              new
            </Badge>
          ) : null}
          <span className="home-study-state small" data-tone={state.tone} title={state.at ? formatDate(state.at) : undefined}>
            {state.text}
            <span className="row-marks" />
          </span>
        </div>

        {study.tested.length ? (
          <div className="home-tested">
            <p className="home-label">What it tested, in the auditor's words</p>
            <ul className="home-tested-list">
              {study.tested.map((v) => (
                <li key={v.id}>
                  <span className="home-tested-id mono">{v.id}</span>
                  <span className="home-tested-text" title={v.text}>
                    {v.text}
                  </span>
                </li>
              ))}
            </ul>
            {study.more > 0 ? (
              <Link to={`${base}?tab=ledger`} className="home-tested-more small">
                +{study.more} more
              </Link>
            ) : null}
          </div>
        ) : null}

        {facts.length ? (
          <dl className="home-facts">
            {facts.map((f) => (
              <div key={f.key}>
                <dt>{f.label}</dt>
                <dd className="mono num">{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <div className={cx("home-study-foot", !claims && "home-study-foot-plain")}>
          {claims ? (
            <div className="home-claims">
              <p className="home-claims-line">
                <span className="home-claims-count num">{claims.count}</span> <span className="muted">· {claims.answered}</span>
              </p>
              {study.marks.length <= MAX_MARKS ? (
                <span className="home-marks" aria-hidden="true">
                  {study.marks.map((answered, i) => (
                    <span key={i} className="home-mark" data-answered={answered ? "" : undefined} />
                  ))}
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="home-doors">
            {doors.map((d) => (
              <ButtonLink key={d.label} to={d.to} variant={d.primary ? "primary" : "secondary"} size="lg">
                {d.label}
              </ButtonLink>
            ))}
          </div>
        </div>
      </div>
      {/* the shelf column, "Made by this audit" (package 14-G) */}
    </Panel>
  );
}
