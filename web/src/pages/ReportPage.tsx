// A report view (docs/specs/16 §2.2): a run's Markdown file, image or HTML page (`/runs/:slug/reports/*`), or a
// page by a person or an agent (`/pages/:id`), with crumbs, the ⋯ menu, the rail (the shelf in its list
// density) and the side panel's registration. A study's write-up and the images it embeds redirect to the
// study's Write-up tab, so spec 17's veil applies whichever door a person takes; every other document of a
// study's audit runs, and a page on a study, shows the same veil while the person reviews the study blind. A
// Markdown file and a page render as the write-up (WriteupView), an image as the image view; the selected
// block's thread sits in the rail under the shelf. A route, file URL or frame URL the server sends is used only
// when it is a path of this app.
import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { api, ApiError, reportReader, type BlockKind, type PageDoc, type PageGone, type ReportView, type RunDetail } from "../api";
import { Facts } from "../components/panel/Details";
import { BlockThread, blockTarget } from "../components/reports/BlockThread";
import { PrintSource, usePrintAction } from "../components/Print";
import { useRailShowing, useReadingToggle } from "../components/ReadingMode";
import { useDocOutline } from "../components/reports/DocOutline";
import { FrameReport } from "../components/reports/FrameReport";
import { ImageReport } from "../components/reports/ImageReport";
import { ReportRail } from "../components/reports/ReportRail";
import { ReportsShelf, useReportsShelf, type ShelfSource } from "../components/reports/ReportsShelf";
import { useBlockSelection, WriteupView } from "../components/reports/WriteupView";
import { WriteupLoading } from "../components/reports/StudyWriteup";
import { ErrorBox } from "../components/States";
import { openThread } from "../components/threads/store";
import { ButtonLink, DisplayText, EmptyState, OverflowMenu, PageHeader, Skeleton, useArrival, useConfirm, useToast, type Crumb, type MenuEntry } from "../components/ui";
import { Veil } from "../components/Veil";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { formatBytes, formatDate } from "../lib/format";
import { usePageOverflowActions, usePaletteActions, type PaletteAction } from "../lib/palette";
import { hasRole, projectName, projectPath, roleIn } from "../lib/projects";
import { printable } from "../lib/print";
import { isFramePath } from "../lib/reading";
import { authorName, fileName, fileState, isFilePath, isSlug, reportRoute, shelfHeading } from "../lib/reports";
import { knownProject, notePage, noteParent, noteStudyReport } from "../lib/scope";
import { usePanel, usePanelState, type DetailsSection, type PanelScope } from "../lib/sidePanel";
import { breakable } from "../lib/wrap";
import { hashBlock, isAppPath } from "../lib/writeup";
import { NotFound } from "./NotFound";
import { runCrumbs } from "./RunPage";

/** The veil's fixed words on a report view (spec 16 §2.3). */
const VEIL_LABEL = "Shows the auditor's conclusions";

const isStatus = (error: Error | undefined, status: number) => error instanceof ApiError && error.status === status;

export function ReportPage({ mode = "file" }: { mode?: "file" | "page" }) {
  return mode === "page" ? <PageReport /> : <FileReport />;
}

// ------------------------------------------------------------------ a run's file

function FileReport() {
  const params = useParams();
  const slug = params.slug ?? "";
  const path = params["*"] ?? "";
  const share = useShare();
  const token = share?.token ?? null;
  const reader = useReader();
  const at = `${slug}/${path}`;
  const view = useAsync(async () => ({ at, view: await reportReader(token).runReport(slug, path) }), [slug, path, token]);
  // a slug that names no run (`..`, a slash) is never asked for
  const run = useAsync(() => (isSlug(slug) ? reader.run(slug) : Promise.reject(new ApiError(404, "run not found"))), [slug, reader]);
  // the answer for this file only: the one before it stays in the state while this one loads
  const data = view.data?.at === at ? view.data.view : undefined;
  const runData = run.data?.slug === slug ? run.data : undefined;
  const status = (error: Error | undefined) => (error ? (error instanceof ApiError ? error.status : 0) : null);
  const state = isSlug(slug) && isFilePath(path)
    ? fileState({
        shared: share !== null,
        view: { ready: !!data, study: !!data?.study, redirect: isAppPath(data?.study?.url), error: status(view.error) },
        run: { ready: !!runData, error: status(run.error) },
      })
    : "not-found";
  if (state === "not-found") return <NotFound />;
  if (state === "redirect") return <Navigate to={data!.study!.url!} replace />;
  if (state === "error") {
    return (
      <div className="page report-page">
        <div className="report-main">
          <ErrorBox error={(view.error ?? run.error)!} onRetry={view.error ? view.reload : run.reload} />
        </div>
      </div>
    );
  }
  if (state === "loading") return <ReportLoading frame={isFramePath(path)} />;
  return <FileBody key={at} slug={slug} run={state === "runless" ? null : runData!} path={path} view={data!} reload={view.reload} />;
}

/** `frame`: an HTML report's (its view keeps full width in reading mode, so the class is set from the path, before
 * the view's kind arrives). */
function ReportLoading({ frame = false }: { frame?: boolean }) {
  return (
    <div className={frame ? "page report-page report-page-frame" : "page report-page"}>
      <div className="report-layout">
        <div className="report-main">
          <Skeleton variant="text" rows={1} className="report-loading-title" />
          <WriteupLoading />
        </div>
      </div>
    </div>
  );
}

/** The rail's thread: the selected block's, where the rail shows it; `Comment` elsewhere opens the side panel. */
function useBlockComments(docKey: string | null) {
  const share = useShare();
  const me = useMe();
  const canComment = !share && !!me;
  const railShowing = useRailShowing();
  const onCommentAway = (id: string) => {
    if (docKey) openThread({ ...blockTarget(docKey, id), compose: true });
  };
  // a margin note's thread line, to read: a share link has no members' side panel, so it only selects
  const onThreadAway = share
    ? undefined
    : (id: string) => {
        if (docKey) openThread(blockTarget(docKey, id));
      };
  return { canComment, railShowing, onCommentAway, onThreadAway };
}

function FileBody({ slug, run, path, view, reload }: { slug: string; run: RunDetail | null; path: string; view: ReportView; reload: () => void }) {
  const share = useShare();
  const reader = useReader();
  const me = useMe();
  const { pathname } = useLocation();
  const role = share || !run ? null : roleIn(me, run.project);
  const project = share ? share.info.project.name : run ? projectName(me, run.project) : "";
  const name = fileName(path);
  const here = reportRoute(slug, path);
  const study = view.study;
  // the run's project, as on the run page; a study's audit run file belongs to the study (Studies is marked)
  useEnterProject(share ? undefined : run?.project);
  useEffect(() => {
    if (!share && run && study) noteStudyReport(pathname, study.slug, run.project);
  }, [share, run, study, pathname]);
  useDocumentTitle(name, [project, study ? study.name : run?.name || `Run ${slug}`]);

  // a study's audit run files are a study's documents: project › Studies › study; the rest are the run's
  const parents: Crumb[] =
    study || !run
      ? [
          { label: project, to: share || !run ? undefined : projectPath(run.project) },
          ...(share || !run ? [] : [{ label: "Studies", to: projectPath(run.project, "/studies") }]),
          ...(study ? [{ label: study.name, to: `/studies/${encodeURIComponent(study.slug)}` }] : []),
        ]
      : runCrumbs(run, project, { links: !share, here: false }).map(({ label, to }) => ({ label, to }));
  const crumbs: Crumb[] = [...parents, { label: name }];

  const veiled = view.veiled === true;
  const scope: PanelScope = study ? { study: study.slug } : { run: slug };
  const source: ShelfSource = study ? { study: study.slug } : { run: slug };
  const canAdd = !share && hasRole(role, "uploader");
  const addHref = study ? `/pages/new?study=${encodeURIComponent(study.slug)}` : `/pages/new?run=${encodeURIComponent(slug)}`;
  const veil = veiled && study ? <Veil study={study.slug} label={VEIL_LABEL} button="Show the report" blindLink onShown={reload} /> : null;

  // the document's key (spec 16 §4.7): the Markdown's own, or an image's by where it is
  const docKey = view.veiled ? null : view.kind === "markdown" ? view.doc.key : view.kind === "image" ? (study ? `study:${study.slug}:${path}` : `run:${slug}:${path}`) : null;
  const selection = useBlockSelection();
  const { canComment, railShowing, onCommentAway, onThreadAway } = useBlockComments(docKey);
  const readingToggle = useReadingToggle();
  const selectedBlock =
    docKey && selection.selected && !view.veiled
      ? view.kind === "markdown"
        ? view.doc.blocks.find((b) => b.id === selection.selected && b.part === "body")
        : view.kind === "image" && view.block.id === selection.selected
          ? view.block
          : undefined
      : undefined;

  const details = useMemo<DetailsSection[]>(() => (view.veiled ? [] : [{ id: "report", title: "Report", body: <FileFacts view={view} /> }]), [view]);
  usePanel({
    kind: "writeup",
    scope,
    context: selectedBlock && docKey
      ? { type: "block", id: blockTarget(docKey, selectedBlock.id).target_id, url: `${here}#b-${selectedBlock.id}`, label: `${name} · ${selectedBlock.kind}` }
      : study
        ? { type: "study", id: study.slug, url: `/studies/${encodeURIComponent(study.slug)}`, label: study.name }
        : { type: "run", id: slug, url: `/runs/${encodeURIComponent(slug)}`, label: run?.name || slug },
    targets: selectedBlock && docKey ? [{ ...blockTarget(docKey, selectedBlock.id), label: `${name} · ${selectedBlock.kind}` }] : undefined,
    details,
    hold: veil ?? undefined,
  });

  const fileUrl = !view.veiled && view.kind !== "markdown" && isAppPath(view.file_url) ? view.file_url : null;
  const palette: PaletteAction[] = [];
  if (!view.veiled && view.kind === "image" && fileUrl) {
    palette.push({ id: "report.original", label: "Open the original", icon: "external", run: () => window.open(fileUrl, "_blank", "noopener,noreferrer") });
    palette.push({ id: "report.download", label: "Download", run: () => saveFile(fileUrl, name) });
  }
  // a Markdown file's raw text, as an image's file (a page is no file)
  if (!view.veiled && view.kind === "markdown" && "path" in view.doc.source) {
    const raw = reader.fileUrl(view.doc.source.run.slug, view.doc.source.path);
    palette.push({ id: "report.download", label: "Download", run: () => saveFile(raw, name) });
  }
  if (canAdd) palette.push({ id: "report.add-page", label: "Add a page", to: addHref });
  usePaletteActions(palette);
  usePrintAction(printable(view));
  const overflow = useOverflow([]);
  const outline = useDocOutline(!view.veiled && view.kind === "markdown" ? view.doc : null);

  let body: ReactNode;
  if (view.veiled) {
    body = (
      <>
        <PageHeader className="report-head" crumbs={crumbs} title={<span className="mono">{breakable(name)}</span>} overflow={overflow} aside={readingToggle} />
        {veil}
      </>
    );
  } else if (view.kind === "html") {
    body = (
      <FrameReport
        run={slug}
        view={view}
        crumbs={crumbs}
        overflow={overflow}
        aside={readingToggle}
        settingsHref={run && hasRole(role, "admin") ? projectPath(run.project, "/settings") : undefined}
        onVeiled={share ? undefined : reload}
      />
    );
  } else if (view.kind === "image") {
    body = (
      <>
        <PageHeader
          className="report-head"
          crumbs={crumbs}
          title={<span className="mono">{breakable(name)}</span>}
          overflow={overflow}
          aside={readingToggle}
        />
        <ImageReport view={view} selection={selection} canComment={canComment} onComment={(id) => (railShowing ? selection.comment(id) : (selection.select(id), onCommentAway(id)))} />
      </>
    );
  } else {
    body = (
      <>
        <PageHeader className="report-head report-head-doc" crumbs={crumbs} title={view.doc.title ? <span className="serif"><DisplayText text={view.doc.title} /></span> : <span className="mono">{breakable(name)}</span>} overflow={overflow} aside={readingToggle} />
        <WriteupView doc={view.doc} selection={selection} canComment={canComment} railShowing={railShowing} onCommentAway={onCommentAway} onThreadAway={onThreadAway} outline={outline.fold} />
      </>
    );
  }
  const thread = selectedBlock && docKey && (canComment || share) ? <BlockThread key={selectedBlock.id} docKey={docKey} anchor={selectedBlock.id} kind={selectedBlock.kind} compose={selection.compose} /> : null;
  return (
    <ReportFrame arrival={`${slug}/${path}`} frame={isFramePath(path)} source={source} heading={shelfHeading(study ? "study" : "run")} current={here} canAdd={canAdd} addHref={addHref} thread={thread} outline={outline.rail}>
      {body}
    </ReportFrame>
  );
}

/** The Details tab's one section: what the file is. */
function FileFacts({ view }: { view: Exclude<ReportView, { veiled: true }> }) {
  const rows: [string, ReactNode][] = [];
  if (view.kind === "markdown") {
    const src = view.doc.source;
    if ("path" in src) {
      rows.push(["Path", <span className="mono">{src.path}</span>], ["Size", formatBytes(src.size)], ["SHA-256", <span className="mono">{src.sha256}</span>]);
    }
    rows.push(["Uploaded by", authorName(view.doc.author)], ["Uploaded", formatDate(view.doc.created_at)]);
  } else {
    rows.push(["Path", <span className="mono">{view.path}</span>], ["Size", formatBytes(view.size)], ["Uploaded by", authorName(view.author)], ["Uploaded", formatDate(view.created_at)]);
    if (view.kind === "html") rows.push(["Scripts", view.scripts ? "on" : "off"]);
  }
  return <Facts rows={rows} />;
}

/** Saves a file through a link with `download` (the palette's Download). */
function saveFile(url: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name, rel: "noopener" });
  document.body.append(a);
  a.click();
  a.remove();
}

/** The ⋯ menu: the view's own items, then the app's overflow actions under a separator; nothing when both are
 * empty. A share link has no menu. */
function useOverflow(own: MenuEntry[]): ReactNode {
  const share = useShare();
  const extra = usePageOverflowActions();
  if (share) return undefined;
  const items: MenuEntry[] = [
    ...own,
    ...(own.length && extra.length ? (["separator"] as MenuEntry[]) : []),
    ...extra.map((a): MenuEntry => ({ label: a.label, icon: a.icon, kbd: a.kbd, disabled: a.disabled, onSelect: a.run, to: a.to, href: a.href })),
  ];
  return items.length ? <OverflowMenu items={items} /> : undefined;
}

// ------------------------------------------------------------------ the frame: main column and rail

/** The view in the main column and, beside it, the rail: the shelf in its list density, then the selected block's
 * thread. The side panel shares the right column: while it is open the rail is hidden. At 1100px and under the
 * rail follows the view. */
function ReportFrame({
  arrival,
  frame = false,
  source,
  heading,
  current,
  canAdd,
  addHref,
  thread,
  outline,
  children,
}: {
  arrival: string;
  /** An HTML report's view (full width in reading mode). */
  frame?: boolean;
  source: ShelfSource;
  heading: string;
  current: string;
  canAdd: boolean;
  addHref: string;
  thread?: ReactNode;
  /** The document's outline, the rail's first section. */
  outline?: ReactNode;
  children: ReactNode;
}) {
  const panel = usePanelState();
  const shelf = useReportsShelf(source);
  const arrive = useArrival(true, arrival);
  const hasShelf = shelf !== null && !(shelf && !shelf.items.length);
  const rail = !panel.open && (hasShelf || !!thread || !!outline);
  // past the server's 500 items: `All {n}` to the Files tab of the run that holds them
  const filesOf = "run" in source ? source.run : shelf?.items.find((i) => i.run !== null)?.run;
  const allHref = filesOf ? `/runs/${encodeURIComponent(filesOf)}?tab=files` : undefined;
  return (
    <div className={frame ? "page report-page report-page-frame" : "page report-page"}>
      <div className="report-layout">
        <div className={["report-main", arrive].filter(Boolean).join(" ")}>
          {children}
          <PrintSource />
        </div>
        {rail ? (
          <ReportRail resizable>
            {outline}
            <ReportsShelf items={shelf === undefined ? undefined : (shelf?.items ?? null)} total={shelf?.total} density="list" heading={heading} allHref={allHref} current={current} canAdd={canAdd} addHref={addHref} />
            {thread}
          </ReportRail>
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ a page by a person or an agent

function PageReport() {
  const { id = "" } = useParams();
  const share = useShare();
  const token = share?.token ?? null;
  const page = useAsync(() => reportReader(token).page(id), [id, token]);
  // the page's run or study and its project, for the sidebar (a share link enters nothing)
  useEffect(() => {
    if (share || !/^\d+$/.test(id)) return;
    if (page.data && String(page.data.id) === id) notePage(id, page.data);
    else if (isStatus(page.error, 410)) noteGone(id, (page.error as ApiError).body as PageGone | undefined);
    else if (page.error) notePage(id, null);
  }, [share, id, page.data, page.error]);
  if (!/^\d+$/.test(id) || isStatus(page.error, 404)) return <NotFound />;
  if (page.error instanceof ApiError && page.error.status === 410) return <PageDeleted id={id} gone={page.error.body as PageGone | undefined} />;
  if (page.error) {
    return (
      <div className="page report-page">
        <div className="report-main">
          <ErrorBox error={page.error} onRetry={page.reload} />
        </div>
      </div>
    );
  }
  if (!page.data || String(page.data.id) !== id) return <ReportLoading />;
  return <PageBody key={id} page={page.data} reload={page.reload} />;
}

/** A deleted page's run or study, from its 410: the page belongs to it, and reading it notes its project (once
 * the app does not know it yet), so the sidebar shows the project as it does for a live page. */
function noteGone(id: string, gone: PageGone | undefined): void {
  const target = gone?.target;
  if ((target?.kind !== "run" && target?.kind !== "study") || typeof target.slug !== "string" || !target.slug) return notePage(id, null);
  noteParent(`page:${id}`, `${target.kind}:${target.slug}`);
  if (knownProject(targetPath(target)) !== undefined) return;
  void (target.kind === "study" ? api.study(target.slug) : api.run(target.slug)).catch(() => undefined);
}

function targetPath(target: PageDoc["target"]): string {
  return target.kind === "study" ? `/studies/${encodeURIComponent(target.slug)}` : `/runs/${encodeURIComponent(target.slug)}`;
}

/** A deleted page: the `away` drawing, its fixed line and a way to its study or run. A thread named in the
 * address (`#b-{anchor}`) still shows in the rail: its threads stay readable. */
function PageDeleted({ id, gone }: { id: string; gone: PageGone | undefined }) {
  useDocumentTitle("This page was deleted");
  const target = gone?.target;
  const anchor = hashBlock(useLocation().hash);
  const share = useShare();
  const me = useMe();
  return (
    <div className="page report-page">
      <div className="report-layout">
      <div className="report-main">
        <EmptyState
          variant="page"
          drawing="away"
          heading="h1"
          title="This page was deleted"
          action={
            target ? (
              <ButtonLink to={targetPath(target)} size="sm">
                Open {target.name ?? target.slug}
              </ButtonLink>
            ) : undefined
          }
        />
      </div>
      {anchor && (share || me) ? (
        <ReportRail label="Thread">
          <BlockThread docKey={`page:${id}`} anchor={anchor} kind={(anchor.split("-")[0] ?? "block") as BlockKind} />
        </ReportRail>
      ) : null}
      </div>
    </div>
  );
}

function PageBody({ page, reload }: { page: PageDoc; reload: () => void }) {
  const share = useShare();
  const me = useMe();
  const confirm = useConfirm();
  const toast = useToast();
  const role = share ? null : roleIn(me, page.project);
  const project = share ? share.info.project.name : projectName(me, page.project);
  useEnterProject(share ? undefined : page.project);
  const target = page.target;
  const targetName = target.name ?? target.slug;
  const here = `/pages/${page.id}`;
  useDocumentTitle(page.title, [project, targetName]);

  const crumbs: Crumb[] = [
    { label: project, to: share ? undefined : projectPath(page.project) },
    ...(share ? [] : [{ label: target.kind === "study" ? "Studies" : "Runs", to: projectPath(page.project, target.kind === "study" ? "/studies" : "/runs") }]),
    { label: targetName, to: targetPath(target) },
    { label: page.title },
  ];
  const onStudy = target.kind === "study";
  const veil = !page.seen && onStudy ? <Veil study={target.slug} label={VEIL_LABEL} button="Show the page" blindLink onShown={reload} /> : null;
  const canAdd = !share && hasRole(role, "uploader");
  const addHref = `/pages/new?${target.kind}=${encodeURIComponent(target.slug)}`;
  const editHref = `/pages/${page.id}/edit`;
  const canEdit = !share && page.can_edit && page.seen;
  const canDelete = !share && page.can_delete;

  const remove = useCallback(async () => {
    const ok = await confirm({ title: "Delete page", body: "The page leaves the shelf. Its threads stay readable.", confirmLabel: "Delete" });
    if (!ok) return;
    try {
      await api.deletePage(page.id);
    } catch (error) {
      toast({ message: `Couldn't delete the page: ${error instanceof Error ? error.message : String(error)}`, tone: "danger" });
      return;
    }
    reload();
  }, [confirm, toast, page.id, reload]);

  const doc = page.seen ? page.doc : null;
  const selection = useBlockSelection();
  const { canComment, railShowing, onCommentAway, onThreadAway } = useBlockComments(doc?.key ?? null);
  const readingToggle = useReadingToggle();
  const selectedBlock = doc && selection.selected ? doc.blocks.find((b) => b.id === selection.selected && b.part === "body") : undefined;
  const blockFacts = selectedBlock && doc ? { ...blockTarget(doc.key, selectedBlock.id), label: `${page.title} · ${selectedBlock.kind}` } : null;
  usePanel({
    kind: "writeup",
    scope: onStudy ? { study: target.slug } : { run: target.slug },
    context: blockFacts ? { type: "block", id: blockFacts.target_id, url: `${here}#b-${selectedBlock!.id}`, label: blockFacts.label } : { type: target.kind, id: target.slug, url: targetPath(target), label: targetName },
    targets: blockFacts ? [blockFacts] : undefined,
    hold: veil ?? undefined,
  });
  usePaletteActions([
    ...(canAdd ? [{ id: "report.add-page", label: "Add a page", to: addHref }] : []),
    ...(canEdit ? [{ id: "report.edit-page", label: "Edit page", to: editHref }] : []),
    ...(canDelete ? [{ id: "report.delete-page", label: "Delete page", icon: "trash" as const, run: () => void remove() }] : []),
  ]);
  usePrintAction(doc !== null);
  // after the menu has closed and given focus back to ⋯
  const overflow = useOverflow(canDelete ? [{ label: "Delete page", icon: "trash", danger: true, onSelect: () => window.setTimeout(() => void remove(), 0) }] : []);

  const thread = selectedBlock && doc && (canComment || share) ? <BlockThread key={selectedBlock.id} docKey={doc.key} anchor={selectedBlock.id} kind={selectedBlock.kind} compose={selection.compose} /> : null;
  const outline = useDocOutline(veil ? null : doc);
  return (
    <ReportFrame arrival={here} source={onStudy ? { study: target.slug } : { run: target.slug }} heading={shelfHeading(target.kind)} current={here} canAdd={canAdd} addHref={addHref} thread={thread} outline={outline.rail}>
      <PageHeader
        className="report-head report-head-page"
        crumbs={crumbs}
        title={<span className="serif"><DisplayText text={page.title} /></span>}
        actions={
          canEdit ? (
            <ButtonLink to={editHref}>
              Edit
            </ButtonLink>
          ) : undefined
        }
        overflow={overflow}
        aside={readingToggle}
      />
      {veil ?? (doc ? <WriteupView doc={doc} page={page} selection={selection} canComment={canComment} railShowing={railShowing} onCommentAway={onCommentAway} onThreadAway={onThreadAway} outline={outline.fold} /> : null)}
    </ReportFrame>
  );
}
