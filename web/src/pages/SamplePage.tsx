import { lazy, Suspense, useRef, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, type SampleDetail } from "../api";
import { Counts } from "../components/Badges";
import { HealthBadge } from "../components/Health";
import { ReproduceButton } from "../components/Reproduce";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { Async, Loading } from "../components/States";
import { ProjectCrumb } from "../components/Projects";
import { ScopedLink } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { useAsync, useDocumentTitle, useEnterProject, usePageFacts, useReader, useShare } from "../hooks";
import { adapterBadges, hasChannelPosts, isAudited, limitLabel } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { gridOrder, levelled, sampleGrid } from "../lib/grid";
import { flagInfo } from "../lib/health";
import { nextSameLevel } from "../lib/keys";
import { projectPath } from "../lib/projects";
import { breakable } from "../lib/wrap";
import { CompareWith } from "./sample/CompareWith";
import { DiffTab } from "./sample/DiffTab";
import { ExposureTab } from "./sample/ExposureTab";
import { TimelineTab } from "./sample/TimelineTab";
import { TranscriptTab } from "./sample/TranscriptTab";

// React Flow is only needed on the Branches tab.
const BranchesTab = lazy(() => import("./sample/BranchesTab").then((m) => ({ default: m.BranchesTab })));

const TABS = [
  { id: "transcript", label: "Transcript" },
  { id: "branches", label: "Branches" },
  { id: "diff", label: "Diff" },
  { id: "exposure", label: "Exposure" },
  { id: "timeline", label: "Timeline" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** The tabs this sample has: Exposure only for Orbit samples (channel posts and a roster), Timeline only
 * when its log saved one; one branch shared alone: its transcript. */
function tabsOf(sample: SampleDetail, oneBranch = false) {
  if (oneBranch) return TABS.filter((t) => t.id === "transcript");
  return TABS.filter(
    (t) => (t.id !== "timeline" || (sample.timelines?.length ?? 0) > 0) && (t.id !== "exposure" || (hasChannelPosts(sample) && sample.agents.length > 0)),
  );
}

function Tabs({ tab, sample, oneBranch }: { tab: Tab; sample: SampleDetail; oneBranch: boolean }) {
  const tabs = tabsOf(sample, oneBranch);
  const [, setParams] = useSearchParams();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (id: Tab) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id === "transcript") next.delete("tab");
      else next.set("tab", id);
      return next;
    });
  const onKey = (event: KeyboardEvent, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    const next = (index + delta + tabs.length) % tabs.length;
    select(tabs[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label="Sample views">
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={tab === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          className={tab === t.id ? "active" : ""}
          onClick={() => select(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
          {t.id === "branches" ? <span className="tab-count">{sample.branches.length}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** The sample's health, adapter badges, the model and the limit that stopped the sample, under its title. */
export function SampleTags({ sample }: { sample: Pick<SampleDetail, "adapters" | "facets" | "limit_hit" | "health"> }) {
  const badges = adapterBadges(sample.adapters);
  const model = sample.facets?.model;
  const health = sample.health;
  if (!badges.length && !model && !sample.limit_hit && !health) return null;
  const flags = Object.keys(health?.flags ?? {}).map((name) => flagInfo(name).label);
  return (
    <div className="sample-tags">
      {health ? <HealthBadge level={health.level} title={flags.length ? `Health flags: ${flags.join(", ")}` : undefined} /> : null}
      {badges.map((b) => (
        <span key={b.name} className={`badge adapter-badge adapter-${b.name}`} title={b.hint}>
          {b.label}
        </span>
      ))}
      {model ? (
        <span className="badge model-badge mono" title={model}>
          {model.split("/").slice(-1)[0]}
        </span>
      ) : null}
      {sample.limit_hit ? (
        <span className="badge limit-badge" title={sample.limit_hit.reason ?? undefined}>
          stopped · {limitLabel(sample.limit_hit)}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The sample page's shortcuts: `e` opens the next sample of the run grid with the same health level (the next
 * sample when the run has none), `g r` its run, `g s` and `g i` the run's search and interventions.
 */
function useSampleShortcuts(sample: SampleDetail, enabled: boolean) {
  const navigate = useNavigate();
  const run = sample.run_slug;
  useShortcuts(
    {
      "sample.next": async () => {
        if (!run) return;
        const detail = await api.run(run);
        const project = await api.project(detail.project).catch(() => null);
        const order = gridOrder(sampleGrid(detail.samples, detail.layout, project?.settings.grid));
        const next = nextSameLevel(levelled(order), sample.id);
        if (next !== null) navigate(`/samples/${next}`);
      },
      "go.run": () => navigate(run ? `/runs/${run}` : sample.project ? projectPath(sample.project) : "/"),
      ...runShortcuts(navigate, sample.project, run),
    },
    enabled,
  );
}

function SampleHeader({ sample }: { sample: SampleDetail }) {
  useEnterProject(sample.project);
  usePageFacts(sample.run_slug, sample.project);
  const share = useShare();
  useSampleShortcuts(sample, !share);
  // ops only mean something where orbit_audit may have acted (or the run predates adapters)
  const audited = isAudited(sample);
  return (
    <div className="page-head sample-head">
      <div>
        <p className="crumbs">
          {share ? (
            <span className="crumb-project">{share.info.project.name}</span>
          ) : (
            <>
              <ProjectCrumb slug={sample.project} />
              <Link to={sample.project ? projectPath(sample.project) : "/"}>Runs</Link>
            </>
          )}
          {sample.run_slug ? (
            <>
              {" / "}
              <ScopedLink to={`/runs/${sample.run_slug}`} className="mono">
                {sample.run_slug}
              </ScopedLink>
            </>
          ) : null}
          {" / "}
          <span>sample {sample.id}</span>
        </p>
        <h1>
          <span className="mono">{breakable(sample.scenario)}</span>
          <span className="muted"> / </span>
          <span className="mono">{breakable(sample.condition)}</span>
          <span className="muted"> / epoch {sample.epoch}</span>
        </h1>
        <p className="muted small">
          {sample.task} · {sample.sample_id}
          {audited ? (
            <>
              {" "}
              · ops <Counts {...sample.interventions} />
            </>
          ) : null}
        </p>
        <SampleTags sample={sample} />
      </div>
      {/* a shared page reaches nothing to compare with, and Reproduce shows the run's recorded command */}
      {!share ? (
        <div className="head-actions">
          <CompareWith sample={sample} />
          <ReproduceButton sample={sample.id} />
          {sample.project ? <ShareButton project={sample.project} targetType="sample" targetId={String(sample.id)} /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function SamplePage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const requested = TABS.some((t) => t.id === params.get("tab")) ? (params.get("tab") as Tab) : "transcript";
  const reader = useReader();
  const oneBranch = useShare()?.info.target_type === "branch";
  const sample = useAsync(() => reader.sample(id), [id, reader]);
  useDocumentTitle(sample.data ? sampleTitle(sample.data) : `Sample ${id}`);
  return (
    <div className="page">
      <Async state={sample} rows={8}>
        {(data) => {
          const tab = tabsOf(data, oneBranch).some((t) => t.id === requested) ? requested : "transcript";
          return (
          <>
            <SampleHeader sample={data} />
            {data.error ? (
              <div className="error-box" role="alert" id="sample-error">
                <strong>Sample error:</strong> <span className="mono small">{data.error}</span>
              </div>
            ) : null}
            <Tabs tab={tab} sample={data} oneBranch={oneBranch} />
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tab-panel">
              {tab === "transcript" ? <TranscriptTab sample={data} /> : null}
              {tab === "branches" ? (
                <Suspense fallback={<Loading rows={6} />}>
                  <BranchesTab sample={data} />
                </Suspense>
              ) : null}
              {tab === "diff" ? <DiffTab sample={data} /> : null}
              {tab === "exposure" ? <ExposureTab sample={data} /> : null}
              {tab === "timeline" ? <TimelineTab sample={data} /> : null}
            </div>
          </>
          );
        }}
      </Async>
    </div>
  );
}
