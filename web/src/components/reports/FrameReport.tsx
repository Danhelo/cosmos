// The HTML frame view (docs/specs/16 §2.5): an uploaded page inside cosmos, in a sandboxed frame. The frame's
// `sandbox` and `src` come only from the server's frame URL answer (a cookie-less, token-addressed path with its
// own CSP); nothing of the page is put into the app's own DOM, and the app never listens for its messages. The
// URL is minted when the view mounts and never refreshed: reloading the cosmos page mints a new one.
import { useEffect, useState, type ReactNode } from "react";
import { reportReader, type FrameUrl, type ReportView } from "../../api";
import { useShare } from "../../hooks";
import { formatBytes, timeAgo } from "../../lib/format";
import { usePaletteActions, type PaletteAction } from "../../lib/palette";
import { fileByline, fileName } from "../../lib/reports";
import { breakable } from "../../lib/wrap";
import { ErrorBox } from "../States";
import { Button, buttonClass, PageHeader, type Crumb } from "../ui";

type HtmlView = Extract<ReportView, { kind: "html"; path: string }>;

/** The status label: what the project lets an uploaded page do. */
export function scriptsLabel(scripts: boolean): string {
  return scripts ? "Scripts on · no network" : "Scripts off in this project";
}

/** Opens a URL in a new tab, with no opener and no referrer (the palette's actions). */
function openApart(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Saves a file through a link with `download` (the palette's Download). */
function download(url: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name, rel: "noopener" });
  document.body.append(a);
  a.click();
  a.remove();
}

export function FrameReport({
  run,
  view,
  crumbs,
  overflow,
  settingsHref,
}: {
  run: string;
  view: HtmlView;
  crumbs: Crumb[];
  overflow?: ReactNode;
  /** The project's settings, for its admins (the palette's `Change in settings`). */
  settingsHref?: string;
}) {
  const share = useShare();
  const token = share?.token ?? null;
  const [tick, setTick] = useState(0);
  const [frame, setFrame] = useState<{ url?: FrameUrl; error?: Error }>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    setFrame({});
    setLoaded(false);
    reportReader(token)
      .frameUrl(run, view.path)
      .then(
        (url) => live && setFrame({ url }),
        (error: unknown) => live && setFrame({ error: error instanceof Error ? error : new Error(String(error)) }),
      );
    return () => {
      live = false;
    };
  }, [run, view.path, token, tick]);

  const name = fileName(view.path);
  const url = frame.url;
  const scripts = url ? url.scripts : view.scripts;

  const actions: PaletteAction[] = [
    ...(url ? [{ id: "report.open", label: "Open in a new tab", icon: "external" as const, run: () => openApart(url.url) }] : []),
    { id: "report.download", label: "Download", run: () => download(view.file_url, name) },
    ...(settingsHref ? [{ id: "report.settings", label: "Change in settings", icon: "gear" as const, to: settingsHref }] : []),
  ];
  usePaletteActions(actions);

  return (
    <>
      <PageHeader
        className="report-head"
        crumbs={crumbs}
        title={<span className="mono">{breakable(name)}</span>}
        meta={[`${fileByline(view.author)} · ${timeAgo(view.created_at)} · ${formatBytes(view.size)}`, <span key="scripts" className="report-status">
            {scriptsLabel(scripts)}
          </span>]}
        actions={
          <>
            {url ? (
              <a className={buttonClass()} href={url.url} target="_blank" rel="noopener noreferrer">
                Open in a new tab
              </a>
            ) : (
              <Button disabled>Open in a new tab</Button>
            )}
            {/* a plain link: the file URL is the API's, outside the router (and its share-link basename) */}
            <a className={buttonClass()} href={view.file_url} download={name}>
              Download
            </a>
          </>
        }
        overflow={overflow}
      />
      {frame.error ? (
        <ErrorBox error={frame.error} onRetry={() => setTick((t) => t + 1)} />
      ) : (
        <div className="report-frame-box">
          {url ? (
            <iframe
              key={url.url}
              className="report-frame"
              sandbox={url.scripts ? "allow-scripts" : ""}
              src={url.url}
              title={`${view.path}, uploaded page`}
              referrerPolicy="no-referrer"
              onLoad={() => setLoaded(true)}
            />
          ) : null}
          {!loaded ? <p className="report-frame-loading">Loading the page</p> : null}
        </div>
      )}
    </>
  );
}
