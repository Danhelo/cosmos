// The study page's Claims tab (spec 12 §12.2, Flow A of docs/specs/12-l2-review-ux.md) and the reviewer accuracy
// panel; the parts blind review shares with it are in ./ClaimParts.
import { useState } from "react";
import { ApiError, api, type Claim, type ClaimAccuracy, type ClaimJudgement, type StudyDetail } from "../../api";
import { Badge, Callout, DisclosureIcon, EmptyState, Panel } from "../../components/ui";
import { accuracyLines, claimSections, peopleLine, recountLine, recountVerdict, SECTION_TITLES } from "../../lib/claims";
import { plural } from "../../lib/format";
import { AnswerButtons, CitationList, ClaimHead, VerdictBadge } from "./ClaimParts";

export { VerdictBadge, CitationList, AnswerButtons, ClaimHead } from "./ClaimParts";

function ClaimRow({ claim, slug, open, answerable, links, onChange }: { claim: Claim; slug: string; open: boolean; answerable: boolean; links: boolean; onChange: (c: Claim) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const counted = recountLine(claim);
  const people = peopleLine(claim.people);
  const answer = async (judgement: ClaimJudgement) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await api.reviewClaim(slug, claim.idx, { judgement, blind: false, ...(claim.mine ? { revision_of: claim.mine.first } : {}) }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save your answer. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const viewId = `claim-${claim.idx}-view`;
  return (
    <li className="claim-row" id={`claim-${claim.idx}`}>
      <ClaimHead claim={claim} />
      <dl className="claim-facts">
        <div>
          <dt>L2</dt>
          <dd>{claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : null}</dd>
        </div>
        <div>
          <dt>cosmos</dt>
          <dd>
            <span>{recountVerdict(claim)}</span>
            {counted ? <span className="num small">{counted}</span> : null}
          </dd>
        </div>
        {claim.people ? (
          <div>
            <dt>People</dt>
            <dd className={people ? undefined : "muted"}>{people ?? "No answers yet"}</dd>
          </div>
        ) : null}
      </dl>
      {claim.reasons?.length ? (
        <ul className="claim-reasons small muted">
          {claim.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : null}
      <details className="claim-details" open={open}>
        <summary>
          <DisclosureIcon />
          {plural(claim.citations.length, "citation")}
        </summary>
        <CitationList citations={claim.citations} links={links} />
      </details>
      {answerable ? (
        <div className="claim-view">
          <span id={viewId} className="small muted">
            Your view
          </span>
          <AnswerButtons labelledBy={viewId} mine={claim.mine?.judgement ?? null} busy={busy} keys={false} onAnswer={answer} />
          {error ? (
            <p role="alert" className="small claim-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** The panel of q₀, q₁ and the time per claim; the caller renders nothing until there is data. */
export function ReviewerAccuracy({ accuracy }: { accuracy: ClaimAccuracy }) {
  return (
    <Panel title="Reviewer accuracy" titleId="study-accuracy-title" className="study-accuracy">
      <ul className="study-accuracy-lines">
        {accuracyLines(accuracy).map((line) => (
          <li key={line.text}>
            <span className="num">{line.text}</span>
            {line.small ? (
              <Badge tone="notice" size="sm">
                small n
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** The Claims tab: disagreements first, then claims with no recount, then agreements; the accuracy panel beside them
 * once it has data. `share`: read-only (no answers, no links out of what is shared). */
export function ClaimsTab({ study, claims, accuracy, share, onChange }: { study: StudyDetail; claims: Claim[]; accuracy: ClaimAccuracy | null; share: boolean; onChange: (c: Claim) => void }) {
  const warning = study.warnings.claims;
  const rows = study.row_warnings?.claims ?? [];
  const sections = claimSections(claims);
  return (
    <div className={accuracy ? "study-claims has-aside" : "study-claims"}>
      <div className="study-claims-main">
        {warning ? (
          <Callout tone={warning.startsWith("study/") ? "danger" : "notice"} role={warning.startsWith("study/") ? "alert" : "status"} title={warning.startsWith("study/") ? "The claims could not be read" : undefined} className="study-callout">
            <span className={warning.startsWith("study/") ? "mono small" : undefined}>{warning}</span>
          </Callout>
        ) : null}
        {rows.length ? (
          <Callout tone="notice" role="status" title="Some claims were read with problems" className="study-callout">
            <ul className="study-row-warnings">
              {rows.map((w, i) => (
                <li key={i} className="mono small">
                  {w}
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {!claims.length && !warning ? <EmptyState icon="info" title="L2 made no claims in this audit." /> : null}
        {sections.map((section) => (
          <Panel key={section.key} flush title={`${SECTION_TITLES[section.key]} (${section.items.length})`} titleId={`claims-${section.key}`}>
            <ol className="claim-list">
              {section.items.map((claim) => (
                <ClaimRow key={claim.idx} claim={claim} slug={study.slug} open={section.key === "disagree"} answerable={!share} links={!share} onChange={onChange} />
              ))}
            </ol>
          </Panel>
        ))}
      </div>
      {accuracy ? (
        <aside className="study-claims-aside" aria-labelledby="study-accuracy-title">
          <ReviewerAccuracy accuracy={accuracy} />
        </aside>
      ) : null}
    </div>
  );
}
