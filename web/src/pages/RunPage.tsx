import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type HealthLevel, type RunDetail, type RunSummary, type SampleSummary } from "../api";
import { useCloseThen } from "../components/closing";
import { ReproduceDialog } from "../components/Reproduce";
import { ScopedLink } from "../components/ScopedLink";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { LevelStar } from "../components/Stars";
import { Async, ErrorBox } from "../components/States";
import { ThreadList } from "../components/threads/ThreadList";
import { AddTagDialog, TargetTags, useTags } from "../components/Tags";
import { Veil } from "../components/Veil";
import { useProjectTags } from "../components/Highlights";
import { Badge, Button, COLUMNS_QUERY, cx, Dialog, EmptyState, FilterChip, IconToggle, Tabs, tabId, useArrival, useMediaQuery, usePhone, useToast, type Crumb, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { axisOptions, gridAxes, type AxisKey, type GridChoice } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { formatBytes, plural, pretty } from "../lib/format";
import { gridColours, pickGridColour, pickScoreMeasure, readLastSample, sampleGrid, scoreTargets, type GridColour } from "../lib/grid";
import { LEVEL_LABEL, levelFromParam, levelParam } from "../lib/health";
import { compareHref } from "../lib/links";
import { usePageOverflowActions, usePaletteActions, type PaletteAction } from "../lib/palette";
import { canPin, projectName, projectPath, runsPath } from "../lib/projects";
import { reportHref } from "../lib/reports";
import { readIds } from "../lib/results";
import { findingsState } from "../lib/runAside";
import { scrollRestoring } from "../lib/scrollMemory";
import { openPanel, pageRegistered, usePanel } from "../lib/sidePanel";
import { liveRunState, runPollDelay } from "../lib/liveRun";
import { breakable } from "../lib/wrap";
import { useLivePoll } from "../components/livePoll";
import { AuditTable } from "./InterventionsPage";
import { ItemNotFound } from "./NotFound";
import { baseRef, useBaseline } from "./run/BaselineLine";
import { GridLegend, GridView } from "./run/GridView";
import { ResultsTab } from "./run/ResultsTab";
import { RunAside, revealDisclosure } from "./run/RunAside";
import { RunBand, RunBandSkeleton } from "./run/RunBand";
import { asideFindings, FactorNote, runDetails } from "./run/RunDetails";
import { GridReadout, GridSkeleton, StarGrid, useGridReadout } from "./run/StarGrid";

/** Every sample's values of one measure (`?values=`), all pages. */
async function measureValues(reader: ReturnType<typeof useReader>, slug: string, measure: string): Promise<SampleSummary[]> {
  const out: SampleSummary[] = [];
  for (;;) {
    const page = await reader.runSamples(slug, { values: measure, limit: 500, offset: out.length });
    out.push(...page.items);
    if (!page.items.length || out.length >= page.total) return out;
  }
}

/** The run's files. A report, image or Markdown file opens in its report view (spec 16); a file of a study's
 * audit run that is veiled for this viewer (spec 17) is listed by name with no link to its content. */
function Files({ run }: { run: RunDetail }) {
  const reader = useReader();
  const share = useShare();
  if (!run.files.length) return <p className="muted small tab-empty">{share && !share.info.include_files ? "Files are not part of this link." : "No files."}</p>;
  return (
    <div className="table-wrap">
      <table className="table file-table">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Kind</th>
            <th scope="col" className="num">
              Size
            </th>
          </tr>
        </thead>
        <tbody>
          {run.files.map((f) => {
            const view = f.veiled ? null : reportHref(run.slug, f);
            return (
              <tr key={f.path}>
                <td className="file-path">
                  {f.veiled ? (
                    <span className="mono small" title={f.path}>
                      {breakable(f.path)}
                    </span>
                  ) : view ? (
                    <ScopedLink to={view} className="mono small" title={f.path}>
                      {breakable(f.path)}
                    </ScopedLink>
                  ) : (
                    <a href={reader.fileUrl(run.slug, f.path)} rel="noopener noreferrer" className="mono small" title={f.path}>
                      {breakable(f.path)}
                    </a>
                  )}
                </td>
                <td>
                  <Badge variant="outline" size="sm">
                    {f.kind}
                  </Badge>
                </td>
                <td className="num small">{formatBytes(f.size)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The run's interventions (the Interventions page filtered to it), loaded when the tab opens. */
function RunInterventions({ run }: { run: RunDetail }) {
  const audit = useAsync(() => api.interventions({ project: run.project, run: run.slug, limit: 100 }), [run.slug, run.project]);
  const all = projectPath(run.project, `/interventions?run=${encodeURIComponent(run.slug)}`);
  return (
    <Async state={audit} rows={6}>
      {({ items, total }) =>
        items.length ? (
          <>
            <AuditTable rows={items} hideRun />
            <p className="small muted tab-foot">
              {total > items.length ? `${items.length} of ${plural(total, "intervention")}. ` : `${plural(total, "intervention")}. `}
              <Link to={all}>Filter them on the Interventions page ›</Link>
            </p>
          </>
        ) : (
          <p className="muted small tab-empty">No interventions in this run.</p>
        )
      }
    </Async>
  );
}

/** Pin or unpin the run (uploaders): the header's icon toggle and the palette's action share it. */
function usePin(run: RunDetail, onChange: () => void): { can: boolean; busy: boolean; toggle: (next: boolean) => Promise<void> } {
  const me = useMe();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      await api.pin(run.slug, next);
      toast(next ? "Pinned: the run stays at the top of the runs list" : "Unpinned");
      onChange();
    } catch (e) {
      toast(`Could not ${next ? "pin" : "unpin"} the run: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return { can: canPin(me, run.project), busy, toggle };
}

/** The bar that replaces the grid's toolbar while two samples are picked to compare. */
function PickBar({ selected, onCancel }: { selected: SampleSummary[]; onCancel: () => void }) {
  const navigate = useNavigate();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // the grid's first tick box takes focus (else Cancel)
    (document.querySelector<HTMLInputElement>(".grid-wrap .star-pick input:not(:disabled)") ?? cancelRef.current)?.focus();
  }, []);
  const [a, b] = selected;
  return (
    <div className="pick-bar" role="status">
      <span className="small pick-bar-text">
        {a && b ? (
          <>
            <span className="mono">{sampleTitle(a)}</span> <span className="muted">and</span> <span className="mono">{sampleTitle(b)}</span>
          </>
        ) : (
          `Tick two samples to compare (${selected.length} of 2)`
        )}
      </span>
      <Button variant="primary" size="sm" disabled={!a || !b} onClick={() => a && b && navigate(compareHref(String(a.id), String(b.id)))}>
        Compare
      </Button>
      <Button variant="ghost" size="sm" ref={cancelRef} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/** The manifest the upload carried, as JSON (from the header's "⋯"). It closes before it unmounts, so focus goes
 * back to the "⋯" button. */
function ManifestDialog({ manifest, onClose }: { manifest: Record<string, unknown>; onClose: () => void }) {
  const { open, close } = useCloseThen(onClose);
  return (
    <Dialog open={open} onClose={() => close()} title="Upload manifest" subtitle="What cosmos upload recorded about this run" icon="info" size={680} className="manifest-dialog">
      <pre className="code manifest-code" tabIndex={0}>
        {pretty(manifest)}
      </pre>
    </Dialog>
  );
}

/** The run in spec 14's side panel (members' pages): the run as the Ask context and the thread target, and its
 * Details sections. */
function RunPanel({ run, details }: { run: RunDetail; details: ReturnType<typeof runDetails> }) {
  usePanel({
    kind: "run",
    scope: { run: run.slug },
    context: { type: "run", id: run.slug, url: `/runs/${encodeURIComponent(run.slug)}`, label: run.name || run.slug },
    targets: [{ target_type: "run", target_id: run.slug, label: "this run" }],
    details,
  });
  return null;
}

/** A share link's comments (spec 15's read-only list), under the tab panel at the reading width. */
function SharedComments({ run }: { run: RunDetail }) {
  return (
    <div className="run-comments">
      <ThreadList readOnly scope={{ run: run.slug }} />
    </div>
  );
}

/** The run's tags in Details › Run: removable chips, or `None`. */
function DetailsTags({ run, tags }: { run: RunDetail; tags: Parameters<typeof TargetTags>[0]["tags"] | undefined }) {
  const vocabulary = useProjectTags(run.project);
  if (!tags?.length) return <span className="muted">None</span>;
  return <TargetTags project={run.project} targetType="run" targetId={run.slug} tags={tags} vocabulary={vocabulary.data} label="this run" add={false} />;
}

/** Runs `open` once the shell's panel has decided how this page starts (open or closed, on which tab): it decides
 * when the page's registration and its project are both known, after this page's effects, and would undo an
 * openPanel made before it. Returns a cancel, for a page that unmounts first. */
function afterPanelDecides(open: () => void): () => void {
  let frames = 0;
  let frame = 0;
  const wait = () => {
    if (pageRegistered()) open();
    else if (frames++ < 300) frame = window.requestAnimationFrame(wait);
  };
  frame = window.requestAnimationFrame(wait);
  return () => window.cancelAnimationFrame(frame);
}

/** After the run has loaded, once: `#health` scrolls to Needs a look, `#run-warnings` and a finding past the
 * aside's two open their Details section (in the side panel, or in place on a share link). */
function useRunHash(run: RunDetail, findings: "open" | "wait" | "veiled") {
  const share = useShare();
  const done = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  useEffect(() => {
    if (done.current || findings === "wait") return;
    done.current = true;
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (hash === "health") {
      if (!scrollRestoring()) document.getElementById("health")?.scrollIntoView({ block: "start" });
      return;
    }
    if (hash === "run-warnings") {
      if (share) revealDisclosure("run-warnings");
      else cancel.current = afterPanelDecides(() => openPanel("details", "run-warnings"));
      return;
    }
    const finding = /^finding-(\d+)$/.exec(hash);
    if (!finding) return;
    if (findings === "veiled" || asideFindings(run.findings ?? []).includes(Number(finding[1]))) {
      if (!scrollRestoring()) (document.getElementById(hash) ?? document.querySelector(".run-findings"))?.scrollIntoView({ block: "start" });
      return;
    }
    if (share) {
      revealDisclosure("run-findings", hash);
      return;
    }
    // the panel draws its sections on the next frames: scroll to the finding once it is there
    let tries = 0;
    const seek = () => {
      const el = document.getElementById(hash);
      if (el) el.scrollIntoView({ block: "start" });
      else if (tries++ < 30) window.requestAnimationFrame(seek);
    };
    cancel.current = afterPanelDecides(() => {
      openPanel("details", "run-findings");
      if (!scrollRestoring()) window.requestAnimationFrame(seek);
    });
  }, [findings, run.findings, share]);
}

type RunTab = "samples" | "results" | "interventions" | "files";

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const share = useShare();
  const reader = useReader();
  const navigate = useNavigate();
  const wide = useMediaQuery(COLUMNS_QUERY);
  const phone = usePhone();
  useEnterProject(run.project);
  useShortcuts(runShortcuts(navigate, run.project, run.slug));
  const extra = usePageOverflowActions();
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [opened, setOpened] = useState<"reproduce" | "manifest" | "tag" | null>(null);
  // the Results tab's table has landed (it loads on a request of its own, after the run)
  const [resultsLanded, setResultsLanded] = useState(false);
  const pick = picking ? { selected: picked, toggle: (id: number) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-2))) } : undefined;
  // The project's grid (settings.grid), else the run layout's; a project that cannot be read keeps the default.
  // A share link carries its project's grid.
  const project = useAsync(() => (share ? Promise.resolve(null) : api.project(run.project)), [run.project, share]);
  const grid = share ? share.info.project.grid : (project.data?.settings.grid ?? null);
  const pending = run.status !== "ready" && run.status !== "failed";
  const stalled = pending && Boolean(run.stalled);
  const ready = run.status === "ready";
  // A live run (spec 21) and an upload in progress ask again until the run is final, and not while the tab is
  // hidden; a stalled one rarely, as it only moves again if its stream or its upload comes back.
  useLivePoll((hidden) => runPollDelay(run, hidden), reload);
  // a live run's provisional samples are drawn as they arrive (running ones in aurora)
  const live = liveRunState(run);
  const showGrid = ready || (live !== null && run.samples.length > 0);

  // what loads after the run, each on its own, members only: the baseline, the run's tags and (a study's audit
  // run) the studies list whose `seen` and `blind` the study door and the findings' veil ask
  const baseline = useBaseline(run.slug, !share && ready);
  const tags = useTags(share ? null : { target_type: "run", target_id: run.slug });
  const audit = !share && run.study?.role === "audit";
  const studies = useAsync(() => (audit ? api.studies(run.project).then((r) => r.items) : Promise.resolve(null)), [run.project, audit]);
  const findings = findingsState(run, audit ? (studies.data ?? undefined) : null, Boolean(share));
  const reloadStudies = studies.reload;
  // the veil lifts at once: the run (its findings and the files' `veiled`) and `seen` come back together
  const shown = () => {
    reload();
    reloadStudies();
  };
  const veil = run.study ? <Veil study={run.study.slug} label="Shows the auditor's conclusions" button="Show the findings" blindLink onShown={shown} /> : null;
  useRunHash(run, findings);

  const [params, setParams] = useSearchParams();
  const wanted = params.get("health");
  const level = levelFromParam(wanted) ?? null;
  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (value) out.set(key, value);
        else out.delete(key);
        return out;
      },
      { replace: true },
    );
  // the counted header's levels: the grid's health filter, on the Samples tab, keeping any cell or tag narrowing
  const setLevel = (next: HealthLevel | null) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next) out.set("health", levelParam(next));
        else out.delete("health");
        out.delete("tab");
        return out;
      },
      { replace: true },
    );
  // the grid's axes: picked here (`?grid_rows=&grid_cols=`, a run with factors), else the project's or the run's
  const factors = run.factors ?? [];
  const choice: GridChoice = { factors, wanted: { rows: params.get("grid_rows"), cols: params.get("grid_cols") } };
  // while the project's grid settings load: the grid's shape without them (an L2 run's factors, else scenario ×
  // condition), what the grid draws unless the project picked other axes
  const guess = project.loading && !project.data ? sampleGrid(run.samples, run.layout, null, choice) : null;
  const axes = gridAxes(run.layout, grid, choice);
  const setAxis = (which: "rows" | "cols", next: AxisKey) => {
    const other = which === "rows" ? axes.cols.key : axes.rows.key;
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        // picking the other axis's key swaps the two
        out.set(which === "rows" ? "grid_rows" : "grid_cols", next);
        out.set(which === "rows" ? "grid_cols" : "grid_rows", next === other ? (which === "rows" ? axes.rows.key : axes.cols.key) : other);
        return out;
      },
      { replace: true },
    );
  };
  // one scenario × condition (Compare runs links here as "Head samples ›" and "Base samples ›")
  const scenario = params.get("scenario");
  const condition = params.get("condition");
  // a Results cell's samples (`?ids=`), when they are not one scenario and condition
  const ids = readIds(params.get("ids"));
  const narrowed = scenario || condition || ids;
  // `?tag=`: the samples that carry it, on themselves or on a branch or message inside (the API says which)
  const tag = share ? null : params.get("tag");
  const tagged = useAsync(() => (tag ? api.runSamples(run.slug, { tag }).then((p) => new Set(p.items.map((s) => s.id))) : Promise.resolve(null)), [run.slug, tag], { keepPrevious: true });
  const inCell = narrowed ? run.samples.filter((s) => (!scenario || s.scenario === scenario) && (!condition || s.condition === condition) && (!ids || ids.includes(s.id))) : run.samples;
  const tagFiltered = tag && tagged.data ? inCell.filter((s) => tagged.data!.has(s.id)) : inCell;
  // a ready run (one closed as partial keeps its samples' live state) has no running samples: none is drawn so;
  // a run that is not ready has no scores yet (a provisional sample's is not the record): its stars and their
  // names show none, and a finished sample is a dim disc ("no health yet")
  const samples = ready
    ? tagFiltered.some((s) => s.live_state)
      ? tagFiltered.map((s) => (s.live_state ? { ...s, live_state: null } : s))
      : tagFiltered
    : tagFiltered.map((s) => (s.score ? { ...s, score: null } : s));
  const widen = () =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.delete("scenario");
        out.delete("condition");
        out.delete("ids");
        return out;
      },
      { replace: true },
    );
  const narrowLabel = ids && !scenario && !condition ? `${ids.length} samples of a results cell` : [scenario, condition].filter(Boolean).join(" / ");
  // runs that orbit_audit never read have no interventions (runs parsed before adapters may)
  const audited = Boolean(run.adapters?.orbit_audit) || (!Object.keys(run.adapters ?? {}).length && (run.layout ?? "mae") === "mae");
  const tabs: TabItem<RunTab>[] = [
    { id: "samples", label: "Samples", count: run.samples.length },
    ...(ready && run.measures?.length ? [{ id: "results" as const, label: "Results" }] : []),
    ...(audited && !share && ready ? [{ id: "interventions" as const, label: "Interventions", count: run.interventions.applied + run.interventions.rejected }] : []),
    { id: "files", label: "Files", count: run.files.length },
  ];
  const wantedTab = params.get("tab") as RunTab | null;
  const tab: RunTab = tabs.some((t) => t.id === wantedTab) ? wantedTab! : "samples";
  // a cell's link opens the Samples tab with its filters; the Results tab's own keys stay for the way back
  const setTab = (next: RunTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "samples") out.delete("tab");
        else out.set("tab", next);
        if (next === "results") for (const k of ["scenario", "condition", "ids"]) out.delete(k);
        return out;
      },
      { replace: true },
    );
  // what the stars are coloured by (`?colour=`, health by default)
  const measures = run.measures ?? [];
  // nothing to colour a run by until it is ready: a live run's provisional scores are not the record (spec 21 §1)
  const colours = ready ? gridColours(run.samples, Boolean(run.health), audited, measures) : [];
  const colour = pickGridColour(params.get("colour"), colours);
  const setColour = (next: GridColour) => setParam("colour", next === colours[0] ? null : next);
  // by score: each sample's headline score, or one agent's value of a measure (`?score=&target=`)
  const headline = run.samples.some((s) => s.score);
  const measure = colour === "score" ? pickScoreMeasure(params.get("score"), measures, headline) : null;
  const values = useAsync(() => (measure && ready ? measureValues(reader, run.slug, measure) : Promise.resolve(null)), [measure, ready, run.slug, reader], { keepPrevious: true });
  const targets = values.data ? scoreTargets(values.data) : [];
  const target = targets.find((t) => t === params.get("target")) ?? targets[0] ?? null;
  const scored = measure && target && values.data ? { measure, target, values: new Map(values.data.map((s) => [s.id, s.agent_values ?? {}])) } : null;
  // the constellation: its selected star (the sample last opened from this run in this tab), whose presence
  // also skips the stars' arrival, and the readout line a hovered or focused star's facts go to
  // (read again when the page moves to another run, which keeps this component)
  const visit = useRef<{ slug: string; selected: number | null; arrival: MutableRefObject<boolean> } | null>(null);
  if (visit.current?.slug !== run.slug) {
    const last = readLastSample(run.slug);
    visit.current = { slug: run.slug, selected: last, arrival: { current: last === null } };
  }
  const { selected, arrival } = visit.current;
  const readout = useGridReadout();
  const shownCount = level ? samples.filter((s) => s.health?.level === level).length : samples.length;
  const canPick = ready && run.samples.length > 1;
  const startPick = () => {
    setTab("samples");
    setPicking(true);
  };
  const stopPick = () => {
    setPicking(false);
    setPicked([]);
    // back to the menu that started it
    window.setTimeout(() => document.querySelector<HTMLElement>(".run-head .overflow-menu > summary")?.focus(), 0);
  };

  const pin = usePin(run, reload);
  const report = run.files.find((f) => f.kind === "report" && !f.veiled);
  const reportTo = report ? (reportHref(run.slug, report) ?? undefined) : undefined;
  const runs = (rest = "") => projectPath(run.project, rest);
  const rulesHref = !share && run.health && ready ? runs("/settings/health") : null;
  const searchTo = runs(`/search?run=${encodeURIComponent(run.slug)}`);
  const interventionsTo = runs(`/interventions?run=${encodeURIComponent(run.slug)}`);
  const shareRun = () => document.querySelector<HTMLButtonElement>(".run-head .share-button")?.click();
  // after the menu has closed and given focus back to ⋯, so the dialog returns focus there
  const later = (which: "reproduce" | "manifest" | "tag") => () => window.setTimeout(() => setOpened(which), 0);
  const overflow: MenuEntry[] = share
    ? []
    : [
        ...(canPick ? [{ label: "Compare two samples…", icon: "swap" as const, onSelect: startPick }] : []),
        ...(ready ? [{ label: "Reproduce…", icon: "terminal" as const, onSelect: later("reproduce") }] : []),
        ...(reportTo ? [{ label: "Open report", icon: "external" as const, to: reportTo }] : []),
        ...(run.manifest ? [{ label: "Show the upload manifest", icon: "info" as const, onSelect: later("manifest") }] : []),
        ...(run.files.length ? [{ label: "Download files", icon: "arrow-down" as const, onSelect: () => setTab("files") }] : []),
        { label: "Add a tag…", icon: "plus", onSelect: later("tag") },
        "separator",
        { label: "Search this run", icon: "search", to: searchTo },
        ...(audited ? [{ label: "Interventions of this run", icon: "filter" as const, to: interventionsTo }] : []),
        ...(extra.length ? (["separator"] as MenuEntry[]) : []),
        ...extra.map((a): MenuEntry => ({ label: a.label, icon: a.icon, kbd: a.kbd, disabled: a.disabled, onSelect: a.run, to: a.to, href: a.href })),
      ];
  const base = baseline.data?.base;
  const palette: PaletteAction[] = share
    ? []
    : [
        ...(base ? [{ id: "run.compare", label: `Compare this run with ${baseRef(base)}`, icon: "columns" as const, to: `/runs/${encodeURIComponent(run.slug)}/compare` }] : []),
        ...(canPick ? [{ id: "run.compare-samples", label: "Compare two samples of this run", icon: "swap" as const, run: startPick }] : []),
        ...(ready ? [{ id: "run.reproduce", label: "Reproduce this run", icon: "terminal" as const, run: () => setOpened("reproduce") }] : []),
        ...(ready && project.data ? [{ id: "run.share", label: "Share this run", icon: "share" as const, run: shareRun }] : []),
        ...(pin.can ? [{ id: "run.pin", label: run.pinned ? "Unpin this run" : "Pin this run", icon: "pin" as const, disabled: pin.busy, run: () => void pin.toggle(!run.pinned) }] : []),
        ...(run.manifest ? [{ id: "run.manifest", label: "Show the upload manifest", icon: "info" as const, run: () => setOpened("manifest") }] : []),
        ...(run.files.length ? [{ id: "run.download", label: "Download this run's files", icon: "arrow-down" as const, run: () => setTab("files") }] : []),
        ...(reportTo ? [{ id: "run.report", label: "Open this run's report", icon: "external" as const, to: reportTo }] : []),
        { id: "run.tag", label: "Add a tag to this run", icon: "plus", run: () => setOpened("tag") },
        { id: "run.search", label: "Search this run", icon: "search", to: searchTo },
        ...(audited ? [{ id: "run.interventions", label: "Show this run's interventions", icon: "filter" as const, to: interventionsTo }] : []),
        ...(rulesHref ? [{ id: "run.health-rules", label: "Edit health rules", icon: "gear" as const, to: rulesHref }] : []),
      ];
  usePaletteActions(palette);

  const tagsNode = share ? null : <DetailsTags run={run} tags={tags.data} />;
  const details = useMemo(
    () =>
      runDetails({
        run,
        findings: findings === "veiled" ? veil : findings,
        rulesHref,
        tags: tagsNode,
        onManifest: run.manifest ? () => setOpened("manifest") : null,
        closed: Boolean(share),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the veil and the tags node are drawn from these
    [run, findings, rulesHref, tags.data, share],
  );
  const aside = (part: "all" | "look" | "rest", flow = false) => (
    <RunAside run={run} part={part} flow={flow} studies={audit ? studies.data : null} findings={findings} veil={veil} rulesHref={rulesHref} details={share ? details : undefined} />
  );
  const comments = share?.info.include_comments ? <SharedComments run={run} /> : null;
  const panelId = "run-tab";
  return (
    <>
      {share ? null : <RunPanel run={run} details={details} />}
      <RunBand
        run={run}
        project={project.data ?? null}
        overflow={overflow}
        pin={pin.can ? <IconToggle icon="pin" label="Pin" pressedLabel="Pinned" pressed={run.pinned} onToggle={(next) => void pin.toggle(next)} showLabel={false} disabled={pin.busy} className="run-pin-toggle" /> : null}
        level={level}
        onLevel={setLevel}
        audited={audited}
        // on an error the tags line is left out, not held
        tags={tags.error ? [] : tags.data}
        baseline={baseline}
      />
      {opened === "reproduce" ? <ReproduceDialog run={run.slug} onClose={() => setOpened(null)} /> : null}
      {opened === "manifest" && run.manifest ? <ManifestDialog manifest={run.manifest} onClose={() => setOpened(null)} /> : null}
      {share ? null : <AddTagDialog project={run.project} targetType="run" targetId={run.slug} label="this run" open={opened === "tag"} onClose={() => setOpened(null)} />}
      {/* narrow: the aside's sections above the tab row; phones: Needs a look there, the rest after the panel */}
      {!wide && !share ? (phone ? aside("look") : aside("all", true)) : null}
      {/* the tab row spans the page; the tab panel and the aside sit side by side under it (wide) */}
      <div className="run-sticky">
        <div className="grid-tab-row">
          <Tabs items={tabs} value={tab} onChange={setTab} label="Run" panelId={panelId} className="run-tabs" />
          {tab === "samples" && ready && run.samples.length > 0 && !picking ? (
            <GridView
              colours={colours}
              colour={colour}
              onColour={setColour}
              measures={measures}
              headline={headline}
              measure={measure}
              onMeasure={(next) => setParam("score", next)}
              targets={targets}
              target={target}
              onTarget={(next) => setParam("target", next === targets[0] ? null : next)}
              axes={factors.length ? axes : null}
              axisOptions={axisOptions(run.layout, factors)}
              onAxis={setAxis}
              project={share ? null : run.project}
              tag={tag}
              onTag={(next) => setParam("tag", next)}
              scored={scored}
            />
          ) : null}
        </div>
        {tab === "samples" && ready && run.samples.length ? (
          <div className="grid-toolbar">
            {picking ? (
              <PickBar selected={picked.map((id) => run.samples.find((s) => s.id === id)).filter((s): s is SampleSummary => s !== undefined)} onCancel={stopPick} />
            ) : (
              <>
                {narrowed ? (
                  <FilterChip active onRemove={widen} removeLabel="Show every scenario and condition" className="grid-cell-chip" title={ids && !scenario && !condition ? "The samples of one cell of the Results tab" : "The samples of one scenario and condition"}>
                    <span className="mono">{narrowLabel}</span>
                  </FilterChip>
                ) : null}
                {tag ? (
                  <FilterChip active onRemove={() => setParam("tag", null)} removeLabel={`Stop filtering by the tag ${tag}`} count={tagged.data ? samples.length : undefined} className="grid-tag-chip" title="Samples that carry this tag, or hold a branch or message that does">
                    <span className="mono">tag:{tag}</span>
                  </FilterChip>
                ) : null}
                {level ? (
                  <FilterChip active onRemove={() => setLevel(null)} removeLabel={`Show every sample, not only the ${LEVEL_LABEL[level]} ones`} className="grid-level-chip">
                    <LevelStar level={level} />
                    {LEVEL_LABEL[level]}
                  </FilterChip>
                ) : null}
                {narrowed || tag || level ? <span className="grid-shown mono num">{shownCount} shown</span> : null}
                <GridReadout readout={readout}>
                  <GridLegend colour={colour} generic={run.layout === "inspect" || run.layout === "single"} branched={run.samples.some((s) => s.branches > 1)} measure={measure} target={target} values={values.error ? "failed" : values.data ? "ready" : "loading"} />
                </GridReadout>
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="run-layout">
        <div className="run-main">
          <section className="run-tab-section" aria-label="Samples, results, interventions and files">
            <div className="run-tab-panel" role="tabpanel" id={`${panelId}-${tab}`} aria-labelledby={tabId(panelId, tab)}>
              {tab === "samples" ? (
                <>
                  {showGrid ? (
                    guess ? (
                      <GridSkeleton rows={Math.min(8, guess.rows.length || 3)} cols={guess.cols.length || 3} />
                    ) : tag && tagged.error ? (
                      <ErrorBox error={tagged.error} onRetry={tagged.reload} />
                    ) : tag && !tagged.data ? (
                      <GridSkeleton />
                    ) : !run.samples.length ? (
                      <EmptyState drawing="first" title="No samples in this run" />
                    ) : tag && !samples.length ? (
                      <p className="muted small tab-empty">
                        No sample carries the tag <span className="mono">{tag}</span>.{" "}
                        <button type="button" className="link-button" onClick={() => setParam("tag", null)}>
                          Show every sample
                        </button>
                      </p>
                    ) : narrowed && !samples.length ? (
                      <p className="muted small tab-empty">
                        No samples in <span className="mono">{narrowLabel}</span>.{" "}
                        <button type="button" className="link-button" onClick={widen}>
                          Show every sample
                        </button>
                      </p>
                    ) : (
                      <StarGrid key={run.slug} samples={samples} layout={run.layout} grid={grid} choice={choice} level={level} narrowed={Boolean(narrowed)} pick={pick} colour={colour} scored={scored} tag={tag && tagged.data ? tag : null} selected={selected} arrival={arrival} onReadout={readout.onReadout} run={run} />
                    )
                  ) : (
                    <p className="muted small tab-empty">
                      {run.status === "failed"
                        ? "No samples: the run could not be parsed. The uploaded files are kept."
                        : live === "running"
                          ? "No samples yet: they appear here as they start."
                          : live === "stalled"
                            ? "No samples arrived before the stream went quiet."
                            : stalled
                              ? "No samples: the upload never finished."
                              : "Samples appear once parsing finishes."}
                    </p>
                  )}
                  {ready && factors.length ? <FactorNote factors={factors} /> : null}
                </>
              ) : tab === "results" ? (
                <ResultsTab run={run} onLanded={setResultsLanded} />
              ) : tab === "interventions" ? (
                <RunInterventions run={run} />
              ) : (
                <Files run={run} />
              )}
            </div>
          </section>
          {/* a share link's comments: under the tab panel (wide), after the aside's sections (narrower) */}
          {wide ? comments : null}
        </div>
        {wide ? aside("all") : null}
      </div>
      {/* phones: the rest of the aside after the panel waits for the Results table, which is taller than its
          placeholder, so the sections are not drawn only to be pushed down when it lands */}
      {!wide ? (phone && !share ? (tab !== "results" || resultsLanded ? aside("rest") : null) : share ? aside("all", !phone) : null) : null}
      {!wide ? comments : null}
    </>
  );
}

/**
 * Where a run sits, as Compare runs and a report view have it: its project, the project's runs and the run, its
 * PR a chip after its name (never a level of its own). On a page of the run itself (`here`) the run is the last
 * crumb and the chip links to the runs of that PR; elsewhere the run's crumb links to the run. A share link's
 * page has the project and the run as text.
 */
export function runCrumbs(
  run: { slug: RunSummary["slug"]; name: RunSummary["name"]; pr: RunSummary["pr"]; project: RunSummary["project"]; study?: RunSummary["study"] },
  project: string,
  { links, here }: { links: boolean; here: boolean },
): (Crumb & { title?: string | false })[] {
  const pr = run.pr ? (
    links && here ? (
      <Link className="crumb-pr num" to={runsPath(run.project, `?pr=${run.pr}`)} title={`The runs of PR #${run.pr}`}>
        #{run.pr}
      </Link>
    ) : (
      <span className="crumb-pr num">#{run.pr}</span>
    )
  ) : null;
  return [
    { label: project, to: links ? projectPath(run.project) : undefined },
    ...(links ? [{ label: "Runs", to: runsPath(run.project), title: false as const }] : []),
    // a run of an L2 study: back to the study (spec 12 §12.1)
    // (a share link reaches its run's study too, read-only)
    ...(run.study ? [{ label: run.study.name, to: `/studies/${encodeURIComponent(run.study.slug)}`, title: `Study ${run.study.name}` }] : []),
    {
      label: (
        <>
          <span className="run-crumb-name">{run.name || run.slug}</span>
          {pr}
        </>
      ),
      to: links && !here ? `/runs/${encodeURIComponent(run.slug)}` : undefined,
      // titled as the run page is: its name, else "Run <slug>"
      title: run.name || `Run ${run.slug}`,
    },
  ];
}

/** A run that is not there (deleted, or in a project the caller cannot open): a calm page, not an error. */
export function RunNotFound({ title = "Run not found", children }: { title?: string; children?: ReactNode }) {
  return <ItemNotFound title={title}>{children}</ItemNotFound>;
}

/** Still shapes of the page while the run loads: the band, the tab row and the grid. */
function RunSkeleton() {
  return (
    <>
      <RunBandSkeleton />
      <div className="run-sticky run-sticky-skeleton" aria-hidden="true">
        <div className="grid-tab-row">
          <span className="skeleton run-skeleton-tabs" />
        </div>
      </div>
      <GridSkeleton />
    </>
  );
}

export function RunPage() {
  const { slug = "" } = useParams();
  const reader = useReader();
  const share = useShare();
  const me = useMe();
  const run = useAsync((signal) => reader.run(slug, signal), [slug, reader]);
  const data = run.data?.slug === slug ? run.data : undefined;
  const notFound = run.error instanceof ApiError && run.error.status === 404;
  const arrive = useArrival(data !== undefined, slug);
  // As the server titles the page for link previews: the run's name (else its slug), then its project.
  useDocumentTitle(notFound ? "Run not found" : data?.name || `Run ${slug}`, [share ? share.info.project.name : data && projectName(me, data.project)]);
  if (notFound) {
    return (
      <div className="page page-reading">
        <RunNotFound />
      </div>
    );
  }
  return (
    <div className="page run-page">
      {data ? (
        <div className={cx("run-body", arrive)}>
          <RunBody run={data} reload={run.reload} />
        </div>
      ) : run.error ? (
        <>
          <RunBandSkeleton />
          <ErrorBox error={run.error} onRetry={run.reload} />
        </>
      ) : (
        <RunSkeleton />
      )}
    </div>
  );
}
