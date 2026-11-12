import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type Factor, type Finding, type HealthLevel, type RunDetail, type RunSummary, type SampleSummary } from "../api";
import { RunStatusBadge } from "../components/Badges";
import { useCloseThen } from "../components/closing";
import { Comments } from "../components/Comments";
import { HealthBadge, HealthIcon } from "../components/Health";
import { ReproduceDialog } from "../components/Reproduce";
import { ScopedLink } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { useProjectTags } from "../components/Highlights";
import { TargetTags, useTags } from "../components/Tags";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { LevelStar } from "../components/Stars";
import { Async, ErrorBox } from "../components/States";
import { Badge, Button, Callout, Dialog, DisclosureIcon, FilterChip, IconToggle, Menu, OverflowMenu, PageHeader, Popover, Tabs, tabId, useToast, type Crumb, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { adapterBadges, axisOptions, gridAxes, type AxisKey, type GridChoice } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { formatBytes, formatDate, plural, pretty, timeAgo } from "../lib/format";
import { ciLabel } from "../lib/github";
import { gridColours, pickGridColour, pickScoreMeasure, readLastSample, scoreTargets, type GridColour } from "../lib/grid";
import { LEVELS } from "../lib/health";
import { compareHref } from "../lib/links";
import { canPin, projectName, projectPath } from "../lib/projects";
import { provenance } from "../lib/provenance";
import { breakable } from "../lib/wrap";
import { AuditTable } from "./InterventionsPage";
import { ItemNotFound } from "./NotFound";
import { GridLegend, GridView } from "./run/GridView";
import { HealthPanel } from "./run/HealthPanel";
import { ResultsTab } from "./run/ResultsTab";
import { GridReadout, GridSkeleton, StarGrid, useGridReadout } from "./run/StarGrid";
import { readIds } from "../lib/results";

/** The parser's message without its "parse failed:" lead-in, which the callout's title already says. */
function parseError(error: string | null | undefined): string {
  return (error ?? "").replace(/^\s*parse failed:\s*/i, "") || "No details recorded.";
}

/** The grid chips, worst first. */
const CHIP_LEVELS: readonly HealthLevel[] = ["dirty", "notice", "clean"];

/** Every sample's values of one measure (`?values=`), all pages. */
async function measureValues(reader: ReturnType<typeof useReader>, slug: string, measure: string): Promise<SampleSummary[]> {
  const out: SampleSummary[] = [];
  for (;;) {
    const page = await reader.runSamples(slug, { values: measure, limit: 500, offset: out.length });
    out.push(...page.items);
    if (!page.items.length || out.length >= page.total) return out;
  }
}

/** Which factors the run's variants vary and where each came from (`RunDetail.factors`): the grid's axes say
 * what they found, never a guess left unsaid. */
function FactorNote({ factors }: { factors: Factor[] }) {
  const fallback = factors.length === 1 && factors[0]!.key === "variant";
  return (
    <p className="small muted grid-factors">
      {fallback ? "No factors found: " : `${factors.length === 1 ? "Factor" : "Factors"} found: `}
      {factors.map((f, i) => (
        <span key={f.key}>
          {i ? " · " : null}
          <strong className="mono">{f.label}</strong> ({f.values.map((v) => v.label).join(", ")}) from {f.source}
        </span>
      ))}
    </p>
  );
}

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
          {run.files.map((f) => (
            <tr key={f.path}>
              <td className="file-path">
                <a href={reader.fileUrl(run.slug, f.path)} target={f.kind === "report" ? "_blank" : undefined} rel="noopener noreferrer" className="mono small" title={f.path}>
                  {breakable(f.path)}
                </a>
              </td>
              <td>
                <Badge variant="outline" size="sm">
                  {f.kind}
                </Badge>
              </td>
              <td className="num small">{formatBytes(f.size)}</td>
            </tr>
          ))}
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

function Warnings({ warnings }: { warnings: string[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // a link to #run-warnings (from a sample's health flags) opens them once the run has loaded
  useEffect(() => {
    if (window.location.hash !== "#run-warnings" || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: "center" });
  }, []);
  if (!warnings.length) return null;
  return (
    <details ref={ref} className="notice notice-warn run-warnings" role="status" id="run-warnings">
      <summary>
        <DisclosureIcon />
        <strong>{plural(warnings.length, "parse warning")}</strong>: some events were skipped or could not be attributed, so branch and authorship display may be incomplete.
      </summary>
      <ul className="small">
        {warnings.map((w, i) => (
          <li key={i} className="mono">
            {w}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) return null;
  return (
    <section className="panel" aria-labelledby="findings-heading">
      <h2 id="findings-heading" className="panel-title">
        Findings
      </h2>
      <ul className="findings">
        {findings.map((f, i) => (
          <li key={i}>
            {f.title ? <strong>{f.title}</strong> : null}
            {f.body ? <p className="small">{f.body}</p> : null}
            {!f.title && !f.body ? <pre className="code small">{pretty(f)}</pre> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Pin or unpin the run (uploaders): an icon toggle in the header. */
function PinToggle({ run, onChange }: { run: RunDetail; onChange: () => void }) {
  const me = useMe();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!canPin(me, run.project)) return null;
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
  return <IconToggle icon="pin" label="Pin" pressedLabel="Pinned" pressed={run.pinned} onToggle={toggle} showLabel={false} disabled={busy} className="run-pin-toggle" />;
}

/** The GitHub Actions run that uploaded `run`, linked to it on GitHub (plain text on a share link's page,
 * which links nothing outside what was shared). */
function CiSourceLink({ run }: { run: RunDetail }) {
  const share = useShare();
  const label = ciLabel(run.source);
  const url = run.source?.via === "ci" && !share ? run.source.url : null;
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  ) : (
    <>{label}</>
  );
}

/** "Compare…": with the baseline run (Compare runs), or two samples of this one (the grid's tick boxes). */
function CompareMenu({ href, canPick, onPick }: { href: string; canPick: boolean; onPick: () => void }) {
  const items: MenuEntry[] = [
    { label: "With the baseline run", icon: "columns", to: href },
    ...(canPick ? [{ label: "Two samples of this run…", icon: "swap" as const, onSelect: onPick }] : []),
  ];
  return (
    <Popover label="Compare…" className="run-compare-menu" panelClassName="overflow-menu-panel run-compare-panel" menu title="Compare this run with its baseline, or two of its samples">
      {(close) => <Menu items={items} onClose={close} label="Compare" />}
    </Popover>
  );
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

/** The grid's health chips: every sample, or one level (worst first), with counts. */
function HealthChips({ value, counts, onChange }: { value: HealthLevel | null; counts: Record<HealthLevel, number>; onChange: (level: HealthLevel | null) => void }) {
  const total = LEVELS.reduce((n, l) => n + counts[l], 0);
  return (
    <div className="health-chips chip-list" role="group" aria-label="Show samples">
      <FilterChip active={value === null} count={total} onClick={() => onChange(null)}>
        All
      </FilterChip>
      {CHIP_LEVELS.map((level) => (
        <FilterChip key={level} active={value === level} count={counts[level]} className={`health-chip health-chip-${level}`} onClick={() => onChange(value === level ? null : level)}>
          <HealthIcon level={level} />
          {level}
        </FilterChip>
      ))}
    </div>
  );
}

/** The run's own tags under its header, with "Tag" to add one. */
function RunTags({ run }: { run: RunDetail }) {
  const tags = useTags({ target_type: "run", target_id: run.slug });
  const vocabulary = useProjectTags(run.project);
  return (
    <div className="run-tags">
      <TargetTags project={run.project} targetType="run" targetId={run.slug} tags={tags.data ?? []} vocabulary={vocabulary.data} label="this run" />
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

type RunTab = "samples" | "results" | "interventions" | "files";

/** The meta line under the run's title: commit, branch, who uploaded it and how, when, its size and frameworks. */
function runMeta(run: RunDetail, runs: (query?: string) => string): ReactNode[] {
  const facts = new Map(provenance(run.manifest));
  const tree = facts.get("Working tree");
  const frameworks = adapterBadges(run.adapters)
    .filter((b) => b.name !== "agents")
    .map((b) => b.label);
  return [
    run.sha ? (
      <ScopedLink key="sha" className="mono" to={runs(`?pr=${run.pr ?? ""}&sha=${run.sha}`)} title={`The runs of commit ${run.sha}`}>
        {run.short_sha ?? run.sha.slice(0, 7)}
      </ScopedLink>
    ) : null,
    run.branch ? (
      <span key="branch" className="run-meta-branch" title="Branch">
        {run.branch}
      </span>
    ) : null,
    ciLabel(run.source) ? <CiSourceLink key="via" run={run} /> : run.uploader ? <span key="uploader">{run.uploader}</span> : null,
    <span key="when" title={formatDate(run.created_at)}>
      {timeAgo(run.created_at)}
    </span>,
    <span key="size" className="num">
      {formatBytes(run.bytes)}
    </span>,
    frameworks.length ? <span key="fw">{frameworks.join(" + ")}</span> : null,
    tree && tree !== "clean" ? (
      <strong key="tree" className="warn-text" title="The working tree had uncommitted changes when the run was uploaded">
        uncommitted changes
      </strong>
    ) : null,
  ];
}

function RunBody({ run, reload }: { run: RunDetail; reload: () => void }) {
  const me = useMe();
  const share = useShare();
  const reader = useReader();
  const navigate = useNavigate();
  useEnterProject(run.project);
  useShortcuts(runShortcuts(navigate, run.project, run.slug));
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [reproducing, setReproducing] = useState(false);
  const [manifest, setManifest] = useState(false);
  const pick = picking ? { selected: picked, toggle: (id: number) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-2))) } : undefined;
  // The project's grid (settings.grid), else the run layout's; a project that cannot be read keeps the default.
  // A share link carries its project's grid.
  const project = useAsync(() => (share ? Promise.resolve(null) : api.project(run.project)), [run.project, share]);
  const grid = share ? share.info.project.grid : (project.data?.settings.grid ?? null);
  const runs = (query = "") => projectPath(run.project, query);
  const pending = run.status !== "ready" && run.status !== "failed";
  const stalled = pending && Boolean(run.stalled);
  const ready = run.status === "ready";
  // Only the uploader's own re-run resumes the upload; anyone else's starts a second run.
  const resumer = me && run.uploader === me.login ? "You can" : run.uploader ? `${run.uploader} can` : "Its uploader can";
  useEffect(() => {
    if (!pending) return;
    // A stalled upload is checked rarely: it only moves again if someone re-runs the upload.
    const t = setInterval(reload, stalled ? 60_000 : 3000);
    return () => clearInterval(t);
  }, [pending, stalled, reload]);
  // a link to #health (a CI check's details) lands on the panel once the run has loaded
  useEffect(() => {
    if (window.location.hash !== "#health") return;
    document.getElementById("health")?.scrollIntoView({ block: "start" });
  }, []);
  const report = run.files.find((f) => f.kind === "report");
  const [params, setParams] = useSearchParams();
  const wanted = params.get("health");
  const level = LEVELS.includes(wanted as HealthLevel) ? (wanted as HealthLevel) : null;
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
  const setLevel = (next: HealthLevel | null) => setParam("health", next);
  // the grid's axes: picked here (`?grid_rows=&grid_cols=`, a run with factors), else the project's or the run's
  const factors = run.factors ?? [];
  const choice: GridChoice = { factors, wanted: { rows: params.get("grid_rows"), cols: params.get("grid_cols") } };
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
  const tagged = useAsync(() => (tag ? api.runSamples(run.slug, { tag }).then((p) => new Set(p.items.map((s) => s.id))) : Promise.resolve(null)), [run.slug, tag]);
  const inCell = narrowed ? run.samples.filter((s) => (!scenario || s.scenario === scenario) && (!condition || s.condition === condition) && (!ids || ids.includes(s.id))) : run.samples;
  const samples = tag && tagged.data ? inCell.filter((s) => tagged.data!.has(s.id)) : inCell;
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
  const levelCounts = Object.fromEntries(LEVELS.map((l) => [l, samples.filter((s) => s.health?.level === l).length])) as Record<HealthLevel, number>;
  // what the chips are coloured by (`?colour=`, health by default)
  const measures = run.measures ?? [];
  const colours = gridColours(run.samples, Boolean(run.health), audited, measures);
  const colour = pickGridColour(params.get("colour"), colours);
  const setColour = (next: GridColour) => setParam("colour", next === colours[0] ? null : next);
  // by score: each sample's headline score, or one agent's value of a measure (`?score=&target=`)
  const headline = run.samples.some((s) => s.score);
  const measure = colour === "score" ? pickScoreMeasure(params.get("score"), measures, headline) : null;
  const values = useAsync(() => (measure && ready ? measureValues(reader, run.slug, measure) : Promise.resolve(null)), [measure, ready, run.slug, reader]);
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
  const runCompareHref = `/runs/${encodeURIComponent(run.slug)}/compare`;
  const crumbs = runCrumbs(run, share ? share.info.project.name : projectName(me, run.project), { links: !share, here: true });
  const canPick = ready && run.samples.length > 1;
  const startPick = () => {
    setTab("samples");
    setPicking(true);
  };
  const stopPick = () => {
    setPicking(false);
    setPicked([]);
    // back to the menu that started it
    window.setTimeout(() => document.querySelector<HTMLElement>(".run-compare-menu > summary")?.focus(), 0);
  };
  const overflow: MenuEntry[] = [
    ...(ready && !share ? [{ label: "Reproduce…", icon: "terminal" as const, onSelect: () => setReproducing(true) }] : []),
    ...(report ? [{ label: "Open report", icon: "external" as const, href: reader.fileUrl(run.slug, report.path) }] : []),
    ...(run.manifest ? [{ label: "Upload manifest", icon: "info" as const, onSelect: () => setManifest(true) }] : []),
    ...(run.files.length ? [{ label: "Download files", icon: "arrow-down" as const, onSelect: () => setTab("files") }] : []),
    ...(share
      ? []
      : ([
          "separator",
          { label: "Search this run", icon: "search", to: runs(`/search?run=${encodeURIComponent(run.slug)}`) },
          ...(audited ? [{ label: "Interventions of this run", icon: "filter" as const, to: runs(`/interventions?run=${encodeURIComponent(run.slug)}`) }] : []),
        ] as MenuEntry[])),
  ];
  const panelId = "run-tab";
  return (
    <>
      <PageHeader
        className="run-head"
        crumbs={crumbs}
        title={run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>}
        badges={
          <>
            {" "}
            {!ready || run.stalled ? <RunStatusBadge status={run.status} stalled={run.stalled} /> : null}
            {run.health && ready ? <HealthBadge level={run.health.level} /> : null}
          </>
        }
        pin={share ? undefined : <PinToggle run={run} onChange={reload} />}
        actions={
          share ? undefined : (
            <>
              {ready ? <CompareMenu href={runCompareHref} canPick={canPick} onPick={startPick} /> : null}
              {project.data && ready ? <ShareButton project={project.data} targetType="run" targetId={run.slug} /> : null}
            </>
          )
        }
        overflow={overflow.some((item) => item !== "separator") ? <OverflowMenu items={overflow} label="More run actions" /> : undefined}
        meta={runMeta(run, runs)}
      />
      {share ? null : <RunTags run={run} />}
      {reproducing ? <ReproduceDialog run={run.slug} onClose={() => setReproducing(false)} /> : null}
      {manifest && run.manifest ? <ManifestDialog manifest={run.manifest} onClose={() => setManifest(false)} /> : null}
      {run.status === "failed" ? <ErrorBox title="This run could not be parsed" mono error={new Error(parseError(run.error))} /> : null}
      {run.reindex_error ? (
        <Callout tone="notice" role="status" title="Re-parsing this run failed" className="run-callout">
          It still shows the data from its previous parse. <span className="mono small">{run.reindex_error}</span>
        </Callout>
      ) : null}
      <Warnings warnings={run.warnings ?? []} />
      {stalled ? (
        <Callout tone="notice" role="status" title="This upload stalled" className="run-callout">
          Nothing has arrived for over an hour, so it was probably interrupted. {resumer} resume it by running the same <code>cosmos upload</code> again; an abandoned upload is deleted automatically.
        </Callout>
      ) : pending ? (
        <Callout tone="info" role="status" className="run-callout">
          This run is <strong>{run.status}</strong>. The page refreshes when it is ready.
        </Callout>
      ) : null}
      <HealthPanel run={run} compareHref={runCompareHref} rulesHref={runs("/settings/health")} />
      <div className="run-layout">
        <section className="run-main" aria-label="Samples, results, interventions and files">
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
          <div className="run-tab-panel" role="tabpanel" id={`${panelId}-${tab}`} aria-labelledby={tabId(panelId, tab)}>
            {tab === "samples" ? (
              <>
                {ready && run.samples.length ? (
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
                          <FilterChip active onRemove={() => setLevel(null)} removeLabel={`Show every sample, not only the ${level} ones`} className="grid-level-chip">
                            <LevelStar level={level} />
                            {level}
                          </FilterChip>
                        ) : null}
                        {narrowed || tag || level ? <span className="grid-shown mono num">{shownCount} shown</span> : null}
                        <GridReadout readout={readout}>
                          <GridLegend colour={colour} generic={run.layout === "inspect" || run.layout === "single"} measure={measure} target={target} values={values.error ? "failed" : values.data ? "ready" : "loading"} />
                        </GridReadout>
                        {/* until the counted header filters by level (18-C), the level chips stay here */}
                        {run.health && !level ? <HealthChips value={level} counts={levelCounts} onChange={setLevel} /> : null}
                      </>
                    )}
                  </div>
                ) : null}
                {ready ? (
                  project.loading && !project.data ? (
                    <GridSkeleton />
                  ) : tag && tagged.error ? (
                    <ErrorBox error={tagged.error} onRetry={tagged.reload} />
                  ) : tag && !tagged.data ? (
                    <GridSkeleton />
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
                    <StarGrid key={run.slug} samples={samples} layout={run.layout} grid={grid} choice={choice} level={level} narrowed={Boolean(narrowed)} pick={pick} colour={colour} scored={scored} tag={tag && tagged.data ? tag : null} selected={selected} arrival={arrival} onReadout={readout.onReadout} />
                  )
                ) : (
                  <p className="muted small tab-empty">
                    {run.status === "failed" ? "No samples: the run could not be parsed. The uploaded files are kept." : stalled ? "No samples: the upload never finished." : "Samples appear once parsing finishes."}
                  </p>
                )}
                {ready && factors.length ? <FactorNote factors={factors} /> : null}
              </>
            ) : tab === "results" ? (
              <ResultsTab run={run} />
            ) : tab === "interventions" ? (
              <RunInterventions run={run} />
            ) : (
              <Files run={run} />
            )}
          </div>
        </section>
        <div className="run-side">
          <Findings findings={run.findings ?? []} />
          {!share || share.info.include_comments ? <Comments targetType="run" targetId={run.slug} project={share ? undefined : run.project} /> : null}
        </div>
      </div>
    </>
  );
}

/**
 * Where a run sits, as a sample's page has it: its project, the project's runs and the run, its PR a chip after
 * its name (never a level of its own). On the run's own page (`here`) the run is the last crumb and the chip
 * links to the runs of that PR; elsewhere (Compare runs) the run's crumb links to the run. A share link's page
 * has the project and the run as text.
 */
export function runCrumbs(
  run: { slug: RunSummary["slug"]; name: RunSummary["name"]; pr: RunSummary["pr"]; project: RunSummary["project"]; study?: RunSummary["study"] },
  project: string,
  { links, here }: { links: boolean; here: boolean },
): (Crumb & { title?: string | false })[] {
  const runs = (query = "") => (links ? projectPath(run.project, query) : undefined);
  const pr = run.pr ? (
    links && here ? (
      <Link className="crumb-pr num" to={projectPath(run.project, `?pr=${run.pr}`)} title={`The runs of PR #${run.pr}`}>
        #{run.pr}
      </Link>
    ) : (
      <span className="crumb-pr num">#{run.pr}</span>
    )
  ) : null;
  return [
    { label: project, to: runs() },
    ...(links ? [{ label: "Runs", to: runs(), title: false as const }] : []),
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
export function RunNotFound({ title = "Run not found.", children }: { title?: string; children?: ReactNode }) {
  return <ItemNotFound title={title}>{children}</ItemNotFound>;
}

export function RunPage() {
  const { slug = "" } = useParams();
  const reader = useReader();
  const share = useShare();
  const me = useMe();
  const run = useAsync(() => reader.run(slug), [slug, reader]);
  const data = run.data?.slug === slug ? run.data : undefined;
  const notFound = run.error instanceof ApiError && run.error.status === 404;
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
    <div className="page">
      <Async state={run} rows={8}>
        {(data) => <RunBody run={data} reload={run.reload} />}
      </Async>
    </div>
  );
}
