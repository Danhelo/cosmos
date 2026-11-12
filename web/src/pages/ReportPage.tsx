// A report view (docs/specs/16 §2.2): a run's Markdown file, image or HTML page (`/runs/:slug/reports/*`), or a
// page by a person or an agent (`/pages/:id`), with crumbs, the ⋯ menu, the rail (the shelf in its list
// density) and the side panel's registration. A study's write-up and the images it embeds redirect to the
// study's Write-up tab, so spec 17's veil applies whichever door a person takes; every other document of a
// study's audit runs, and a page on a study, shows the same veil until the person has seen the study.
import { useCallback, useMemo, type ReactNode } from "react";
import { Navigate, useParams } from "react-router-dom";
import { api, ApiError, reportReader, type PageDoc, type PageGone, type ReportDoc, type ReportView, type RunDetail } from "../api";
import { Facts } from "../components/panel/Details";
import { FrameReport } from "../components/reports/FrameReport";
import { ReportsShelf, useReportsShelf, type ShelfSource } from "../components/reports/ReportsShelf";
import { ErrorBox } from "../components/States";
import { buttonClass, ButtonLink, EmptyState, OverflowMenu, PageHeader, Skeleton, useArrival, useConfirm, useToast, type Crumb, type MenuEntry } from "../components/ui";
import { Veil } from "../components/Veil";
import { useAsync, useDocumentTitle, useMe, useReader, useShare } from "../hooks";
import { formatBytes, formatDate, timeAgo } from "../lib/format";
import { usePageOverflowActions, usePaletteActions, type PaletteAction } from "../lib/palette";
import { hasRole, projectName, projectPath, roleIn } from "../lib/projects";
import { authorName, fileByline, fileName, fileState, isFilePath, reportRoute, shelfHeading } from "../lib/reports";
import { usePanel, usePanelState, type DetailsSection, type PanelScope } from "../lib/sidePanel";
import { breakable } from "../lib/wrap";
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
  const run = useAsync(() => reader.run(slug), [slug, reader]);
  // the answer for this file only: the one before it stays in the state while this one loads
  const data = view.data?.at === at ? view.data.view : undefined;
  const runData = run.data?.slug === slug ? run.data : undefined;
  const status = (error: Error | undefined) => (error ? (error instanceof ApiError ? error.status : 0) : null);
  const state = isFilePath(path)
    ? fileState({
        shared: share !== null,
        view: { ready: !!data, study: !!data?.study, redirect: !!data?.study?.url, error: status(view.error) },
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
  if (state === "loading") return <ReportLoading />;
  return <FileBody key={at} slug={slug} run={state === "runless" ? null : runData!} path={path} view={data!} reload={view.reload} />;
}

function ReportLoading() {
  return (
    <div className="page report-page">
      <div className="report-layout">
        <div className="report-main">
          <Skeleton variant="text" rows={5} />
        </div>
      </div>
    </div>
  );
}

function FileBody({ slug, run, path, view, reload }: { slug: string; run: RunDetail | null; path: string; view: ReportView; reload: () => void }) {
  const share = useShare();
  const me = useMe();
  const role = share || !run ? null : roleIn(me, run.project);
  const project = share ? share.info.project.name : run ? projectName(me, run.project) : "";
  const name = fileName(path);
  const here = reportRoute(slug, path);
  const study = view.study;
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

  const details = useMemo<DetailsSection[]>(() => (view.veiled ? [] : [{ id: "report", title: "Report", body: <FileFacts view={view} /> }]), [view]);
  usePanel({
    kind: "writeup",
    scope,
    context: study ? { type: "study", id: study.slug, url: `/studies/${encodeURIComponent(study.slug)}`, label: study.name } : { type: "run", id: slug, url: `/runs/${encodeURIComponent(slug)}`, label: run?.name || slug },
    details,
    hold: veil ?? undefined,
  });

  const palette: PaletteAction[] = [];
  if (!view.veiled && view.kind === "image") {
    palette.push({ id: "report.original", label: "Open the original", icon: "external", run: () => window.open(view.file_url, "_blank", "noopener,noreferrer") });
    palette.push({ id: "report.download", label: "Download", run: () => saveFile(view.file_url, name) });
  }
  if (canAdd) palette.push({ id: "report.add-page", label: "Add a page", to: addHref });
  usePaletteActions(palette);
  const overflow = useOverflow([]);

  let body: ReactNode;
  if (view.veiled) {
    body = (
      <>
        <PageHeader className="report-head" crumbs={crumbs} title={<span className="mono">{breakable(name)}</span>} overflow={overflow} />
        {veil}
      </>
    );
  } else if (view.kind === "html") {
    body = <FrameReport run={slug} view={view} crumbs={crumbs} overflow={overflow} settingsHref={run && hasRole(role, "admin") ? projectPath(run.project, "/settings") : undefined} />;
  } else if (view.kind === "image") {
    body = (
      <>
        <PageHeader
          className="report-head"
          crumbs={crumbs}
          title={<span className="mono">{breakable(name)}</span>}
          meta={[`${fileByline(view.author)} · ${timeAgo(view.created_at)}`]}
          actions={
            // the API's file URL, outside the router (and a share link's basename)
            <a className={buttonClass()} href={view.file_url} download={name}>
              Download
            </a>
          }
          overflow={overflow}
        />
        <PlainImage view={view} name={name} />
      </>
    );
  } else {
    body = (
      <>
        <PageHeader className="report-head" crumbs={crumbs} title={view.doc.title ?? <span className="mono">{breakable(name)}</span>} meta={[`${fileByline(view.doc.author)} · ${path} · ${timeAgo(view.doc.updated_at ?? view.doc.created_at)}`]} overflow={overflow} />
        <PlainDoc doc={view.doc} />
      </>
    );
  }
  return (
    <ReportFrame arrival={`${slug}/${path}`} source={source} heading={shelfHeading(study ? "study" : "run")} current={here} canAdd={canAdd} addHref={addHref}>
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

/** Until the image view lands (package 16-G): the image on its paper, at its size, never upscaled. */
function PlainImage({ view, name }: { view: Extract<ReportView, { kind: "image"; path: string }>; name: string }) {
  return (
    <figure className="report-image">
      <img src={view.file_url} alt={view.alt ?? name} width={view.width} height={view.height} />
      <figcaption className="report-image-facts mono">
        {view.width} × {view.height} · {formatBytes(view.size)}
      </figcaption>
    </figure>
  );
}

/** Until the write-up view lands (package 16-G): each block's Markdown as plain text. */
function PlainDoc({ doc }: { doc: ReportDoc }) {
  return (
    <div className="report-plain" data-reading="">
      {doc.blocks
        .filter((b) => b.part === "body")
        .map((b) => (
          <p key={b.id} id={`b-${b.id}`} className="report-plain-block">
            {b.source}
          </p>
        ))}
    </div>
  );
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

/** The view in the main column and, beside it, the rail: the shelf in its list density. The side panel shares
 * the right column: while it is open the rail is hidden. At 1100px and under the rail follows the view. */
function ReportFrame({
  arrival,
  source,
  heading,
  current,
  canAdd,
  addHref,
  children,
}: {
  arrival: string;
  source: ShelfSource;
  heading: string;
  current: string;
  canAdd: boolean;
  addHref: string;
  children: ReactNode;
}) {
  const panel = usePanelState();
  const shelf = useReportsShelf(source);
  const arrive = useArrival(true, arrival);
  const rail = !panel.open && shelf !== null && !(shelf && !shelf.items.length);
  // past the server's 500 items: `All {n}` to the Files tab of the run that holds them
  const filesOf = "run" in source ? source.run : shelf?.items.find((i) => i.run !== null)?.run;
  const allHref = filesOf ? `/runs/${encodeURIComponent(filesOf)}?tab=files` : undefined;
  return (
    <div className="page report-page">
      <div className="report-layout">
        <div className={["report-main", arrive].filter(Boolean).join(" ")}>{children}</div>
        {rail ? (
          <aside className="report-rail" aria-label="Reports">
            <ReportsShelf items={shelf?.items} total={shelf?.total} density="list" heading={heading} allHref={allHref} current={current} canAdd={canAdd} addHref={addHref} />
          </aside>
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
  if (!/^\d+$/.test(id) || isStatus(page.error, 404)) return <NotFound />;
  if (page.error instanceof ApiError && page.error.status === 410) return <PageDeleted gone={page.error.body as PageGone | undefined} />;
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

function targetPath(target: PageDoc["target"]): string {
  return target.kind === "study" ? `/studies/${encodeURIComponent(target.slug)}` : `/runs/${encodeURIComponent(target.slug)}`;
}

/** A deleted page: the `away` drawing, its fixed line and a way to its study or run. */
function PageDeleted({ gone }: { gone: PageGone | undefined }) {
  useDocumentTitle("This page was deleted");
  const target = gone?.target;
  return (
    <div className="page report-page">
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

  usePanel({
    kind: "writeup",
    scope: onStudy ? { study: target.slug } : { run: target.slug },
    context: { type: target.kind, id: target.slug, url: targetPath(target), label: targetName },
    hold: veil ?? undefined,
  });
  usePaletteActions([
    ...(canAdd ? [{ id: "report.add-page", label: "Add a page", to: addHref }] : []),
    ...(canEdit ? [{ id: "report.edit-page", label: "Edit page", to: editHref }] : []),
    ...(canDelete ? [{ id: "report.delete-page", label: "Delete page", icon: "trash" as const, run: () => void remove() }] : []),
  ]);
  // after the menu has closed and given focus back to ⋯
  const overflow = useOverflow(canDelete ? [{ label: "Delete page", icon: "trash", danger: true, onSelect: () => window.setTimeout(() => void remove(), 0) }] : []);

  const byline = `Written by ${authorName(page.author)} · page · ${timeAgo(page.created_at)}${page.edited_by ? ` · edited by ${page.edited_by.login} ${timeAgo(page.updated_at)}` : page.version > 1 ? ` · edited ${timeAgo(page.updated_at)}` : ""}`;
  return (
    <ReportFrame arrival={here} source={onStudy ? { study: target.slug } : { run: target.slug }} heading={shelfHeading(target.kind)} current={here} canAdd={canAdd} addHref={addHref}>
      <PageHeader
        className="report-head report-head-page"
        crumbs={crumbs}
        title={<span className="serif">{page.title}</span>}
        meta={veil ? undefined : [byline]}
        actions={
          canEdit ? (
            <ButtonLink to={editHref}>
              Edit
            </ButtonLink>
          ) : undefined
        }
        overflow={overflow}
      />
      {veil ?? (page.doc ? <PlainDoc doc={page.doc} /> : null)}
    </ReportFrame>
  );
}
