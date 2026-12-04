// The HTML frame view (docs/specs/16 §2.5): an uploaded page inside cosmos, in a sandboxed frame. The frame's
// `sandbox` and `src` come only from the server's frame URL answer (a cookie-less, token-addressed path with its
// own CSP); nothing of the page is put into the app's own DOM, and the app never listens for its messages. The
// URL is minted when the view mounts and never refreshed: reloading the cosmos page mints a new one. A page that
// brings no styles of its own (`reader`) is asked for in the theme the app shows (`?theme=`), so the server dresses
// it in the reader style and the frame sits on the surface instead of white paper; a theme change reloads it.
import { useEffect, useState, type ReactNode } from "react";
import { reportReader, type FrameUrl, type ReportView } from "../../api";
import { useShare } from "../../hooks";
import { veiledAnswer } from "../../lib/blind";
import { formatBytes } from "../../lib/format";
import { usePaletteActions, type PaletteAction } from "../../lib/palette";
import { fileByline, fileName, frameSrc } from "../../lib/reports";
import { resolvedTheme, watchTheme, type ResolvedTheme } from "../../lib/theme";
import { breakable } from "../../lib/wrap";
import { isAppPath } from "../../lib/writeup";
import { PrintedTime } from "../Print";
import { ErrorBox } from "../States";
import { Button, buttonClass, PageHeader, type Crumb } from "../ui";

type HtmlView = Extract<ReportView, { kind: "html"; path: string }>;

/** The status label: what the project lets an uploaded page do. */
export function scriptsLabel(scripts: boolean): string {
  return scripts ? "Interactive: its scripts run, with no network access" : "Static: scripts are off in this project";
}

/** Whether the frame left the uploaded page: a page loads once, so a second load of the same frame is the page
 * (a link, a form or its script) taking the frame somewhere else, or reloading it. */
export function navigatedAway(loads: number): boolean {
  return loads > 1;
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
  aside,
  settingsHref,
  onVeiled,
}: {
  run: string;
  view: HtmlView;
  crumbs: Crumb[];
  overflow?: ReactNode;
  /** The header's end (reading mode's toggle). */
  aside?: ReactNode;
  /** The project's settings, for its admins (the palette's `Change in settings`). */
  settingsHref?: string;
  /** The frame answered "veiled" though the page read this view as shown (`veiledAnswer`): the page reads the view
   * again and draws its veil. */
  onVeiled?: () => void;
}) {
  const share = useShare();
  const token = share?.token ?? null;
  const [tick, setTick] = useState(0);
  const [frame, setFrame] = useState<{ url?: FrameUrl; error?: Error }>({});
  const [loaded, setLoaded] = useState(false);
  // the frame's loads since its src was set, and a count that loads the page again (Reload)
  const [loads, setLoads] = useState(0);
  const [reloads, setReloads] = useState(0);
  const [theme, setTheme] = useState<ResolvedTheme>(resolvedTheme);
  useEffect(() => watchTheme(setTheme), []);

  useEffect(() => {
    let live = true;
    setFrame({});
    setLoaded(false);
    reportReader(token)
      .frameUrl(run, view.path)
      .then(
        // only a frame of this app loads
        (url) => live && setFrame(isAppPath(url.url) ? { url } : { error: new Error("Not found") }),
        (error: unknown) => live && setFrame({ error: error instanceof Error ? error : new Error(String(error)) }),
      );
    return () => {
      live = false;
    };
  }, [run, view.path, token, tick]);

  // blind review began after the page read this view (spec 17 §2.4): asked once of each view, and the frame's box
  // waits meanwhile. A view that comes back still shown, its frame still veiled, shows the error after all
  const late = !!onVeiled && veiledAnswer(frame.error);
  const [askedOf, setAskedOf] = useState<HtmlView | null>(null);
  useEffect(() => {
    if (!late || askedOf !== null) return;
    setAskedOf(view);
    onVeiled?.();
  }, [late, askedOf, view, onVeiled]);
  const waiting = late && (askedOf === null || askedOf === view);

  const name = fileName(view.path);
  const url = frame.url;
  const src = url ? frameSrc(url, theme) : null;
  // a theme change loads the page again: the box waits for it as it did at first
  useEffect(() => {
    setLoaded(false);
    setLoads(0);
  }, [src, reloads]);
  const scripts = url ? url.scripts : view.scripts;
  const fileUrl = isAppPath(view.file_url) ? view.file_url : null;

  const actions: PaletteAction[] = [
    ...(src ? [{ id: "report.open", label: "Open in a new tab", icon: "external" as const, run: () => openApart(src) }] : []),
    ...(fileUrl ? [{ id: "report.download", label: "Download", run: () => download(fileUrl, name) }] : []),
    ...(settingsHref ? [{ id: "report.settings", label: "Change in settings", icon: "gear" as const, to: settingsHref }] : []),
  ];
  usePaletteActions(actions);

  return (
    <>
      <PageHeader
        className="report-head"
        crumbs={crumbs}
        title={<span className="mono">{breakable(name)}</span>}
        meta={[
          <>
            {fileByline(view.author)} · <PrintedTime at={view.created_at} /> · {formatBytes(view.size)}
          </>,
          <span key="scripts" className="report-status">
            {scriptsLabel(scripts)}
          </span>,
        ]}
        actions={
          <>
            {src ? (
              <a className={buttonClass()} href={src} target="_blank" rel="noopener noreferrer">
                Open in a new tab
              </a>
            ) : (
              <Button disabled>Open in a new tab</Button>
            )}
            {/* a plain link: the file URL is the API's, outside the router (and its share-link basename) */}
            {fileUrl ? (
              <a className={buttonClass()} href={fileUrl} download={name}>
                Download
              </a>
            ) : null}
          </>
        }
        overflow={overflow}
        aside={aside}
      />
      <p className="print-only report-frame-print">Uploaded page not printed</p>
      {frame.error && !waiting ? (
        <ErrorBox error={frame.error} onRetry={() => setTick((t) => t + 1)} />
      ) : (
        <div className={url?.reader ? "report-frame-box report-frame-reader" : "report-frame-box"}>
          {url && src && navigatedAway(loads) ? (
            <div className="report-frame-away" role="status">
              <span>This report left its page: a link or its script took the frame elsewhere.</span>
              <Button size="sm" onClick={() => setReloads((n) => n + 1)}>
                Reload the report
              </Button>
            </div>
          ) : null}
          {url && src ? (
            <iframe
              key={`${src}#${reloads}`}
              className="report-frame"
              sandbox={url.scripts ? "allow-scripts" : ""}
              src={src}
              title={`${view.path}, uploaded page`}
              referrerPolicy="no-referrer"
              onLoad={() => {
                setLoaded(true);
                setLoads((n) => n + 1);
              }}
            />
          ) : null}
          {!loaded ? <p className="report-frame-loading">Loading the page</p> : null}
        </div>
      )}
    </>
  );
}
