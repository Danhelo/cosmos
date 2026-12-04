// Blind review's run frame (spec 17 §2.11): what a dot, a quote card or a post citation opens. The transcript of
// one sample of the study's experiment runs, read through the review endpoints (`reviewReader`), in spec 18's
// blind frame: no threads, comments, highlights, tags, Details, share or links by sample id. The claim stays in
// the aside with the ways back; there is no answering here. The auditor's own transcript never opens from here.
import { useMemo } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, reviewReader, type ReviewQueue } from "../api";
import { ErrorBox, Loading } from "../components/States";
import { ButtonLink, COLUMNS_QUERY, DisplayText, useMediaQuery } from "../components/ui";
import { ReaderContext, useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { projectName } from "../lib/projects";
import { valueText } from "../lib/review";
import { ItemNotFound } from "./NotFound";
import { TranscriptTab, type BlindFrame } from "./sample/TranscriptTab";
import { ReviewHeader } from "./study/ReviewHeader";

/** The claim's words for the aside: from blind review's claims while unanswered, else from the claims list. */
async function claimWords(slug: string, idx: number | null): Promise<{ queue: ReviewQueue; claim: { idx: number; text: string } | null }> {
  const queue = await api.studyReview(slug);
  if (idx === null) return { queue, claim: null };
  const open = queue.claims.find((c) => c.idx === idx);
  if (open) return { queue, claim: { idx, text: open.text } };
  const all = await api.claims(slug);
  const found = all.items.find((c) => c.idx === idx);
  return { queue, claim: found ? { idx, text: found.text } : null };
}

export function StudyReviewFramePage() {
  const { slug = "", id = "" } = useParams();
  const [params] = useSearchParams();
  const raw = params.get("claim");
  const idx = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  const frame = useAsync(() => api.studyReviewSample(slug, id, idx), [slug, id, idx]);
  const context = useAsync(() => claimWords(slug, idx), [slug, idx]);
  const reader = useMemo(() => reviewReader(slug, id), [slug, id]);
  const wide = useMediaQuery(COLUMNS_QUERY);
  const queue = context.data?.queue;
  const claim = context.data?.claim ?? null;
  const name = queue?.study.name ?? null;
  useEnterProject(queue?.study.project);
  const me = useMe();
  useDocumentTitle("Run", name && queue ? [projectName(me, queue.study.project), name, "Blind review"] : ["Blind review"]);

  const reviewPath = `/studies/${encodeURIComponent(slug)}/review${idx !== null ? `?claim=${idx}` : ""}`;
  const leavePath = `/studies/${encodeURIComponent(slug)}?tab=claims`;
  const back = (
    <ButtonLink to={reviewPath} size="sm" className="review-leave">
      Back to the claim
    </ButtonLink>
  );
  const header = (
    <ReviewHeader
      project={queue?.study.project ?? null}
      name={name}
      progress={queue && queue.total > 0 ? { total: queue.total, done: queue.answered.length, current: queue.claims.length > 0 } : null}
      action={back}
      frame
      pending={!context.data && !context.error}
    />
  );

  const aside = (
    <div className="review-frame-claim">
      {claim ? (
        <>
          <p className="review-frame-idx mono">Claim {claim.idx}</p>
          <p className="review-frame-words">{claim.text ? <DisplayText text={claim.text} /> : <span className="review-words-empty">The auditor gave no words for this claim.</span>}</p>
        </>
      ) : null}
      <div className="review-frame-actions">
        <ButtonLink to={reviewPath} size="sm">
          Back to the claim
        </ButtonLink>
        <ButtonLink to={leavePath} size="sm" variant="ghost">
          Leave
        </ButtonLink>
      </div>
    </div>
  );
  const blind: BlindFrame = { aside };

  if (frame.error instanceof ApiError && frame.error.status === 404) {
    return (
      <>
        {header}
        <div className="page page-reading">
          <ItemNotFound title="Sample not found" />
        </div>
      </>
    );
  }
  const data = frame.data;
  const facts = data?.facts;
  return (
    <>
      {header}
      <div className="page sample-page blind-page review-frame" data-reading="">
        {facts ? (
          <p className="review-frame-facts mono">
            {facts.variant} · epoch {facts.epoch} · {facts.run.name ?? facts.run.slug}
            {facts.value ? ` · ${facts.value.measure} for ${facts.value.target}: ${valueText(facts.value.value)}` : null}
          </p>
        ) : null}
        {frame.error ? (
          <ErrorBox error={frame.error} onRetry={frame.reload} />
        ) : !data || (!context.data && !context.error) ? (
          // the claim's words wait with the sample: drawn after it, they pushed the transcript down
          <Loading rows={8} />
        ) : (
          <ReaderContext.Provider value={reader}>
            {!wide ? aside : null}
            <TranscriptTab key={`${slug}/${id}`} sample={data.sample} blind={blind} />
          </ReaderContext.Provider>
        )}
      </div>
    </>
  );
}
