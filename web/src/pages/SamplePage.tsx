import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type RunDetail, type SampleDetail, type SampleSummary } from "../api";
import { MetaBadge } from "../components/Badges";
import { CopyButton, copyText } from "../components/CopyButton";
import { HealthBadge } from "../components/Health";
import { ReproduceDialog } from "../components/Reproduce";
import { ScopedLink, useAppHref, useInScope } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { useProjectTags } from "../components/Highlights";
import { TargetTags, useTags } from "../components/Tags";
import { runShortcuts, useShortcuts } from "../components/Shortcuts";
import { Async, Loading } from "../components/States";
import { Badge, buttonClass, Callout, Icon, OverflowMenu, PageHeader, Tabs, tabId, useToast, type Crumb, type MenuEntry } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, usePageFacts, useReader, useShare } from "../hooks";
import { adapterBadges, hasChannelPosts, limitLabel } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { gridOrder, levelled, sampleGrid } from "../lib/grid";
import { flagInfo } from "../lib/health";
import { healthQueue, nextSameLevel, queueSteps } from "../lib/keys";
import { projectPath } from "../lib/projects";
import { noteRecent } from "../lib/recent";
import { plural } from "../lib/format";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { CompareWith } from "./sample/CompareWith";
import { DiffTab } from "./sample/DiffTab";
import { ExposureTab } from "./sample/ExposureTab";
import { OutcomeStrip } from "./sample/OutcomeStrip";
import { RailContext, type Rail, type RailRequest, type RailTab } from "./sample/rail";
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

/** The tab panels' id prefix (kit Tabs: the panel `sample-panel-<tab>`, its tab `sample-panel-tab-<tab>`). */
const PANELS = "sample-panel";

/** The tabs this sample has: Branches and Diff only with more than one branch, Exposure only for Orbit samples
 * (channel posts and a roster), Timeline only when its log saved one; one branch shared alone: its transcript. */
function tabsOf(sample: SampleDetail, oneBranch = false) {
  if (oneBranch) return TABS.filter((t) => t.id === "transcript");
  return TABS.filter(
    (t) =>
      ((t.id !== "branches" && t.id !== "diff") || sample.branches.length > 1) &&
      (t.id !== "timeline" || (sample.timelines?.length ?? 0) > 0) &&
      (t.id !== "exposure" || (hasChannelPosts(sample) && sample.agents.length > 0)),
  );
}

/** The sample's health, adapter badges, the model, its run's factor values (an L2 variant's model and opening)
 * and the limit that stopped the sample (the compare page's sides). */
export function SampleTags({ sample }: { sample: Pick<SampleDetail, "adapters" | "facets" | "limit_hit" | "health" | "factor_values"> }) {
  const badges = adapterBadges(sample.adapters);
  const model = sample.facets?.model;
  const health = sample.health;
  const factors = sample.factor_values ?? [];
  if (!badges.length && !model && !sample.limit_hit && !health && !factors.length) return null;
  const flags = Object.keys(health?.flags ?? {}).map((name) => flagInfo(name).label);
  return (
    <div className="sample-tags">
      {health ? <HealthBadge level={health.level} title={flags.length ? `Health flags: ${flags.join(", ")}` : undefined} /> : null}
      {badges.map((b) => (
        <MetaBadge key={b.name} kind="adapter" value={b.name} title={b.hint}>
          {b.label}
        </MetaBadge>
      ))}
      {model ? (
        <MetaBadge kind="model" title={model}>
          {model.split("/").slice(-1)[0]}
        </MetaBadge>
      ) : null}
      {factors.map((f) => (
        <MetaBadge key={f.key} kind="factor" title={`${f.label}: ${f.value}`}>
          {f.label} {f.value_label}
        </MetaBadge>
      ))}
      {sample.limit_hit ? (
        <Badge tone="notice" glyph="clock" className="limit-badge" title={sample.limit_hit.reason ?? undefined}>
          stopped · {limitLabel(sample.limit_hit)}
        </Badge>
      ) : null}
    </div>
  );
}

/** The run a sample belongs to, and its samples in the run grid's reading order (the project's grid when it
 * sets one). Null on a shared page, unless the link shares the whole run. */
function useRunOrder(slug: string | undefined): { run: RunDetail | null; order: SampleSummary[] } {
  const reader = useReader();
  const share = useShare();
  // a link to one sample or branch reaches nothing else of the run: asking would only be refused
  const reachable = !share || share.info.target_type === "run";
  const state = useAsync(async () => {
    if (!slug || !reachable) return null;
    const run = await reader.run(slug).catch(() => null);
    if (!run) return null;
    // a shared page reads the project's grid from its link, as the shared run page does
    const grid = share ? share.info.project.grid : (await api.project(run.project).catch(() => null))?.settings.grid;
    return { run, order: gridOrder(sampleGrid(run.samples, run.layout, grid, { factors: run.factors })) };
  }, [slug, reader, share, reachable]);
  return { run: state.data?.run ?? null, order: state.data?.order ?? [] };
}

/** A sample's link that keeps the triage queue it was opened in (`?queue=health:<level>`). */
function sampleLink(id: number, queue: string | null): string {
  return queue ? `/samples/${id}?${new URLSearchParams({ queue }).toString()}` : `/samples/${id}`;
}

/**
 * The sample page's shortcuts: `e` (`E`) opens the next (previous) sample of the run grid with the same health
 * level (the next sample when the run has none); in a health queue the queue's next (previous) sample, as the
 * triage bar's steps do, stopping at its ends. `s` shares the selected range else the sample, `g r` its run,
 * `g s` and `g i` the run's search and interventions.
 */
function useSampleShortcuts(sample: SampleDetail, order: SampleSummary[], enabled: boolean) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const toast = useToast();
  const level = healthQueue(params.get("queue"));
  const queue = level ? params.get("queue") : null;
  const run = sample.run_slug;
  const sameLevel = async (delta: 1 | -1) => {
    if (!run) return;
    let samples = order;
    if (!samples.length) {
      const detail = await api.run(run);
      const project = await api.project(detail.project).catch(() => null);
      samples = gridOrder(sampleGrid(detail.samples, detail.layout, project?.settings.grid, { factors: detail.factors }));
    }
    if (level) {
      const steps = queueSteps(levelled(samples), sample.id, level);
      const next = delta > 0 ? steps.after : steps.before;
      if (next !== null) navigate(sampleLink(next, queue));
      else toast(`No ${delta > 0 ? "later" : "earlier"} ${level} sample in this run`);
      return;
    }
    const next = nextSameLevel(levelled(samples), sample.id, delta);
    if (next !== null) navigate(sampleLink(next, queue));
  };
  useShortcuts(
    {
      "sample.next": () => void sameLevel(1),
      "sample.prev": () => void sameLevel(-1),
      // the range bar's Share… when a range is selected (nothing while it loads: never the whole sample's
      // instead), else the sample's Share
      share: () => {
        const bar = document.querySelector(".range-bar");
        (bar ?? document.querySelector(".sample-head"))?.querySelector<HTMLButtonElement>(".share-button")?.click();
      },
      "go.run": () => navigate(run ? `/runs/${run}` : sample.project ? projectPath(sample.project) : "/"),
      ...runShortcuts(navigate, sample.project, run),
    },
    enabled,
  );
}

/** "‹ 3 of 36 ›": where the sample sits in its run's grid, with the samples before and after it. */
function Position({ sample, order }: { sample: SampleDetail; order: SampleSummary[] }) {
  const at = order.findIndex((s) => s.id === sample.id);
  if (at < 0 || order.length < 2) return null;
  const step = (other: SampleSummary | undefined, label: string, back: boolean) => {
    const icon = <Icon name="chevron-right" className={back ? "icon-flip" : undefined} />;
    if (!other) {
      // no step that way: a faint chevron in the button's place (not a grey disabled box, which would look
      // heavier than the step that works), so "n of N" stays where it is
      return (
        <span className="sample-step sample-step-none" aria-hidden="true" title={`No ${label.toLowerCase()} sample`}>
          {icon}
        </span>
      );
    }
    return (
      <ScopedLink to={`/samples/${other.id}`} className="btn btn-ghost btn-small btn-icon-only sample-step" aria-label={`${label} sample: ${sampleTitle(other)}`} title={`${label}: ${sampleTitle(other)}`}>
        {icon}
      </ScopedLink>
    );
  };
  return (
    <nav className="sample-position" aria-label="Samples of this run, in grid order">
      {step(order[at - 1], "Previous", true)}
      <span className="sample-position-text num">
        {at + 1} of {order.length}
      </span>
      {step(order[at + 1], "Next", false)}
    </nav>
  );
}

/**
 * The triage bar of a sample opened from a health queue (`?queue=health:<level>`: the run's health panel links
 * its samples so): where the sample sits among the run's samples at that level, in grid order, the ones before
 * and after it (`E` and `e` too, with the same ends: `queueSteps`), and the way back to the run. An unknown
 * queue shows nothing. In a queue it is the page's one prev/next: the header's position steps through the whole
 * run, so it is left out. On phones it stays one row: the level, "k/M", the steps and an icon back to the run.
 */
function TriageBar({ sample, order }: { sample: SampleDetail; order: SampleSummary[] }) {
  const [params] = useSearchParams();
  const inScope = useInScope();
  const raw = params.get("queue");
  const level = healthQueue(raw);
  if (!level || !raw || !order.length) return null;
  const byId = new Map(order.map((s) => [s.id, s]));
  const { ids, at, before, after } = queueSteps(levelled(order), sample.id, level);
  const runPath = sample.run_slug ? `/runs/${sample.run_slug}` : null;
  const step = (id: number | null, label: string, back: boolean, key: string) => {
    const icon = <Icon name="chevron-right" className={back ? "icon-flip" : undefined} />;
    const other = id === null ? undefined : byId.get(id);
    return other ? (
      <ScopedLink to={sampleLink(other.id, raw)} className={buttonClass({ variant: "ghost", size: "sm", iconOnly: true })} aria-label={`${label} ${level} sample: ${sampleTitle(other)}`} title={`${label} (${key}): ${sampleTitle(other)}`}>
        {icon}
      </ScopedLink>
    ) : (
      <span className="sample-step sample-step-none" aria-hidden="true">
        {icon}
      </span>
    );
  };
  return (
    <nav className="triage-bar" aria-label={`The run's ${level} samples`}>
      <HealthBadge level={level} label={`${level[0]!.toUpperCase()}${level.slice(1)} queue`} />
      <span className="triage-position">
        {at >= 0 ? (
          <>
            <span className="num">{at + 1}</span>
            <span className="triage-long"> of </span>
            <span className="triage-short">/</span>
            <span className="num">{ids.length}</span>
            <span className="triage-long"> in this run</span>
          </>
        ) : ids.length ? (
          <span title={`This sample is not ${level}; the queue has ${plural(ids.length, "sample")}`}>
            <span className="triage-long">This sample is not {level}; the queue has {plural(ids.length, "sample")}</span>
            {/* phones: "–/11", the "k/M" of a sample outside the queue */}
            <span className="triage-short">
              <span className="sr-only">This sample is not {level}: </span>–/<span className="num">{ids.length}</span>
            </span>
          </span>
        ) : (
          <>No {level} samples left in this run</>
        )}
      </span>
      <span className="triage-steps">
        {step(before, "Previous", true, "E")}
        {step(after, at >= 0 ? "Next" : "First", false, "e")}
      </span>
      {runPath && inScope(runPath) ? (
        <ScopedLink to={runPath} className={`${buttonClass({ variant: "ghost", size: "sm" })} triage-back`} aria-label="Back to run" title="Back to run">
          <Icon name="arrow-up" className="triage-short" />
          <span className="triage-long">Back to run</span>
        </ScopedLink>
      ) : null}
    </nav>
  );
}

function SampleHeader({ sample, run, order }: { sample: SampleDetail; run: RunDetail | null; order: SampleSummary[] }) {
  useEnterProject(sample.project);
  usePageFacts(sample.run_slug, sample.project);
  const share = useShare();
  const me = useMe();
  const inScope = useInScope();
  const appHref = useAppHref();
  const [params] = useSearchParams();
  const [reproducing, setReproducing] = useState(false);
  const toast = useToast();
  useSampleShortcuts(sample, order, !share);
  // this viewer's recently viewed samples (this browser keeps them), for Compare with… and /compare; noted
  // again with the run's name once the run has loaded
  const runLabel = run?.name ?? null;
  useEffect(() => {
    if (!share) noteRecent(sample, undefined, undefined, runLabel);
  }, [sample, share, runLabel]);
  const projectName = share ? share.info.project.name : (me?.projects.find((p) => p.slug === sample.project)?.name ?? sample.project);
  // a shared page reaches the run only through a run link: elsewhere its bare slug would mean nothing there
  const runName = run?.name || (share ? null : sample.run_slug);
  const runPath = sample.run_slug ? `/runs/${sample.run_slug}` : undefined;
  const crumbs: Crumb[] = [
    ...(projectName ? [{ label: projectName, to: !share && sample.project ? projectPath(sample.project) : undefined }] : []),
    ...(!share && sample.project ? [{ label: "Runs", to: projectPath(sample.project) }] : []),
    ...(runName
      ? [
          {
            label: (
              <>
                <span className="crumb-run">{runName}</span>
                {run?.pr ? <span className="crumb-pr num">#{run.pr}</span> : null}
              </>
            ),
            to: runPath && inScope(runPath) ? runPath : undefined,
          },
        ]
      : []),
    { label: `${sample.scenario} / ${sample.condition} / e${sample.epoch}` },
  ];
  const model = sample.facets?.model;
  const frameworks = adapterBadges(sample.adapters)
    .map((b) => b.label)
    .join(", ");
  const link = () => `${window.location.origin}${appHref(`/samples/${sample.id}${params.get("branch") ? `?branch=${encodeURIComponent(params.get("branch")!)}` : ""}`)}`;
  const overflow: MenuEntry[] = [
    // a shared page shows the run's recorded command nowhere (it is the members' own)
    ...(!share
      ? [
          {
            label: "Reproduce…",
            icon: "terminal" as const,
            // closing the menu puts focus back on its button, which the dialog returns it to
            onSelect: () => setReproducing(true),
          },
        ]
      : []),
    {
      label: "Copy link",
      icon: "link",
      onSelect: () => {
        void copyText(link()).then((ok) => toast(ok ? "Link copied" : "Couldn't copy the link"));
      },
    },
  ];
  const where = `${sample.scenario} / ${sample.condition} / epoch ${sample.epoch}`;
  // with one branch the sample's Share dialog also narrows a link to a range of its messages (no Share branch)
  const only = sample.branches.length === 1 ? sample.branches[0]!.key : null;
  return (
    <>
      <TriageBar sample={sample} order={order} />
      <PageHeader
        className={share ? "sample-head sample-head-shared" : "sample-head"}
        crumbs={crumbs}
        title={
          <span className="sample-title">
            <span className="mono">{breakable(sample.scenario)}</span>
            <span className="sample-title-sep"> / </span>
            <span className="mono">{breakable(sample.condition)}</span>
            <span className="sample-title-sep"> / </span>
            <span className="sample-title-epoch">epoch {sample.epoch}</span>
          </span>
        }
        meta={[
          <span key="task" title="The sample's task">
            {sample.task}
          </span>,
          <span key="id" title="The sample's id in its log">
            sample <span className="mono">{sample.sample_id}</span>
          </span>,
          model ? (
            <span key="model" className="mono" title={model}>
              {model.split("/").slice(-1)[0]}
            </span>
          ) : null,
          frameworks ? (
            <span key="fw" title="What recorded this sample">
              {frameworks}
            </span>
          ) : null,
        ]}
        actions={
          <>
            {/* in a health queue the triage bar is the one prev/next (its steps keep the queue) */}
            {!healthQueue(params.get("queue")) ? <Position sample={sample} order={order} /> : null}
            {/* a shared page reaches nothing to compare with, and has only its link to copy */}
            {!share ? <CompareWith sample={sample} /> : null}
            {!share && sample.project ? <ShareButton project={sample.project} targetType="sample" targetId={String(sample.id)} place={where} rangeOf={only ? { sampleId: sample.id, branch: only } : undefined} /> : null}
            {share ? <CopyButton text={link} label="Copy link" className="sample-copy-link" /> : null}
          </>
        }
        overflow={!share ? <OverflowMenu items={overflow} label="More sample actions" /> : undefined}
      />
      {sample.factor_values?.length ? (
        <div className="sample-tags sample-factors" aria-label="Factor values">
          {sample.factor_values.map((f) => (
            <MetaBadge key={f.key} kind="factor" title={`${f.label}: ${f.value}`}>
              {f.label} {f.value_label}
            </MetaBadge>
          ))}
        </div>
      ) : null}
      {!share && sample.project ? <SampleOwnTags sample={sample} project={sample.project} /> : null}
      <OutcomeStrip sample={sample} />
      {reproducing ? <ReproduceDialog sample={sample.id} onClose={() => setReproducing(false)} /> : null}
    </>
  );
}

function SampleTabs({ tab, sample, oneBranch }: { tab: Tab; sample: SampleDetail; oneBranch: boolean }) {
  const [, setParams] = useSearchParams();
  const select = (id: Tab) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id === "transcript") next.delete("tab");
      else next.set("tab", id);
      return next;
    });
  const items = tabsOf(sample, oneBranch).map((t) => ({ id: t.id, label: t.label, count: t.id === "branches" ? sample.branches.length : undefined }));
  // 1–5: the sample's tabs in their order (the ones this sample has)
  const nth = (n: number) => () => {
    const item = items[n - 1];
    if (item && items.length > 1) select(item.id);
  };
  useShortcuts({ "tab.1": nth(1), "tab.2": nth(2), "tab.3": nth(3), "tab.4": nth(4), "tab.5": nth(5) });
  // one view (a plain Inspect sample, a branch link): no row of one tab that switches nothing
  if (items.length < 2) return null;
  return <Tabs items={items} value={tab} onChange={select} label="Sample views" panelId={PANELS} className="sample-tabs" />;
}

/** The sample's own tags under its header, with "Tag" to add one. */
function SampleOwnTags({ sample, project }: { sample: SampleDetail; project: string }) {
  const tags = useTags({ target_type: "sample", target_id: String(sample.id) });
  const vocabulary = useProjectTags(project);
  return (
    <div className="sample-tags">
      <TargetTags project={project} targetType="sample" targetId={String(sample.id)} tags={tags.data ?? []} vocabulary={vocabulary.data} label="this sample" />
    </div>
  );
}

export function SamplePage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const requested = TABS.some((t) => t.id === params.get("tab")) ? (params.get("tab") as Tab) : "transcript";
  const reader = useReader();
  const share = useShare();
  const oneBranch = share?.info.target_type === "branch";
  const sample = useAsync(() => reader.sample(id), [id, reader]);
  const { run, order } = useRunOrder(sample.data?.run_slug);
  const me = useMe();
  const data = sample.data;
  // the one title format (lib/shell.ts documentTitle, as api/previews.py titles the link):
  // release_team / l1 / epoch 1 · <run> · <project> · cosmos; a shared page names the run only when it knows it
  const projectName = share ? share.info.project.name : data && (me?.projects.find((p) => p.slug === data.project)?.name ?? data.project);
  const runTitle = run?.name || (share || !data?.run_slug ? null : `Run ${data.run_slug}`);
  const notFound = sample.error instanceof ApiError && sample.error.status === 404;
  useDocumentTitle(notFound ? "Sample not found" : data ? sampleTitle(data) : `Sample ${id}`, data ? [projectName, runTitle] : []);

  // The side rail's tab, asked for by the outcome strip: the Transcript tab shows it (on phones, in its sheet).
  const [request, setRequest] = useState<RailRequest | null>(null);
  const show = useCallback(
    (tab: RailTab, target?: string) => {
      setRequest((r) => ({ tab, target, seq: (r?.seq ?? 0) + 1 }));
      if (params.get("tab"))
        setParams((prev) => {
          const next = new URLSearchParams(prev);
          next.delete("tab");
          return next;
        });
    },
    [params, setParams],
  );
  const done = useCallback((seq: number) => setRequest((r) => (r?.seq === seq ? null : r)), []);
  const rail = useMemo<Rail>(() => ({ request, show, done }), [request, show, done]);

  // as for a run: the calm not-found page (other failures keep the error box with its retry)
  if (notFound) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Sample not found." />
      </div>
    );
  }
  return (
    <div className="page sample-page">
      <Async state={sample} rows={8}>
        {(data) => {
          const tabs = tabsOf(data, oneBranch);
          const tab = tabs.some((t) => t.id === requested) ? requested : "transcript";
          return (
            <RailContext.Provider value={rail}>
              <SampleHeader sample={data} run={run} order={order} />
              {data.error ? (
                <Callout tone="danger" role="alert" title="This sample raised an error" className="error-box sample-error-box">
                  <p id="sample-error" className="mono small">
                    {data.error}
                  </p>
                </Callout>
              ) : null}
              <SampleTabs tab={tab} sample={data} oneBranch={oneBranch} />
              <div {...(tabs.length > 1 ? { role: "tabpanel", "aria-labelledby": tabId(PANELS, tab) } : {})} id={`${PANELS}-${tab}`} className={`tab-panel${tabs.length > 1 ? "" : " tab-panel-only"}`}>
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
            </RailContext.Provider>
          );
        }}
      </Async>
    </div>
  );
}
