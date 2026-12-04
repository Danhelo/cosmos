// Reports (docs/specs/16): where a run file opens, the shelf's labels and thumbnails, the reason a figure is not
// drawn from the logs, the write-up's checks line and a report's byline. Pure: the server sends the same labels,
// and the mock builds its answers with these.
import type { FigureTwin, FrameUrl, PageDoc, ReportAuthor, ReportDoc, ReportItem, Role, RunFile } from "../api";
import { plural } from "./format";
import { hasRole } from "./projects";
import type { ResolvedTheme } from "./theme";

const REPORT_KINDS: ReadonlySet<RunFile["kind"]> = new Set(["report", "image", "markdown"]);

/** A run file's path in a route, each segment encoded (`/` kept). */
function routePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Whether a path is one a run file can have (the server's rule for an upload): no empty, `.` or `..` segment
 * and no backslash. A report view takes its path from the address, where `..%2F` reaches the route as `../`:
 * a browser would resolve such a read to another API path, so no path of this kind is ever asked for. */
export function isFilePath(path: string): boolean {
  return !path.includes("\\") && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Whether a run's or a study's slug from the address names one: no slash, backslash, `.` or `..`, NUL or
 * whitespace. Each would leave its path segment once encoded, or be resolved away by the browser (`..%2F` and
 * `.` reach a route as themselves), so a read with such a slug is never sent. */
export function isSlug(slug: string): boolean {
  return slug !== "" && slug !== "." && slug !== ".." && !/[/\\\0\s]/.test(slug);
}

/** Where a run file opens in the app: its report view for an HTML page, an image or a Markdown file, else null
 * (the raw file link stays). The view redirects a study's write-up and its images to the study (§2.2). */
export function reportHref(run: string, file: Pick<RunFile, "path" | "kind">): string | null {
  if (!REPORT_KINDS.has(file.kind)) return null;
  return `/runs/${encodeURIComponent(run)}/reports/${routePath(file.path)}`;
}

/** The run route of a file path (`/runs/{slug}/reports/{path}`), any kind. */
export function reportRoute(run: string, path: string): string {
  return `/runs/${encodeURIComponent(run)}/reports/${routePath(path)}`;
}

/** The parts of a shelf item its label is made from. */
export type LabelFacts = Pick<ReportItem, "kind" | "author" | "counts" | "figure" | "veiled">;

/** `{f} figures, {t} tables` with a part that is 0 left out; both 0: `text`. */
function countsWords(counts: ReportItem["counts"]): string {
  const parts = [counts?.figures ? plural(counts.figures, "figure") : "", counts?.tables ? plural(counts.tables, "table") : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "text";
}

/** Who made it, as the shelf's label starts: `by the auditor` or `uploaded`; a page's author's name. */
export function authorName(author: ReportAuthor): string {
  switch (author.kind) {
    case "auditor":
    case "harness":
      return "the auditor";
    case "agent":
      return author.display_name;
    case "user":
      return author.login;
    case "uploader":
      return author.login ?? "uploaded";
  }
}

const BY_AUDITOR = (author: ReportAuthor) => author.kind === "auditor" || author.kind === "harness";

/** The one label of a shelf item (spec 16 §2.1), the same in both densities. A veiled item shows kind and
 * author only: the write-up's counts and a figure's twin are not known then. */
export function shelfLabel(item: LabelFacts): string {
  const auditor = BY_AUDITOR(item.author);
  switch (item.kind) {
    case "writeup":
      return `by the auditor · ${item.veiled ? "text" : countsWords(item.counts)}`;
    case "markdown":
      return auditor ? "by the auditor · text" : "uploaded · text";
    case "image":
      if (!auditor) return "uploaded · image";
      return !item.veiled && item.figure?.twin ? "by the auditor · figure" : "by the auditor · image";
    case "html":
      return "uploaded · page";
    case "page":
      return `${authorName(item.author)} · page`;
  }
}

/** The shelf heading: a study's shelf is its audit's. */
export function shelfHeading(of: "run" | "study"): string {
  return of === "study" ? "Made by this audit" : "Made by this run";
}

/** A card's thumbnail: the text glyph, the figure glyph, the image itself, or the window glyph. A veiled image
 * is never shown; an image with a twin is always the glyph (it never draws counted rates). */
export type Thumb = "text" | "figure" | "image" | "window";

export function shelfThumb(item: Pick<ReportItem, "kind" | "figure" | "veiled" | "file_url">): Thumb {
  switch (item.kind) {
    case "image":
      return item.veiled || item.figure?.twin || !item.file_url ? "figure" : "image";
    case "html":
      return "window";
    default:
      return "text";
  }
}

/** Whether the title is a name set in mono (a file name or a path), or words (the write-up, a heading, a page's
 * title). */
export function monoTitle(item: Pick<ReportItem, "kind" | "title" | "path">): boolean {
  if (item.kind === "writeup" || item.kind === "page") return false;
  if (item.kind === "markdown") return item.title === item.path;
  return true;
}

/** What a shelf shows: the first `limit` items, and `All {n}` when there are more (or the server held some back). */
export function shelfCut<T>(items: T[], total: number, limit?: number): { shown: T[]; more: number | null } {
  const shown = limit === undefined ? items : items.slice(0, limit);
  const all = Math.max(total, items.length);
  return { shown, more: all > shown.length ? all : null };
}

/** The label under `Not drawn from the logs` for a figure cosmos cannot count (spec 16 §2.3); also the Claims
 * tab's for the same reasons. */
export function figureReasonLabel(reason: NonNullable<FigureTwin["reason"]>): string {
  switch (reason.code) {
    case "rounds":
      return `Rounds 1–${reason.rounds ?? "?"} only`;
    case "adoption":
      return `No adoption rule for ${reason.target ?? "the target"}`;
    case "counts":
      return "No per-agent counts";
    case "scorer":
      return `Scorer ${reason.scorer ?? "?"} has no k of n`;
    case "no_runs":
      return `No runs of ${reason.variant ?? "the variant"}`;
  }
}

/** `, 1 differs` or `, {d} differ` when d > 0. */
function differ(d: number): string {
  return d > 0 ? `, ${d} ${d === 1 ? "differs" : "differ"}` : "";
}

/** The byline's checks line (spec 16 §2.3): `Checked against the logs: ` and the parts that apply, or the runs
 * still parsing; null when nothing was checked. */
export function checksLine(doc: Pick<ReportDoc, "summary" | "pending">): string | null {
  if (doc.pending > 0) return `${plural(doc.pending, "run")} still parsing`;
  const { numbers, quotes, figures } = doc.summary;
  const parts = [
    numbers.checked > 0 ? `${plural(numbers.checked, "number")}${differ(numbers.differ)}` : "",
    quotes.checked > 0 ? `${plural(quotes.checked, "quote")}${quotes.missing > 0 ? `, ${quotes.missing} not found` : ""}` : "",
    figures.twins > 0 ? `${plural(figures.twins, "figure")}${differ(figures.differ)}` : "",
  ].filter(Boolean);
  return parts.length ? `Checked against the logs: ${parts.join(" · ")}` : null;
}

/** Who a file view names in its byline: `Uploaded by {login}`, or `by the auditor` for an audit run's files. */
export function fileByline(author: ReportAuthor): string {
  if (BY_AUDITOR(author)) return "by the auditor";
  if (author.kind === "uploader") return author.login ? `Uploaded by ${author.login}` : "Uploaded";
  return `by ${authorName(author)}`;
}

/** The last segment of a path: what a file's view is titled. */
export function fileName(path: string): string {
  return path.split("/").pop() || path;
}

/** Where a run file's view stands, from its two reads: the report view and the run. An error is its HTTP
 * status (0 for one that is not an API answer), null for none. A share link of a study's experiment run
 * reaches the current audit run's reports but not the audit run itself (spec 16 §7): the run's 404 then waits
 * for the view, and a view of a study's document needs nothing of the run (`runless`). */
export type FileState = "not-found" | "redirect" | "error" | "loading" | "ready" | "runless";

export function fileState({
  shared,
  view,
  run,
}: {
  shared: boolean;
  view: { ready: boolean; study: boolean; redirect: boolean; error: number | null };
  run: { ready: boolean; error: number | null };
}): FileState {
  const runGone = run.error === 404;
  const runless = shared && runGone && view.ready && view.study;
  const waiting = shared && runGone && !view.ready && view.error === null;
  if (view.error === 404 || (runGone && !runless && !waiting)) return "not-found";
  if (view.ready && view.redirect) return "redirect";
  if (view.error !== null || (run.error !== null && !runless && !waiting)) return "error";
  if (runless) return "runless";
  return view.ready && run.ready ? "ready" : "loading";
}

/** What the page editor opens (spec 16 §2.6), by the server's rule for pages: the editor for a new page to
 * uploaders and admins of the project, and for an existing one to its author or a project admin (`can_edit`) once
 * the study is seen, when the server sent it whole. Else `away`: the page itself, or a new page's study or run (a
 * role that may not write there, a page not seen yet, or one past the blocks the server sends whole, which an
 * edit would cut). */
export function editorState(role: Role | null, page?: Pick<PageDoc, "can_edit" | "seen" | "doc">): "editor" | "away" {
  if (!page) return hasRole(role, "uploader") ? "editor" : "away";
  if (!page.seen || !page.can_edit) return "away";
  return !page.doc || page.doc.total_blocks > page.doc.blocks.length ? "away" : "editor";
}

/** The frame's address: a page in the reader style (it brings no styles of its own) is asked for in the theme the
 * app shows, which the server dresses it in; any other page as it was uploaded. */
export function frameSrc(url: FrameUrl, theme: ResolvedTheme): string {
  return url.reader ? `${url.url}${url.url.includes("?") ? "&" : "?"}theme=${theme}` : url.url;
}
