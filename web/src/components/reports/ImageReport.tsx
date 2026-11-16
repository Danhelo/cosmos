// The image view (docs/specs/16 §2.4): an uploaded image on its paper, centred and never upscaled, its size and
// byline under it. The whole image is one block: it can be selected and commented on as a write-up's blocks are.
// An image with a twin that the write-up does not embed shows as the write-up's figure, the auditor's image first.
// The image loads only from a file URL of this app; its box keeps the stored aspect ratio, so nothing jumps.
import { useState, type MouseEvent } from "react";
import type { ReportView } from "../../api";
import { formatBytes } from "../../lib/format";
import { fileByline, fileName } from "../../lib/reports";
import { isAppPath } from "../../lib/writeup";
import { PrintedTime } from "../Print";
import { buttonClass, cx } from "../ui";
import { FigureTwin } from "./FigureTwin";
import { MarginNotes } from "./MarginNotes";
import { BlockControls, INTERACTIVE, type BlockSelection } from "./WriteupView";

export type ImageView = Extract<ReportView, { kind: "image"; path: string }>;

/** A still box at the image's stored aspect ratio: while it loads, and when it could not be loaded. */
function Placeholder({ width, height }: { width: number; height: number }) {
  return <svg className="report-image-placeholder" viewBox={`0 0 ${Math.max(1, width)} ${Math.max(1, height)}`} width={width} height={height} aria-hidden="true" />;
}

export function ImageReport({ view, selection, canComment, onComment }: { view: ImageView; selection: BlockSelection; canComment: boolean; onComment: (id: string) => void }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const block = view.block;
  const name = fileName(view.path);
  const alt = view.alt ?? name;
  const src = isAppPath(view.file_url) ? view.file_url : null;
  const selected = selection.selected === block.id;
  const select = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest(INTERACTIVE)) return;
    selection.select(block.id);
  };
  const withThreads = { ...block, threads: view.threads };

  return (
    <div className="report-image-view" data-reading="">
      <div id={`b-${block.id}`} tabIndex={-1} className={cx("writeup-row", "writeup-row-image", selected && "writeup-selected")} onClick={select}>
        <div className="writeup-block">
          {view.twin ? (
            <FigureTwin twin={view.twin} image={src ? { path: view.path, url: "", file_url: src, width: view.width, height: view.height, alt } : null} caption={alt} first="image" />
          ) : (
            <figure className="report-image">
              <div className="report-image-paper">
                {src && state !== "failed" ? (
                  <img
                    key={attempt}
                    className={cx(state === "loading" && "is-loading")}
                    src={src}
                    alt={alt}
                    width={view.width}
                    height={view.height}
                    onLoad={() => setState("loaded")}
                    onError={() => setState("failed")}
                  />
                ) : (
                  <Placeholder width={view.width} height={view.height} />
                )}
              </div>
              {!src || state === "failed" ? (
                <p className="report-image-failed">
                  This image could not be loaded
                  {src ? (
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => {
                        setState("loading");
                        setAttempt((n) => n + 1);
                      }}
                    >
                      Retry
                    </button>
                  ) : null}
                </p>
              ) : null}
              <figcaption className="report-image-caption">
                <span className="report-image-facts mono">
                  {view.width} × {view.height} · {formatBytes(view.size)}
                </span>
                <span className="report-image-byline">
                  {fileByline(view.author)} · <PrintedTime at={view.created_at} />
                </span>
              </figcaption>
            </figure>
          )}
        </div>
        <div className={cx("writeup-margin", view.twin && "writeup-margin-figure")}>
          <BlockControls id={block.id} canComment={canComment} onComment={() => onComment(block.id)} />
          <MarginNotes block={withThreads} onSelect={() => selection.select(block.id)} />
        </div>
      </div>
      {src ? (
        // the one action, under the byline: the API's file URL, outside the router (and a share link's basename)
        <p className="report-image-actions">
          <span className="report-image-action">
            <a className={buttonClass()} href={src} download={name}>
              Download
            </a>
          </span>
        </p>
      ) : null}
    </div>
  );
}
