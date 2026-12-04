// Blind review's header in the review layout (spec 17 §2.9): the brand mark (to Home), `Blind review · {study
// name}`, and at the right the progress (`Claim i of N`), one mark per claim and the way out (`Leave`, or `Back
// to the claim` in the run frame). On phones the marks take a second row.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { BrandMark } from "../../components/BrandMark";
import { cx, usePhone } from "../../components/ui";
import { projectPath } from "../../lib/projects";
import { marksShown, progressText, reviewMarks } from "../../lib/review";

export interface ReviewProgress {
  /** Claims in the study. */
  total: number;
  /** Claims the member has answered. */
  done: number;
  /** Whether a claim is on screen (its mark is the current one). */
  current: boolean;
  /** Marks from this index on that turned done in this visit: their fill fades in. */
  freshFrom?: number;
}

export function ReviewHeader({
  project,
  name,
  progress,
  action,
  frame = false,
  pending = false,
}: {
  project: string | null;
  name: string | null;
  progress: ReviewProgress | null;
  action: ReactNode;
  /** The run frame: the bar's ends line up with the transcript's page under it. */
  frame?: boolean;
  /** The progress is still loading: on phones the marks' row is held, one unseen mark tall, so the page under
   * the header stays put when the marks land. */
  pending?: boolean;
}) {
  const phone = usePhone();
  // the run frame has no heading of its own: its title is the page's h1
  const Title = frame ? "h1" : "span";
  const marks = progress && progress.total > 0 && marksShown(progress.total, phone) ? reviewMarks(progress.total, progress.done, progress.current) : null;
  const fresh = progress?.freshFrom ?? Number.POSITIVE_INFINITY;
  const drawn = marks ? (
    <span className="review-marks" aria-hidden="true">
      {marks.map((state, i) => (
        <span key={i} className={cx("review-mark", state === "done" && "review-mark-done", state === "done" && i >= fresh && "arrive-fade", state === "current" && "review-mark-current")} />
      ))}
    </span>
  ) : null;
  return (
    <header className={cx("review-head", frame && "review-head-frame")}>
      <div className="review-head-bar">
        <Link to={project ? projectPath(project) : "/"} className="brand review-brand" aria-label="cosmos home">
          <BrandMark />
        </Link>
        <Title className="review-head-title">
          <span className="review-head-name">Blind review</span>
          {name ? <span className="review-head-study"> · {name}</span> : null}
        </Title>
        <div className="review-head-end">
          {progress && progress.total > 0 ? <span className="review-progress num">{progressText(progress.total, progress.done)}</span> : null}
          {!phone ? drawn : null}
          {action}
        </div>
      </div>
      {phone && drawn ? <div className="review-head-marks">{drawn}</div> : null}
      {phone && pending && !progress ? (
        <div className="review-head-marks" aria-hidden="true">
          <span className="review-marks">
            <span className="review-mark review-mark-held" />
          </span>
        </div>
      ) : null}
    </header>
  );
}
