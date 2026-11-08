import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type Factor, type Finding, type GridSettings, type HealthLevel, type RunDetail, type RunLayout, type RunSummary, type SampleSummary } from "../api";
import { Counts, RunStatusBadge } from "../components/Badges";
import { useCloseThen } from "../components/closing";
import { Comments } from "../components/Comments";
import { HealthBadge, HealthIcon } from "../components/Health";
import { ReproduceDialog } from "../components/Reproduce";
import { ScopedLink } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { useProjectTags } from "../components/Highlights";
import { TargetTags, useTags } from "../components/Tags";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { Async, Empty, ErrorBox } from "../components/States";
import { Badge, Button, Callout, Dialog, DisclosureIcon, FilterChip, Icon, IconToggle, Menu, OverflowMenu, PageHeader, Popover, Segmented, Select, Tabs, tabId, useToast, type Crumb, type MenuEntry, type TabItem } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, useReader, useShare } from "../hooks";
import { adapterBadges, axisOptions, chipNames, gridAxes, limitLabel, type AxisKey, type GridChoice } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { formatBytes, formatDate, plural, pretty, timeAgo, truncate } from "../lib/format";
import { ciLabel } from "../lib/github";
import { gridColours, opsTone, pickGridColour, pickScoreMeasure, sampleGrid, scoreMark, scoreTargets, valueMark, type GridColour } from "../lib/grid";
import { flagInfo, LEVELS, queueHref, worstLevel } from "../lib/health";
import { compareHref } from "../lib/links";
import { canPin, projectName, projectPath } from "../lib/projects";
import { provenance } from "../lib/provenance";
import { carriesLabel } from "../lib/tags";
import { breakable } from "../lib/wrap";
import { AuditTable } from "./InterventionsPage";
import { ItemNotFound } from "./NotFound";
import { HealthPanel } from "./run/HealthPanel";
import { ResultsTab } from "./run/ResultsTab";
import { readIds } from "../lib/results";

/** The parser's message without its "parse failed:" lead-in, which the callout's title already says. */
function parseError(error: string | null | undefined): string {
  return (error ?? "").replace(/^\s*parse failed:\s*/i, "") || "No details recorded.";
}

/** The grid chips, worst first. */
const CHIP_LEVELS: readonly HealthLevel[] = ["dirty", "notice", "clean"];

/** One sample in a grid cell. ma-auto-evals cells hold epochs (with branches and ops); any other run's
 * cells hold a task's samples, named by their id. On a project's own grid a chip also names the scenario
 * or condition the axes do not show. Coloured by health, a chip that is not clean carries its level's glyph
 * and edge (an error or a limit has its edge without health too); by score, a bare check or cross and a bar
 * under the chip (or the graded value), so a fail never looks like a dirty sample; by ops, the edge of its
 * rejected or applied ops. */
function SampleChip({ s, generic, epochs, names, pick, queue, colour, scored: byValue, tag }: { s: SampleSummary; generic: boolean; epochs: boolean; names: string[]; pick?: Pick; queue: HealthLevel | null; colour: GridColour | null; scored?: AgentScore | null; tag: string | null }) {
  const level = s.health?.level;
  const flags = Object.keys(s.health?.flags ?? {}).map((name) => flagInfo(name).label);
  const health = level ? `\nhealth: ${level}${flags.length ? ` (${flags.join(", ")})` : ""}` : "";
  const value = byValue ? byValue.values.get(s.id)?.[byValue.target] : undefined;
  const scored = byValue
    ? value === undefined
      ? ""
      : `\n${byValue.measure} of ${byValue.target} = ${value === null ? "incomplete" : String(value)}`
    : s.score
      ? `\nscore: ${s.score.name} = ${String(s.score.value)}${s.score.passed === null ? "" : s.score.passed ? " (pass)" : " (fail)"}`
      : "";
  const own = s.tags ?? [];
  // filtering by a tag, the chip names it and says where the sample carries it; otherwise its own first tag
  const shownTag = tag ?? own[0] ?? null;
  const inside = tag !== null && carriesLabel(own, tag) === "inside";
  const tagged = own.length ? `\ntags: ${own.join(", ")}` : "";
  const carried = tag ? `\n${tag}: ${inside ? "on a branch or message inside" : "on the sample"}` : "";
  const title = `${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch}${s.error ? `: ${s.error}` : ""}${s.limit_hit ? ` (stopped: ${limitLabel(s.limit_hit)})` : ""}${health}${scored}${tagged}${carried}`;
  const byHealth = colour === "health" && level && level !== "clean";
  const mark = colour === "score" ? (byValue ? valueMark(value) : scoreMark(s.score)) : null;
  const ops = colour === "ops" ? opsTone(s.interventions) : null;
  // an error's or a limit's edge is health's: coloured by score or ops, the edge means that instead
  const edges = colour === "health" || colour === null;
  const classes = `sample-chip num${s.error && edges ? " sample-error" : ""}${s.limit_hit && edges ? " sample-limit" : ""}${byHealth ? ` chip-${level}` : ""}${mark ? ` chip-score-${mark.kind}` : ""}${ops ? ` chip-ops-${ops}` : ""}`;
  const sep = (
    <span className="chip-sep" aria-hidden="true">
      ·
    </span>
  );
  const body = (
    <>
      {byHealth ? (
        <span className="chip-health">
          <HealthIcon level={level} />
          <span className="sr-only">{level}</span>
        </span>
      ) : null}
      {mark ? (
        mark.kind === "value" ? (
          <span className="chip-score-value" title={byValue ? `${byValue.measure} of ${byValue.target}: ${value === null ? "incomplete" : String(value)}` : `${s.score!.name}: ${String(s.score!.value)}`}>
            {mark.text}
          </span>
        ) : (
          <span className="chip-score">
            <Icon name={mark.kind === "pass" ? "check" : "x"} size={14} />
            <span className="sr-only">{mark.text}</span>
          </span>
        )
      ) : null}
      {names.length ? <span className="mono chip-names">{truncate(names.join(" · "), 28)}</span> : null}
      {generic ? (
        <>
          <span className="mono">{truncate(s.sample_id, 18)}</span>
          {epochs ? <span className="chip-epoch mono">e{s.epoch}</span> : null}
        </>
      ) : (
        <span className="mono">e{s.epoch}</span>
      )}
      {s.branches > 1 ? (
        <>
          {sep}
          <span className="chip-branches" title={`${s.branches} branches`}>
            {s.branches} br
          </span>
        </>
      ) : null}
      {s.error ? (
        <>
          {sep}
          <span className="chip-err">error</span>
        </>
      ) : s.limit_hit ? (
        <>
          {sep}
          <span className="chip-limit">{s.limit_hit.type} limit</span>
        </>
      ) : (generic && colour !== "ops") || (!s.interventions.applied && !s.interventions.rejected) ? null : (
        <>
          {sep}
          <Counts {...s.interventions} />
        </>
      )}
      {shownTag ? (
        <>
          {sep}
          <span className="chip-tag">
            #{truncate(shownTag, 16)}
            {inside ? <span className="chip-tag-where"> inside</span> : !tag && own.length > 1 ? ` +${own.length - 1}` : null}
          </span>
        </>
      ) : null}
    </>
  );
  if (pick) {
    // Picking two samples to compare: the chip is a checkbox.
    const checked = pick.selected.includes(s.id);
    return (
      <label className={`${classes} chip-pick${checked ? " chip-picked" : ""}`} title={title}>
        <input type="checkbox" checked={checked} disabled={!checked && pick.selected.length >= 2} onChange={() => pick.toggle(s.id)} aria-label={`Compare ${sampleTitle(s)}${generic ? ` (${s.sample_id})` : ""}`} />
        {body}
      </label>
    );
  }
  // with a health level picked (or one cell shown, for a chip that is not clean), the sample opens in its
  // level's queue: the sample page steps through the run's samples at that level
  const to = queue && level === queue ? queueHref(s.id, queue) : `/samples/${s.id}`;
  return (
    <ScopedLink to={to} className={classes} title={title}>
      {body}
    </ScopedLink>
  );
}

/** Colour by score with a per-agent measure: each sample's value of `measure` for `target` (by sample id). */
interface AgentScore {
  measure: string;
  target: string;
  values: Map<number, NonNullable<SampleSummary["agent_values"]>>;
}

/** Two samples picked on the grid to compare. */
interface Pick {
  selected: number[];
  toggle: (id: number) => void;
}

function SampleGrid({ samples, layout, grid, choice, level, narrowed, pick, colour, scored, tag }: { samples: SampleSummary[]; layout?: RunLayout; grid?: GridSettings | null; choice: GridChoice; level: HealthLevel | null; narrowed: boolean; pick?: Pick; colour: GridColour | null; scored: AgentScore | null; tag: string | null }) {
  if (!samples.length) return <Empty title="This run has no samples." />;
  const { axes, rows, cols, cell } = sampleGrid(samples, layout, grid, choice);
  const generic = layout === "inspect" || layout === "single";
  const epochs = samples.some((s) => s.epoch > 1);
  const health = samples.some((s) => s.health);
  return (
    <div className="table-wrap grid-wrap">
      <table className="table grid-table">
        <thead>
          <tr>
            <th scope="col" className="grid-corner">
              {axes.rows.label} <span className="muted">×</span> {axes.cols.label}
            </th>
            {cols.map((c) => (
              <th scope="col" key={c}>
                {breakable(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              <th scope="row" className="mono">
                {breakable(row)}
              </th>
              {cols.map((col) => {
                const all = cell(row, col);
                const shown = level ? all.filter((s) => s.health?.level === level) : all;
                // a cell with a dirty sample gets a rail, whatever the filter shows; notice is on its chips
                const worst = health && colour === "health" && all.length ? worstLevel(all.map((s) => s.health?.level)) : null;
                return (
                  <td key={col} className={worst === "dirty" ? "cell-dirty" : undefined}>
                    <div className="sample-chips">
                      {worst === "dirty" ? <span className="sr-only">This cell has a dirty sample.</span> : null}
                      {shown.map((s) => (
                        <SampleChip key={s.id} s={s} generic={generic} epochs={epochs} names={axes.custom ? chipNames(s, axes, choice.factors) : []} pick={pick} queue={level ?? (narrowed && s.health && s.health.level !== "clean" ? s.health.level : null)} colour={colour} scored={scored} tag={tag} />
                      ))}
                      {!shown.length ? <span className="muted">–</span> : null}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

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
    (document.querySelector<HTMLInputElement>(".grid-table .chip-pick input:not(:disabled)") ?? cancelRef.current)?.focus();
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

/** The grid's tag filter: the project's tags (its vocabulary, then the others in use); the chip shows the one picked. */
function TagFilter({ project, value, count, onChange }: { project: string; value: string | null; count?: number; onChange: (tag: string | null) => void }) {
  const vocabulary = useProjectTags(project);
  const used = (vocabulary.data ?? []).filter((t) => t.tagged || t.defined);
  if (value) {
    return (
      <FilterChip active onRemove={() => onChange(null)} removeLabel={`Stop filtering by the tag ${value}`} count={count} className="grid-tag-chip" title="Samples that carry this tag, or hold a branch or message that does">
        <span className="mono">tag:{value}</span>
      </FilterChip>
    );
  }
  if (!used.length) return null;
  return (
    <Select aria-label="Filter samples by tag" value="" onChange={(e) => onChange(e.target.value || null)} className="grid-tag-select">
      <option value="">Any tag</option>
      {used.map((t) => (
        <option key={t.tag} value={t.tag}>
          {t.tag}
          {t.tagged ? ` (${t.tagged})` : ""}
        </option>
      ))}
    </Select>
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
          <Tabs items={tabs} value={tab} onChange={setTab} label="Run" panelId={panelId} className="run-tabs" />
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
                        {run.health ? <HealthChips value={level} counts={levelCounts} onChange={setLevel} /> : null}
                        {share ? null : <TagFilter project={run.project} value={tag} count={tag && tagged.data ? samples.length : undefined} onChange={(next) => setParam("tag", next)} />}
                        <span className="grid-legend small muted">
                          {colour === "score" && measure ? (
                            values.error ? (
                              "The values could not be loaded."
                            ) : !values.data ? (
                              "Loading the values…"
                            ) : !target ? (
                              `No sample has a value of ${measure}.`
                            ) : (
                              <>
                                {measure} of {target}: <Icon name="check" size={14} className="legend-pass" /> true · <Icon name="x" size={14} className="legend-fail" /> false · – incomplete · otherwise its value
                              </>
                            )
                          ) : colour === "score" ? (
                            <>
                              Score: <Icon name="check" size={14} className="legend-pass" /> pass · <Icon name="x" size={14} className="legend-fail" /> fail · otherwise its value
                            </>
                          ) : colour === "ops" ? (
                            <>
                              Ops: <span className="legend-edge legend-edge-rejected" aria-hidden="true" /> a rejected op · <span className="legend-edge legend-edge-applied" aria-hidden="true" /> applied only · counts applied/rejected
                            </>
                          ) : !axes.custom && (run.layout ?? "mae") === "mae" ? (
                            "Each cell: epoch · branches · ops applied/rejected"
                          ) : (
                            `${axes.rows.label} × ${axes.cols.label}; each cell holds its samples`
                          )}
                        </span>
                        {colours.length > 1 && colour ? (
                          <span className="grid-colour">
                            <span className="small muted" aria-hidden="true">
                              Colour by
                            </span>
                            <Segmented
                              label="Colour by"
                              value={colour}
                              onChange={setColour}
                              options={colours.map((c) => ({ value: c, label: c === "health" ? "Health" : c === "score" ? "Score" : "Ops" }))}
                            />
                          </span>
                        ) : null}
                        {colour === "score" && measures.length ? (
                          <span className="grid-pickers">
                            <Select size="sm" aria-label="Score shown" value={measure ?? ""} onChange={(e) => setParam("score", e.target.value || null)}>
                              {headline ? <option value="">Headline score</option> : null}
                              {measures.map((m) => (
                                <option key={m.key} value={m.key}>
                                  {m.key}
                                </option>
                              ))}
                            </Select>
                            {measure && targets.length ? (
                              <Select size="sm" aria-label="Target agent" value={target ?? ""} onChange={(e) => setParam("target", e.target.value === targets[0] ? null : e.target.value)}>
                                {targets.map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </Select>
                            ) : null}
                          </span>
                        ) : null}
                        {factors.length ? (
                          <span className="grid-pickers">
                            {(["rows", "cols"] as const).map((which) => (
                              <Select key={which} size="sm" aria-label={which === "rows" ? "Grid rows" : "Grid columns"} value={axes[which].key} onChange={(e) => setAxis(which, e.target.value as AxisKey)}>
                                {axisOptions(run.layout, factors).map((o) => (
                                  <option key={o.key} value={o.key}>
                                    {which === "rows" ? "Rows" : "Columns"}: {o.label}
                                  </option>
                                ))}
                              </Select>
                            ))}
                          </span>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
                {ready && factors.length ? <FactorNote factors={factors} /> : null}
                {ready ? (
                  project.loading && !project.data ? (
                    <p className="muted small tab-empty">Loading the grid…</p>
                  ) : (
                    tag && tagged.error ? (
                      <ErrorBox error={tagged.error} />
                    ) : tag && tagged.data && !samples.length ? (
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
                      <SampleGrid samples={samples} layout={run.layout} grid={grid} choice={choice} level={level} narrowed={Boolean(narrowed)} pick={pick} colour={colour} scored={scored} tag={tag && tagged.data ? tag : null} />
                    )
                  )
                ) : (
                  <p className="muted small tab-empty">
                    {run.status === "failed" ? "No samples: the run could not be parsed. The uploaded files are kept." : stalled ? "No samples: the upload never finished." : "Samples appear once parsing finishes."}
                  </p>
                )}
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
