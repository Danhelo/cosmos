// Blind review's results at the end of a pass (spec 17 §2.9 "Results"): the claims the member has answered,
// grouped as on the Claims tab, each with their answer beside the auditor's verdict, the recount and people's
// answers. Read from `GET …/claims` when the pass ends: every answered claim then comes back in full.
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { api, type Claim } from "../../api";
import { ErrorBox } from "../../components/States";
import { Button, ButtonLink, DisplayText, Skeleton } from "../../components/ui";
import { useAsync } from "../../hooks";
import { claimOutcome, judgementLabel, OUTCOME_TITLES, outcomeGroups, peopleLine, type ClaimOutcome } from "../../lib/claims";
import { VerdictBadge } from "./ClaimParts";

const RECOUNT_WORDS: Record<ClaimOutcome, string> = { holds: "holds", fails: "doesn't hold", none: "not recounted" };

/** The recount cell: its outcome word and, when it counted, the counts. */
function recountCell(claim: Claim): string {
  const r = claim.recount;
  const word = RECOUNT_WORDS[claimOutcome(claim)];
  if (r?.a && r.b) return `${word} · ${r.a.variant} ${r.a.k}/${r.a.n} against ${r.b.variant} ${r.b.k}/${r.b.n}`;
  if (r && r.k !== undefined && r.n !== undefined) return `${word} · ${r.k}/${r.n}`;
  return word;
}

function ResultRow({ slug, claim }: { slug: string; claim: Claim }) {
  return (
    <li>
      <Link to={`/studies/${encodeURIComponent(slug)}?tab=claims&claim=${claim.idx}`} className="review-result">
        <span className="review-result-idx mono">#{claim.idx}</span>
        <span className="review-result-text">{claim.text ? <DisplayText text={claim.text} /> : <span className="review-result-empty">The auditor gave no words for this claim.</span>}</span>
        <span className="review-result-cells">
          <span className="review-result-cell">
            <span className="review-result-label">You</span>
            <span>{claim.mine ? judgementLabel(claim.mine.judgement) : "–"}</span>
          </span>
          <span className="review-result-cell">
            <span className="review-result-label">The auditor</span>
            <span>{claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : "–"}</span>
          </span>
          <span className="review-result-cell">
            <span className="review-result-label">The recount</span>
            <span className="num">{recountCell(claim)}</span>
          </span>
          <span className="review-result-cell">
            <span className="review-result-label">People</span>
            <span className="num">{peopleLine(claim.people) ?? "no answers"}</span>
          </span>
        </span>
      </Link>
    </li>
  );
}

export function ReviewResults({
  slug,
  total,
  done,
  aside,
  heading,
  className,
  onAnswerAside,
}: {
  slug: string;
  total: number;
  /** Claims the member has answered. */
  done: number;
  /** Claims set aside in the pass that ended. */
  aside: number;
  /** `Your answers` and the answered line (off when the page's heading is `Every claim answered`). */
  heading: boolean;
  className?: string;
  onAnswerAside: () => void;
}) {
  const state = useAsync(() => api.claims(slug), [slug]);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (heading) title.current?.focus();
  }, [heading]);
  const mine = state.data?.items.filter((c) => c.mine) ?? [];
  const groups = outcomeGroups(mine);
  const back = `/studies/${encodeURIComponent(slug)}?tab=claims`;
  return (
    <section className={className ? `review-results ${className}` : "review-results"} aria-labelledby={heading ? "review-results-title" : undefined} aria-label={heading ? undefined : "Your answers"}>
      {heading ? (
        <div className="review-results-head">
          <h1 id="review-results-title" ref={title} tabIndex={-1} className="review-results-title">
            Your answers
          </h1>
          <p className="review-results-count mono num">
            {`${done} of ${total} answered`}
            {aside > 0 ? ` · ${aside} set aside` : null}
          </p>
        </div>
      ) : null}
      {state.error ? (
        <ErrorBox error={state.error} onRetry={state.reload} />
      ) : !state.data ? (
        <Skeleton variant="rows" rows={Math.max(1, Math.min(done, 8))} label="Loading your answers" className="review-results-skeleton" />
      ) : (
        groups.map((group) => (
          <section key={group.key} className="review-results-group" aria-labelledby={`review-group-${group.key}`}>
            <h2 id={`review-group-${group.key}`} className={`claims-group-title review-group-${group.key}`}>
              {OUTCOME_TITLES[group.key]} · <span className="num">{group.items.length}</span>
            </h2>
            <ul className="review-result-list">
              {group.items.map((c) => (
                <ResultRow key={c.idx} slug={slug} claim={c} />
              ))}
            </ul>
          </section>
        ))
      )}
      <div className="review-results-actions">
        <ButtonLink to={back} variant="primary">
          Back to the study
        </ButtonLink>
        {aside > 0 ? (
          <Button onClick={onAnswerAside}>
            Answer the {aside} set aside
          </Button>
        ) : null}
      </div>
    </section>
  );
}
