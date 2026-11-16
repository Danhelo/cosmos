// The study's Write-up tab (docs/specs/16 §2.3, spec 17 §2.4): the auditor's write-up with its rail (the shelf in
// list density and the selected block's thread), or, when the audit has reports but no write-up, the shelf in
// cards density as the whole body. While `veiled` (a member reviewing the study blind) it renders nothing and
// fetches nothing: spec 17's study page draws the veil in its place. A write-up that answers "veiled" to a page
// that read the study as shown tells the page (`onVeiled`), which draws the veil. The study page registers the
// side panel.
import { useEffect } from "react";
import { ApiError, reportReader, type ReportDoc } from "../../api";
import { useAsync, useCurrentProject, useMe, useShare } from "../../hooks";
import { veiledAnswer } from "../../lib/blind";
import { hasRole, roleIn } from "../../lib/projects";
import { shelfHeading } from "../../lib/reports";
import { usePanelState } from "../../lib/sidePanel";
import { PrintSource, usePrintAction } from "../Print";
import { useRailShowing } from "../ReadingMode";
import { ErrorBox } from "../States";
import { openThread } from "../threads/store";
import { cx, Skeleton, useArrival } from "../ui";
import { BlockThread, blockTarget } from "./BlockThread";
import { useDocOutline } from "./DocOutline";
import { ReportRail } from "./ReportRail";
import { ReportsShelf, useReportsShelf } from "./ReportsShelf";
import { useBlockSelection, WriteupView } from "./WriteupView";

export function StudyWriteup({ slug, veiled, onVeiled }: { slug: string; veiled: boolean; share?: boolean; /** The write-up answered "veiled" though the page read the study as shown (`veiledAnswer`). */ onVeiled?: () => void }) {
  if (veiled) return null;
  return <Shown key={slug} slug={slug} onVeiled={onVeiled} />;
}

/** Still shapes of the byline and four paragraphs while the write-up loads. */
export function WriteupLoading() {
  return (
    <div className="writeup-loading">
      <Skeleton variant="text" rows={1} className="writeup-loading-byline" />
      <Skeleton variant="text" rows={4} label="Loading the write-up" />
    </div>
  );
}

function Shown({ slug, onVeiled }: { slug: string; onVeiled?: () => void }) {
  const share = useShare();
  const token = share?.token ?? null;
  const me = useMe();
  const project = useCurrentProject().slug;
  const panel = usePanelState();
  const doc = useAsync<ReportDoc | null>(
    () =>
      reportReader(token)
        .studyWriteup(slug)
        .catch((error: unknown) => {
          // no write-up: the shelf in cards density is the body
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        }),
    [slug, token],
  );
  const shelf = useReportsShelf({ study: slug });
  const selection = useBlockSelection();
  const arrive = useArrival(doc.data !== undefined, slug);
  const studyRoute = `/studies/${encodeURIComponent(slug)}?tab=writeup`;
  const canComment = !share && !!me;
  const canAdd = !share && hasRole(roleIn(me, project), "uploader");
  const addHref = `/pages/new?study=${encodeURIComponent(slug)}`;
  const railShowing = useRailShowing();
  // the outline: first in the rail where the rail sits beside the text, else a fold at the top of the article
  const outline = useDocOutline(doc.data ?? null);
  usePrintAction(!!doc.data);

  // blind review began after the page read the study: the page shows the veil in this place, not an error
  const late = !!onVeiled && veiledAnswer(doc.error);
  useEffect(() => {
    if (late) onVeiled?.();
  }, [late, onVeiled]);
  if (doc.error && !late) return <ErrorBox error={doc.error} onRetry={doc.reload} />;
  if (doc.data === undefined) {
    return (
      <div className="writeup-layout">
        <div className="writeup-main">
          <WriteupLoading />
        </div>
        {panel.open ? null : (
          <ReportRail className="writeup-rail">
            <ReportsShelf items={undefined} density="list" heading={shelfHeading("study")} />
          </ReportRail>
        )}
      </div>
    );
  }

  if (doc.data === null) {
    return (
      <div className={cx("writeup-reports", arrive)}>
        <ReportsShelf items={shelf === undefined ? undefined : (shelf?.items ?? null)} total={shelf?.total} density="cards" heading={shelfHeading("study")} canAdd={canAdd} addHref={addHref} />
      </div>
    );
  }

  const d = doc.data;
  const block = selection.selected ? d.blocks.find((b) => b.id === selection.selected && b.part === "body") : undefined;
  const thread = block && (canComment || share) ? <BlockThread key={block.id} docKey={d.key} anchor={block.id} kind={block.kind} compose={selection.compose} /> : null;
  return (
    <div className="writeup-layout">
      <div className={cx("writeup-main", arrive)}>
        <WriteupView
          doc={d}
          selection={selection}
          canComment={canComment}
          railShowing={railShowing}
          onCommentAway={(id) => openThread({ ...blockTarget(d.key, id), compose: true })}
          onThreadAway={share ? undefined : (id) => openThread(blockTarget(d.key, id))}
          outline={outline.fold}
        />
        <PrintSource />
      </div>
      {panel.open ? null : (
        <ReportRail className="writeup-rail" resizable>
          {outline.rail}
          <ReportsShelf items={shelf === undefined ? undefined : (shelf?.items ?? null)} total={shelf?.total} density="list" heading={shelfHeading("study")} current={studyRoute} canAdd={canAdd} addHref={addHref} />
          {thread}
        </ReportRail>
      )}
    </div>
  );
}
