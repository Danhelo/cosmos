// Blind review of a study's claims (spec 17 §2.9): a page in the review layout, one claim at a time, its evidence
// shaped by its kind (§2.10), no verdict, no recount outcome and nobody's answer until a pass ends. One click or
// 1, 2 or 3 answers and the next claim cross-fades in; e (or Set aside on touch screens) sets a claim aside for
// a second pass. The results come once, at the end of each pass. The server decides whether an answer is blind.
// Opened before blind review started (a new tab, a typed address), the page starts it itself.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, type ClaimJudgement, type ReviewQueue } from "../api";
import { useShortcuts } from "../components/Shortcuts";
import { ErrorBox } from "../components/States";
import { Button, ButtonLink, cx, DisplayText, EmptyState, Icon, Kbd, Skeleton, useArrival, useTouch } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { queueStartingBlind, START_FAILED, StartFailed } from "../lib/blind";
import { JUDGEMENTS, judgementLabel } from "../lib/claims";
import { projectName } from "../lib/projects";
import { answered, firstPass, keptAside, nextPass, passEnded, progressText, setAside, type PassState } from "../lib/review";
import { ItemNotFound } from "./NotFound";
import { KindLine } from "./study/ClaimParts";
import { Evidence } from "./study/Evidence";
import { ReviewHeader, type ReviewProgress } from "./study/ReviewHeader";
import { ReviewResults } from "./study/ReviewResults";

/** A heading over this many characters drops a size (spec 17 §2). */
const LONG_WORDS = 160;

// The set-aside list and the time each claim was first shown, per study, for this browser session. The page works
// without them (private windows, storage turned off).
const asideKey = (slug: string) => `cosmos.review.${slug}.aside`;
const shownKey = (slug: string) => `cosmos.review.${slug}.shown`;
const shownInMemory = new Map<string, Record<string, number>>();

function readSession<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeSession(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // the page keeps working without it
  }
}

function shownTimes(slug: string): Record<string, number> {
  const stored = readSession<Record<string, number> | null>(shownKey(slug), null);
  return stored ?? shownInMemory.get(slug) ?? {};
}

/** When claim `idx` was first shown in this visit (kept across a run opened from it); recorded now if never. */
function markShown(slug: string, idx: number): void {
  const times = shownTimes(slug);
  if (times[idx] !== undefined) return;
  const next = { ...times, [idx]: Date.now() };
  shownInMemory.set(slug, next);
  writeSession(shownKey(slug), next);
}

/** How long ago claim `idx` was first shown, in ms. */
function shownFor(slug: string, idx: number): number | undefined {
  const at = shownTimes(slug)[idx];
  return at === undefined ? undefined : Math.max(0, Date.now() - at);
}

/** Forget when claim `idx` was shown (it is answered). */
function forgetShown(slug: string, idx: number): void {
  const { [idx]: _answered, ...rest } = shownTimes(slug);
  shownInMemory.set(slug, rest);
  writeSession(shownKey(slug), rest);
}

/** The caller's queue, blind review started first when the page was opened before it (`queueStartingBlind`),
 * unless the page was left before its first read came back (`wanted`). */
function loadQueue(slug: string, wanted: () => boolean): Promise<ReviewQueue> {
  return queueStartingBlind(slug, { read: api.studyReview, start: api.startBlind, wanted });
}

export function StudyReviewPage() {
  const { slug = "" } = useParams();
  // whether this page is still the one on screen: false once it is left, or shows another study
  const here = useRef<string | null>(null);
  useEffect(() => {
    here.current = slug;
    return () => {
      here.current = null;
    };
  }, [slug]);
  const state = useAsync(() => loadQueue(slug, () => here.current === slug), [slug]);
  const notFound = state.error instanceof ApiError && state.error.status === 404;
  const queue = state.data;
  useEnterProject(queue?.study.project);
  if (notFound) return <NotFoundPage />;
  if (queue && !state.error) return <Review key={slug} queue={queue} />;
  return <Waiting slug={slug} error={state.error} onRetry={state.reload} />;
}

function NotFoundPage() {
  useDocumentTitle("Study not found");
  return (
    <div className="page page-reading">
      <ItemNotFound title="Study not found">No study has this address, or you cannot open its project.</ItemNotFound>
    </div>
  );
}

function LeaveLink({ slug }: { slug: string }) {
  return (
    <ButtonLink to={`/studies/${encodeURIComponent(slug)}?tab=claims`} size="sm" className="review-leave">
      Leave
    </ButtonLink>
  );
}

/** Loading (still shapes of the kind line, the words and the evidence) or an error with Retry, under the header. */
function Waiting({ slug, error, onRetry }: { slug: string; error: Error | undefined; onRetry: () => void }) {
  useDocumentTitle("Blind review");
  return (
    <>
      <ReviewHeader project={null} name={null} progress={null} action={<LeaveLink slug={slug} />} />
      <div className="review" data-reading="">
        {error ? (
          <ErrorBox error={error} onRetry={onRetry} title={error instanceof StartFailed ? START_FAILED : undefined} />
        ) : (
          <div className="review-claim review-claim-loading">
            <Skeleton variant="text" rows={3} label="Loading the claim" className="review-skeleton-words" />
            <Skeleton variant="card" rows={1} label="Loading the evidence" className="review-skeleton-evidence" />
          </div>
        )}
      </div>
    </>
  );
}

function Review({ queue }: { queue: ReviewQueue }) {
  const { slug, name, project } = queue.study;
  const [params] = useSearchParams();
  const me = useMe();
  const touch = useTouch();
  const total = queue.total;
  const byIdx = useMemo(() => new Map(queue.claims.map((c) => [c.idx, c])), [queue.claims]);
  const initialDone = queue.answered.length;
  // the claims set aside on an earlier visit in this browser session
  const [earlier, setEarlier] = useState<number[]>(() => {
    const stored = readSession<unknown>(asideKey(slug), []);
    return Array.isArray(stored) ? stored.filter((x): x is number => typeof x === "number") : [];
  });
  const [pass, setPass] = useState<PassState>(() => {
    const param = params.get("claim");
    return firstPass(
      queue.claims.map((c) => c.idx),
      `${me?.login ?? ""}:${slug}`,
      earlier,
      param !== null && /^\d+$/.test(param) ? Number(param) : null,
    );
  });
  const [done, setDone] = useState(initialDone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // the claim on its way out, and the pass to show once it has faded
  const [leaving, setLeaving] = useState<PassState | null>(null);
  const [moved, setMoved] = useState(false);
  const claimRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const arrival = useArrival(true, slug);

  const currentIdx = pass.queue[0];
  const claim = currentIdx === undefined ? undefined : byIdx.get(currentIdx);
  const ended = passEnded(pass) && !leaving;
  const nothingLeft = queue.claims.length === 0;
  useDocumentTitle(ended && !nothingLeft && total > 0 ? "Your answers" : "Blind review", [projectName(me, project), name]);

  useEffect(() => writeSession(asideKey(slug), keptAside(earlier, pass)), [slug, earlier, pass]);
  useEffect(() => {
    if (currentIdx !== undefined) markShown(slug, currentIdx);
  }, [slug, currentIdx]);
  // after an answer or a set aside, the next claim's words take focus
  useEffect(() => {
    if (moved && currentIdx !== undefined && !leaving) headingRef.current?.focus();
  }, [moved, currentIdx, leaving]);
  // the first claim takes focus on arrival
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  const commit = useCallback(() => {
    const next = leavingRef.current;
    if (!next) return;
    leavingRef.current = null;
    setPass(next);
    setMoved(true);
    setLeaving(null);
    setBusy(false);
  }, []);
  // the old claim fades out (.leave), then the next one comes; at once when nothing animates (reduced motion)
  useLayoutEffect(() => {
    if (!leaving) return;
    const el = claimRef.current;
    if (!el || typeof el.getAnimations !== "function" || el.getAnimations().length === 0) commit();
  }, [leaving, commit]);

  const answer = useCallback(
    async (judgement: ClaimJudgement) => {
      if (currentIdx === undefined || busy || leaving) return;
      setBusy(true);
      setError(null);
      const ms = shownFor(slug, currentIdx);
      try {
        await api.reviewClaim(slug, currentIdx, { judgement, blind: true, ...(ms !== undefined ? { ms_to_answer: ms } : {}) });
      } catch {
        setError("Couldn't save your answer. Press it again to try again.");
        setBusy(false);
        return;
      }
      forgetShown(slug, currentIdx);
      const now = done + 1;
      setDone(now);
      setStatus(`Recorded: ${judgementLabel(judgement)}. ${progressText(total, now)}.`);
      setLeaving(answered(pass));
    },
    [currentIdx, busy, leaving, slug, done, total, pass],
  );

  const aside = useCallback(() => {
    if (currentIdx === undefined || busy || leaving) return;
    setError(null);
    setBusy(true);
    setStatus(`Set aside. ${progressText(total, done)}.`);
    setLeaving(setAside(pass));
  }, [currentIdx, busy, leaving, total, done, pass]);

  const again = useCallback(() => {
    setEarlier([]);
    setPass((p) => nextPass(p));
    setMoved(true);
    setStatus("");
  }, []);

  useShortcuts(
    {
      "tab.1": () => void answer(JUDGEMENTS[0]!),
      "tab.2": () => void answer(JUDGEMENTS[1]!),
      "tab.3": () => void answer(JUDGEMENTS[2]!),
      "sample.next": aside,
    },
    claim !== undefined,
  );

  const progress: ReviewProgress = { total, done, current: claim !== undefined && !ended, freshFrom: initialDone };
  const header = <ReviewHeader project={project} name={name} progress={total > 0 ? progress : null} action={<LeaveLink slug={slug} />} />;
  const back = `/studies/${encodeURIComponent(slug)}?tab=claims`;

  if (total === 0) {
    return (
      <>
        {header}
        <div className={cx("review", arrival)} data-reading="">
          <EmptyState
            drawing="first"
            title="No claims in this audit"
            heading="h1"
            action={
              <ButtonLink to={back} size="sm">
                Back to the study
              </ButtonLink>
            }
          />
        </div>
      </>
    );
  }

  if (nothingLeft) {
    return (
      <>
        {header}
        <div className={cx("review", arrival)} data-reading="">
          <EmptyState drawing="done" title="Every claim answered" heading="h1" />
          <ReviewResults slug={slug} total={total} done={done} aside={0} heading={false} onAnswerAside={again} />
        </div>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="review" data-reading="">
        {ended ? (
          <ReviewResults slug={slug} total={total} done={done} aside={pass.aside.length} heading className="arrive" onAnswerAside={again} />
        ) : claim ? (
          <section
            key={claim.idx}
            ref={claimRef}
            className={cx("review-claim", leaving ? "leave" : moved ? "arrive-fade" : arrival)}
            aria-labelledby="review-claim-words"
            onAnimationEnd={(e) => {
              if (leaving && e.target === e.currentTarget) commit();
            }}
          >
            <div className="review-claim-head">
              <KindLine claim={claim} lead="The auditor's claim · " className="review-kind" />
              <h1 id="review-claim-words" ref={headingRef} tabIndex={-1} className={cx("review-words", claim.text.length > LONG_WORDS && "review-words-long")}>
                {claim.text ? <DisplayText text={claim.text} /> : <span className="review-words-empty">The auditor gave no words for this claim.</span>}
              </h1>
            </div>
            <Evidence slug={slug} claim={claim} />
            <div className="review-ask">
              <p id="review-ask-question" className="review-ask-question">
                Is the claim supported?
              </p>
              <div className="review-answers" role="group" aria-labelledby="review-ask-question">
                {JUDGEMENTS.map((j, i) => (
                  <Button key={j} variant="secondary" className="review-choice" disabled={busy} keepFocus onClick={() => void answer(j)} aria-keyshortcuts={String(i + 1)}>
                    {judgementLabel(j)}
                    {touch ? null : <Kbd className="review-kbd">{String(i + 1)}</Kbd>}
                  </Button>
                ))}
              </div>
              {error ? (
                <p role="alert" className="error-text review-error">
                  {error}
                </p>
              ) : null}
            </div>
            <div className={cx("review-lock", queue.seen && "review-lock-seen")}>
              <Icon name="lock" className="review-lock-icon" />
              <p className="review-lock-text">
                {queue.seen
                  ? "You have seen the verdicts of this study. Answers here do not count as blind."
                  : "The auditor's verdict, the recount and your teammates' answers appear after you answer. Agents stay out of blind review."}
              </p>
              {touch ? (
                <Button variant="ghost" size="sm" className="review-set-aside" disabled={busy} keepFocus onClick={aside}>
                  Set aside
                </Button>
              ) : (
                <span className="review-lock-hint">
                  <Kbd>e</Kbd> to set aside
                </span>
              )}
            </div>
          </section>
        ) : null}
        <div role="status" className="sr-only">
          {status}
        </div>
      </div>
    </>
  );
}
