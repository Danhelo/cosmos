// Blind review of an L2 study's claims (spec 12 §12.2, Flow B of docs/specs/12-l2-review-ux.md): the claims the
// person has not answered, in an order seeded per person, each shown with its citations and raw counts only. One
// click or 1, 2 or 3 answers; then L2's verdict, cosmos's recount and people's answers replace the question.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useParams } from "react-router-dom";
import { ApiError, api, type Claim, type ClaimJudgement, type StudyDetail } from "../api";
import { Async } from "../components/States";
import { ButtonLink, Button, EmptyState, Kbd, PageHeader, Panel, useTouch } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { judgementForKey, judgementLabel, peopleLine, recountLine, recountVerdict, seededOrder } from "../lib/claims";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { AnswerButtons, CitationList, ClaimHead, VerdictBadge } from "./study/ClaimParts";

function Reveal({ claim, headingRef }: { claim: Claim; headingRef: RefObject<HTMLHeadingElement> }) {
  const counted = recountLine(claim);
  return (
    <div className="review-reveal">
      <h2 ref={headingRef} tabIndex={-1} className="review-reveal-title">
        How others read it
      </h2>
      <table className="table table-dense review-reveal-table">
        <tbody>
          <tr>
            <th scope="row">You</th>
            <td>{claim.mine ? judgementLabel(claim.mine.judgement) : "–"}</td>
          </tr>
          <tr>
            <th scope="row">L2</th>
            <td>
              {claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : null}
              {claim.reasons?.length ? (
                <ul className="claim-reasons small muted">
                  {claim.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              ) : null}
            </td>
          </tr>
          <tr>
            <th scope="row">cosmos</th>
            <td>
              <span>{recountVerdict(claim)}</span> {counted ? <span className="num small">{counted}</span> : null}
            </td>
          </tr>
          <tr>
            <th scope="row">People</th>
            <td>{peopleLine(claim.people) ?? "No answers yet"}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function announcement(claim: Claim): string {
  const l2 = claim.verdict ? `L2: ${claim.verdict}.` : "";
  return `Recorded. ${l2} ${recountVerdict(claim)}.`.replace(/\s+/g, " ").trim();
}

function Review({ study, claims }: { study: StudyDetail; claims: Claim[] }) {
  const me = useMe();
  const touch = useTouch();
  useEnterProject(study.project);
  // the queue is fixed on arrival: the claims not answered yet, in this person's order
  const queue = useMemo(
    () =>
      seededOrder(
        claims.filter((c) => !c.mine),
        `${me?.login ?? ""}:${study.slug}`,
      ),
    [claims, me?.login, study.slug],
  );
  const [position, setPosition] = useState(0);
  const [answered, setAnswered] = useState<Record<number, Claim>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const shownAt = useRef(performance.now());
  const revealRef = useRef<HTMLHeadingElement>(null);
  const current = queue[position];
  const revealed = current ? answered[current.idx] : undefined;
  const claim = revealed ?? current;

  useEffect(() => {
    shownAt.current = performance.now();
  }, [position]);
  useEffect(() => {
    if (revealed) revealRef.current?.focus();
  }, [revealed]);

  const answer = useCallback(
    async (judgement: ClaimJudgement) => {
      if (!current || busy) return;
      setBusy(true);
      setError(null);
      try {
        const first = answered[current.idx]?.mine?.first;
        const saved = await api.reviewClaim(study.slug, current.idx, {
          judgement,
          // a change after the reveal is not blind: the verdicts were on screen
          blind: first === undefined,
          ms_to_answer: Math.round(performance.now() - shownAt.current),
          ...(first !== undefined ? { revision_of: first } : {}),
        });
        setAnswered((all) => ({ ...all, [current.idx]: saved }));
        setStatus(announcement(saved));
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not save your answer. Press the button again to retry.");
      } finally {
        setBusy(false);
      }
    },
    [answered, busy, current, study.slug],
  );
  const next = useCallback(() => {
    setStatus("");
    setError(null);
    setPosition((p) => p + 1);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const judgement = judgementForKey(event.key);
      if (judgement) {
        event.preventDefault();
        void answer(judgement);
      } else if (event.key === "e" && revealed) {
        event.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, next, revealed]);

  const back = `/studies/${encodeURIComponent(study.slug)}?tab=claims`;
  const header = (title: string) => (
    <PageHeader
      crumbs={[{ label: breakable(study.name), to: back }, { label: "Review blind" }]}
      title={title}
      actions={
        <ButtonLink to={back} size="sm">
          Leave review
        </ButtonLink>
      }
      compact
    />
  );
  if (!claim) {
    return (
      <>
        {header("Review blind")}
        <EmptyState
          icon="check"
          title="You've answered every claim in this study."
          action={
            <ButtonLink to={back} size="sm">
              Back to the study
            </ButtonLink>
          }
        />
        <div role="status" className="sr-only">
          {status}
        </div>
      </>
    );
  }
  const questionId = "review-question";
  return (
    <>
      {header(`Review blind · claim ${position + 1} of ${queue.length}`)}
      <div className="review">
        <Panel title="Claim" titleId="review-claim-title" className="review-claim">
          <ClaimHead claim={claim} as="h2" />
        </Panel>
        <Panel flush title="Citations" titleId="review-citations-title">
          <CitationList citations={claim.citations} links />
        </Panel>
        <div className="review-answer">
          {revealed ? (
            <>
              <Reveal claim={revealed} headingRef={revealRef} />
              <div className="review-next">
                <Button variant="primary" onClick={next}>
                  Next claim {touch ? null : <Kbd>e</Kbd>}
                </Button>
              </div>
              <p id={questionId} className="small muted review-change">
                Change your answer
              </p>
            </>
          ) : (
            <p id={questionId} className="review-question">
              Is the claim supported by its citations?
            </p>
          )}
          <AnswerButtons labelledBy={questionId} mine={revealed?.mine?.judgement ?? null} busy={busy} keys onAnswer={answer} />
          {error ? (
            <p role="alert" className="small claim-error">
              {error}
            </p>
          ) : null}
        </div>
        <div role="status" className="sr-only">
          {status}
        </div>
      </div>
    </>
  );
}

export function StudyReviewPage() {
  const { slug = "" } = useParams();
  const data = useAsync(() => Promise.all([api.study(slug, true), api.claims(slug, true)]), [slug]);
  const notFound = data.error instanceof ApiError && data.error.status === 404;
  useDocumentTitle(notFound ? "Study not found" : `Review blind · ${data.data?.[0].name ?? slug}`);
  if (notFound) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Study not found">No study has this address, or you cannot open its project.</ItemNotFound>
      </div>
    );
  }
  return (
    <div className="page page-reading">
      <Async state={data} rows={6}>
        {([study, claims]) => <Review study={study} claims={claims.items} />}
      </Async>
    </div>
  );
}
