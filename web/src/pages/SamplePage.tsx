import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type ProjectDetail, type RunDetail, type SampleDetail, type SampleSummary } from "../api";
import { MetaBadge } from "../components/Badges";
import { CopyButton, copyText } from "../components/CopyButton";
import { HealthBadge } from "../components/Health";
import { useProjectTags } from "../components/Highlights";
import { ReproduceDialog } from "../components/Reproduce";
import { ScopedLink, useAppHref, useInScope } from "../components/ScopedLink";
import { ShareButton } from "../components/ShareButton";
import { openShortcutHelp, runShortcuts, useShortcuts } from "../components/Shortcuts";
import { PanelToggle } from "../components/SidePanel";
import { PartBoundary } from "../components/ErrorBoundary";
import { ErrorBox, Loading } from "../components/States";
import { AddTagDialog, TagsPlaceholder, TargetTags, useTags } from "../components/Tags";
import { Badge, buttonClass, Callout, cx, Icon, OverflowMenu, PageHeader, Skeleton, Tabs, tabId, useArrival, usePhone, useToast, type Crumb, type MenuEntry } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe, usePageFacts, useReader, useShare } from "../hooks";
import { adapterBadges, hasChannelPosts, isAudited, limitLabel } from "../lib/adapters";
import { sampleTitle } from "../lib/compare";
import { plural } from "../lib/format";
import { gridOrder, levelled, sampleGrid } from "../lib/grid";
import { flagInfo, LEVEL_LABEL } from "../lib/health";
import { healthQueue, nextSameLevel, queueSteps } from "../lib/keys";
import { usePageOverflowActions, usePaletteActions } from "../lib/palette";
import { runsPath } from "../lib/projects";
import { noteRecent } from "../lib/recent";
import { shareButtonMode } from "../lib/share";
import { closePanel, usePanel } from "../lib/sidePanel";
import { defaultBranch } from "../lib/tree";
import { breakable } from "../lib/wrap";
import { ItemNotFound } from "./NotFound";
import { CompareWithDialog } from "./sample/CompareWithDialog";
import { DiffTab } from "./sample/DiffTab";
import { ExposureTab } from "./sample/ExposureTab";
import { OutcomeStrip } from "./sample/OutcomeStrip";
import { RailContext, type Rail, type RailRequest, type RailTab } from "./sample/rail";
import { sampleDetails, seatOf } from "./sample/SampleDetails";
import { SampleBarSlot } from "./sample/side";
import { useStickyTop } from "./sample/stickyTop";
import { TimelineTab } from "./sample/TimelineTab";
import { TranscriptTab } from "./sample/TranscriptTab";
import { messageTotal, ProvisionalNote } from "./sample/ProvisionalNote";
import { useLivePoll } from "../components/livePoll";
import { anchorsOpen, becameFinal, provisionalState, samplePollDelay, STALLED_POLL_MS, type ProvisionalState } from "../lib/liveRun";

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
 * sets one). Null on a shared page, unless the link shares the whole run. `reload` asks for the run again (a live
 * run's sample page: its samples grow and its state moves on); the project's grid is read once. */
function useRunOrder(slug: string | undefined): { run: RunDetail | null; order: SampleSummary[]; pending: boolean; reload: () => void } {
  const reader = useReader();
  const share = useShare();
  // a link to one sample or branch reaches nothing else of the run: asking would only be refused
  const reachable = !share || share.info.target_type === "run";
  const state = useAsync(async () => {
    if (!slug || !reachable) return { slug, found: null };
    const run = await reader.run(slug).catch(() => null);
    if (!run) return { slug, found: null };
    // a shared page reads the project's grid from its link, as the shared run page does
    const grid = share ? share.info.project.grid : (await api.project(run.project).catch(() => null))?.settings.grid;
    return { slug, found: { run, order: gridOrder(sampleGrid(run.samples, run.layout, grid, { factors: run.factors })) } };
  }, [slug, reader, share, reachable], { keepPrevious: true });
  const found = state.data?.found;
  // pending until an answer for this slug is in (the last run stays while the next one loads)
  return { run: found?.run ?? null, order: found?.order ?? [], pending: Boolean(slug) && reachable && state.data?.slug !== slug, reload: state.reload };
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
function useSampleShortcuts(sample: SampleDetail, order: SampleSummary[], enabled: boolean): { sameLevel: (delta: 1 | -1) => Promise<void> } {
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
      "go.run": () => navigate(run ? `/runs/${run}` : sample.project ? runsPath(sample.project) : "/"),
      ...runShortcuts(navigate, sample.project, run),
    },
    enabled,
  );
  return { sameLevel };
}

/** The sample before and after this one in the run grid's order, as two icon links (`.sample-steps`); at an end a
 * faint chevron in the link's place that is not a control. Left out in a health queue (its bar steps instead). */
/** The steps' place while the run's order loads: their two faint ends, so the actions after them stay put. */
function StepsHeld() {
  return (
    <span className="sample-steps" aria-hidden="true">
      {[true, false].map((back) => (
        <span key={String(back)} className="sample-step sample-step-none">
          <Icon name="chevron-right" className={back ? "icon-flip" : undefined} />
        </span>
      ))}
    </span>
  );
}

function Steps({ sample, order }: { sample: SampleDetail; order: SampleSummary[] }) {
  const at = order.findIndex((s) => s.id === sample.id);
  if (at < 0 || order.length < 2) return null;
  const step = (other: SampleSummary | undefined, label: string, back: boolean) => {
    const icon = <Icon name="chevron-right" className={back ? "icon-flip" : undefined} />;
    if (!other) {
      return (
        <span className="sample-step sample-step-none" aria-hidden="true">
          {icon}
        </span>
      );
    }
    return (
      <ScopedLink to={`/samples/${other.id}`} className={`${buttonClass({ variant: "ghost", size: "sm", iconOnly: true })} sample-step`} aria-label={`${label} sample: ${sampleTitle(other)}`} title={`${label} sample: ${sampleTitle(other)}`}>
        {icon}
      </ScopedLink>
    );
  };
  return (
    <nav className="sample-steps" aria-label="Samples of this run, in grid order">
      {step(order[at - 1], "Previous", true)}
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
      <ScopedLink to={sampleLink(other.id, raw)} className={buttonClass({ variant: "ghost", size: "sm", iconOnly: true })} aria-label={`${label} ${LEVEL_LABEL[level]} sample: ${sampleTitle(other)}`} title={`${label} (${key}): ${sampleTitle(other)}`}>
        {icon}
      </ScopedLink>
    ) : (
      <span className="sample-step sample-step-none" aria-hidden="true">
        {icon}
      </span>
    );
  };
  return (
    <nav className="triage-bar" aria-label={`The run's ${LEVEL_LABEL[level]} samples`}>
      <HealthBadge level={level} label={`${LEVEL_LABEL[level][0]!.toUpperCase()}${LEVEL_LABEL[level].slice(1)} queue`} />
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
          <span title={`This sample is not ${LEVEL_LABEL[level]}; the queue has ${plural(ids.length, "sample")}`}>
            <span className="triage-long">This sample is not {LEVEL_LABEL[level]}; the queue has {plural(ids.length, "sample")}</span>
            {/* phones: "–/11", the "k/M" of a sample outside the queue */}
            <span className="triage-short">
              <span className="sr-only">This sample is not {LEVEL_LABEL[level]}: </span>–/<span className="num">{ids.length}</span>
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

/** A branch's share dialog opened from ⋯ or the palette: the branch's `ShareButton`, held out of sight while its
 * dialog is open (the dialog itself shows in the top layer), pressed once it has loaded; `onDone` when the
 * dialog has closed. Focus goes back to what opened it, as the dialog does. */
function BranchShare({ project, sample, branch, onDone }: { project: ProjectDetail; sample: SampleDetail; branch: string; onDone: () => void }) {
  const holder = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = holder.current;
    if (!root) return;
    let pressed = false;
    let shown = false;
    const check = () => {
      const button = root.querySelector<HTMLButtonElement>(".share-button");
      if (!pressed && button) {
        pressed = true;
        button.click();
      }
      const dialog = root.querySelector<HTMLDialogElement>("dialog");
      if (dialog?.open) shown = true;
      else if (shown) onDone();
    };
    const observer = new MutationObserver(check);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    check();
    return () => observer.disconnect();
  }, [onDone]);
  return (
    <span ref={holder} className="sample-branch-share">
      <ShareButton project={project} targetType="branch" targetId={`${sample.id}:${branch}`} rangeOf={{ sampleId: sample.id, branch }} place={`${sampleTitle(sample)} · ${branch}`} label="Share branch" />
    </span>
  );
}

/** The ⋯ menu's and the palette's dialogs. */
type Opened = "compare" | "reproduce" | "tag" | "branch-share" | null;

function SampleHeader({ sample, run, order, orderPending = false }: { sample: SampleDetail; run: RunDetail | null; order: SampleSummary[]; /** The run and its order are still loading. */ orderPending?: boolean }) {
  useEnterProject(sample.project);
  usePageFacts(sample.run_slug, sample.project);
  const share = useShare();
  const inScope = useInScope();
  const appHref = useAppHref();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [opened, setOpened] = useState<Opened>(null);
  const close = useCallback(() => setOpened(null), []);
  const toast = useToast();
  const { sameLevel } = useSampleShortcuts(sample, order, !share);
  const extra = usePageOverflowActions();
  // the project, for the Share buttons and whether this viewer may share (a shared page shares nothing)
  const project = useAsync(() => (!share && sample.project ? api.project(sample.project).catch(() => null) : Promise.resolve(null)), [share, sample.project]);
  const mayShare = project.data ? shareButtonMode(project.data.role, project.data.settings.sharing, false) !== null : false;
  // this viewer's recently viewed samples (this browser keeps them), for Compare with… and /compare; noted
  // again with the run's name once the run has loaded
  const runLabel = run?.name ?? null;
  useEffect(() => {
    if (!share) noteRecent(sample, undefined, undefined, runLabel);
  }, [sample, share, runLabel]);
  // the run page's selected star: the sample last opened from it (this tab only)
  useEffect(() => {
    if (share || !sample.run_slug) return;
    try {
      window.sessionStorage.setItem(`cosmos:last-sample:${sample.run_slug}`, String(sample.id));
    } catch {
      // storage blocked: the run page selects no star
    }
  }, [share, sample.run_slug, sample.id]);

  const queue = healthQueue(params.get("queue"));
  // a shared page reaches the run only through a run link: elsewhere its bare slug would mean nothing there
  const runName = run?.name || (share ? null : sample.run_slug);
  const runPath = sample.run_slug ? `/runs/${sample.run_slug}` : undefined;
  const at = order.findIndex((s) => s.id === sample.id);
  // the run, then where the sample sits in its grid; in a queue the triage bar holds the position
  const crumbs: Crumb[] = [
    ...(runName
      ? [
          {
            label: (
              <>
                <span className="crumb-run" title={runName}>
                  {breakable(runName)}
                </span>
                {run?.pr ? <span className="crumb-pr num">#{run.pr}</span> : null}
              </>
            ),
            to: runPath && inScope(runPath) ? runPath : undefined,
          },
        ]
      : []),
    ...(!queue && at >= 0
      ? [
          {
            label: (
              <span className="sample-crumb-pos">
                Sample <span className="num">{at + 1}</span> of <span className="num">{order.length}</span>
              </span>
            ),
          },
        ]
      : []),
  ];
  const branchParam = params.get("branch");
  const link = () => `${window.location.origin}${appHref(`/samples/${sample.id}${branchParam ? `?branch=${encodeURIComponent(branchParam)}` : ""}`)}`;
  const copyLink = () => {
    void copyText(link()).then((ok) => toast(ok ? "Link copied" : "Couldn't copy the link"));
  };
  const where = sampleTitle(sample);
  // with one branch the sample's Share dialog also narrows a link to a range of its messages (no Share branch)
  const only = sample.branches.length === 1 ? sample.branches[0]!.key : null;
  const branch = branchParam ?? defaultBranch(sample.branches) ?? null;
  const shareBranch = mayShare && sample.branches.length > 1 && branch !== null;
  const shareSample = () => document.querySelector(".sample-head")?.querySelector<HTMLButtonElement>(".share-button")?.click();
  const audited = isAudited(sample);
  const showEvents = params.get("events") !== "0";
  const showReplayed = params.get("replayed") === "1";
  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  // after the menu has closed and given focus back to ⋯, so the dialog returns focus there
  const later = (which: Opened) => () => window.setTimeout(() => setOpened(which), 0);
  const overflow: MenuEntry[] = [
    { label: "Compare with…", icon: "columns", onSelect: later("compare") },
    ...(shareBranch ? [{ label: "Share this branch…", icon: "share" as const, onSelect: later("branch-share") }] : []),
    { label: "Reproduce…", icon: "terminal", onSelect: later("reproduce") },
    { label: "Copy link", icon: "link", onSelect: copyLink },
    ...(sample.project ? [{ label: "Add a tag…", icon: "plus" as const, onSelect: later("tag") }] : []),
    ...(extra.length ? (["separator"] as MenuEntry[]) : []),
    ...extra.map((a): MenuEntry => ({ label: a.label, icon: a.icon, kbd: a.kbd, disabled: a.disabled, onSelect: a.run, to: a.to, href: a.href })),
  ];
  usePaletteActions(
    share
      ? []
      : [
          { id: "sample.compare", label: "Compare this transcript with…", icon: "columns", run: () => setOpened("compare") },
          ...(mayShare ? [{ id: "sample.share", label: "Share this sample", icon: "share" as const, kbd: "s", run: shareSample }] : []),
          ...(shareBranch ? [{ id: "sample.share-branch", label: "Share this branch", icon: "share" as const, run: () => setOpened("branch-share") }] : []),
          { id: "sample.reproduce", label: "Reproduce this sample", icon: "terminal", run: () => setOpened("reproduce") },
          { id: "sample.copy-link", label: "Copy a link to this sample", icon: "link", run: copyLink },
          ...(sample.project ? [{ id: "sample.tag", label: "Add a tag to this sample", icon: "plus" as const, run: () => setOpened("tag") }] : []),
          ...(runPath ? [{ id: "sample.run", label: "Go to the run", kbd: "g r", run: () => navigate(runPath) }] : []),
          { id: "sample.next", label: "Next sample with the same health", kbd: "e", run: () => void sameLevel(1) },
          { id: "sample.prev", label: "Previous sample with the same health", kbd: "Shift+E", run: () => void sameLevel(-1) },
          ...(audited
            ? [
                { id: "sample.events", label: showEvents ? "Hide auditor events" : "Show auditor events", run: () => setParam("events", showEvents ? "0" : null) },
                { id: "sample.replayed", label: showReplayed ? "Hide replayed ops" : "Show replayed ops", run: () => setParam("replayed", showReplayed ? null : "1") },
              ]
            : []),
          { id: "sample.keys", label: "Show keyboard shortcuts", icon: "question", kbd: "?", run: openShortcutHelp },
        ],
  );
  return (
    <>
      <TriageBar sample={sample} order={order} />
      <PageHeader
        // on phones the run's name and the sample's place take a line each; until the run lands the crumbs hold its
        // slug alone, so they keep both lines (in a queue the triage bar holds the place: one line)
        className={share ? "sample-head sample-head-shared" : cx("sample-head", !queue && "sample-head-two-crumbs")}
        crumbs={crumbs.length ? crumbs : undefined}
        title={
          <span className="sample-title">
            <span className="mono">{breakable(sample.scenario)}</span>
            <span className="sample-title-sep"> / </span>
            <span className="mono">{breakable(sample.condition)}</span>
            {/* the dataset's sample id; on phones it is left to Details, so the title keeps to one line */}
            <span className="sample-title-id">
              <span className="sample-title-sep"> / </span>
              <span className="mono" title="The sample's id in its dataset">
                {breakable(sample.sample_id)}
              </span>
            </span>
            <span className="sample-title-sep"> / </span>
            <span className="mono">epoch {sample.epoch}</span>
          </span>
        }
        badges={
          sample.factor_values?.length ? (
            <span className="sample-factors" aria-label="Factor values">
              {sample.factor_values.map((f) => (
                <MetaBadge key={f.key} kind="factor" title={`${f.label}: ${f.value}`}>
                  {f.label} {f.value_label}
                </MetaBadge>
              ))}
            </span>
          ) : undefined
        }
        actions={
          <>
            {/* in a health queue the triage bar is the one prev/next (its steps keep the queue) */}
            {!queue ? orderPending ? <StepsHeld /> : <Steps sample={sample} order={order} /> : null}
            {!share && sample.project ? <ShareButton project={project.data ?? sample.project} targetType="sample" targetId={String(sample.id)} place={where} rangeOf={only ? { sampleId: sample.id, branch: only } : undefined} /> : null}
            {/* a shared page has only its link to copy */}
            {share ? <CopyButton text={link} label="Copy link" className="sample-copy-link" /> : null}
          </>
        }
        overflow={!share ? <OverflowMenu items={overflow} label="More sample actions" /> : undefined}
        aside={!share ? <PanelToggle /> : undefined}
      />
      <OutcomeStrip sample={sample} provisional={provisionalState(sample.live_state, run) !== null} />
      {!share && sample.project ? <SampleOwnTags sample={sample} project={sample.project} /> : null}
      {/* a shared page compares, reproduces and tags nothing */}
      {!share ? <CompareWithDialog sample={sample} open={opened === "compare"} onClose={close} /> : null}
      {opened === "reproduce" ? <ReproduceDialog sample={sample.id} onClose={close} /> : null}
      {!share && sample.project ? <AddTagDialog project={sample.project} targetType="sample" targetId={String(sample.id)} label="this sample" open={opened === "tag"} onClose={close} /> : null}
      {opened === "branch-share" && project.data && branch ? <BranchShare project={project.data} sample={sample} branch={branch} onDone={close} /> : null}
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

/** The sample's own tags under its outcome line, only when it carries some; adding one is ⋯ › Add a tag…. */
function SampleOwnTags({ sample, project }: { sample: SampleDetail; project: string }) {
  const tags = useTags({ target_type: "sample", target_id: String(sample.id) });
  const vocabulary = useProjectTags(project);
  // the sample says whether it carries tags, so their row is held while they load
  if (!tags.data && !tags.error && sample.tags?.length)
    return (
      <div className="sample-tags sample-own-tags">
        <TagsPlaceholder />
      </div>
    );
  if (!tags.data?.length) return null;
  return (
    <div className="sample-tags sample-own-tags">
      <TargetTags project={project} targetType="sample" targetId={String(sample.id)} tags={tags.data} vocabulary={vocabulary.data} label="this sample" add={false} />
    </div>
  );
}

/** The side panel on the Branches, Diff, Exposure and Timeline tabs: the sample as the context and the target,
 * and its sample-level Details (the Transcript tab registers its own, with the branch being read). */
function SamplePanel({ sample, tab }: { sample: SampleDetail; tab: Tab }) {
  const phone = usePhone();
  const id = String(sample.id);
  const details = useMemo(
    () => sampleDetails({ sample, seat: seatOf(sample), legendSource: [], tab, onLeave: phone ? closePanel : undefined }),
    [sample, tab, phone],
  );
  usePanel({
    kind: "sample",
    scope: { sample: sample.id },
    context: { type: "sample", id, url: `/samples/${id}`, label: sampleTitle(sample) },
    targets: [{ target_type: "sample", target_id: id, label: "this sample" }],
    details,
  });
  return null;
}

/** Still shapes of the header band, the sample bar and the first messages while the sample loads; the header's
 * alone (not a load) above an error. */
function SampleSkeleton({ rows = true }: { rows?: boolean }) {
  return (
    <>
      <div className="sample-head-skeleton" aria-hidden="true">
        <div className="skeleton sample-skeleton-crumb" />
        <div className="skeleton sample-skeleton-title" />
        <div className="skeleton sample-skeleton-outcome" />
      </div>
      <div className="sample-bar sample-bar-skeleton" aria-hidden="true" />
      {rows ? <Skeleton variant="transcript" rows={6} label="Loading the sample" /> : null}
    </>
  );
}

export function SamplePage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const requested = TABS.some((t) => t.id === params.get("tab")) ? (params.get("tab") as Tab) : "transcript";
  const reader = useReader();
  const share = useShare();
  const oneBranch = share?.info.target_type === "branch";
  const sample = useAsync((signal) => reader.sample(id, signal), [id, reader]);
  const data = sample.data;
  // the run of the last sample shown: previous and next stay in one run, so its order is not asked for again
  // while the next sample loads
  const [runSlug, setRunSlug] = useState<string | undefined>(undefined);
  if (data && data.run_slug !== runSlug) setRunSlug(data.run_slug);
  const { run, order, pending: orderPending, reload: reloadRun } = useRunOrder(runSlug);
  const me = useMe();
  // a provisional sample of a live run (spec 21) is asked for again until its run is final; the transcript is
  // drawn again only when the reader asks ("Show them"), so nothing moves under them. Its run is asked for again
  // every minute (it may stall, and its samples grow: "Sample k of N") and whenever the sample's state moves.
  useLivePoll((hidden) => samplePollDelay(data?.live_state, run, hidden), sample.reload);
  useLivePoll((hidden) => (samplePollDelay(data?.live_state, run, hidden) === null ? null : STALLED_POLL_MS), reloadRun);
  const [drawn, setDrawn] = useState<{ id: string; seen: number; rev: number; replaced: boolean; was: ProvisionalState | null } | null>(null);
  const current = data && String(data.id) === id ? data : undefined;
  // undefined until the sample's run is in (a final run's leftover live state is not provisional)
  const provisional = current && !orderPending ? provisionalState(current.live_state, run) : undefined;
  if (current && drawn?.id !== id) setDrawn({ id, seen: messageTotal(current), rev: 0, replaced: false, was: provisional ?? null });
  else if (current && drawn && provisional !== undefined && drawn.was !== provisional) {
    // the sample turned final (its run's files were parsed): its final transcript replaces the provisional one
    // drawn at open, in place, once; the reader is told in one line
    const final = becameFinal(drawn.was, provisional);
    setDrawn({ ...drawn, was: provisional, ...(final ? { seen: messageTotal(current), rev: drawn.rev + 1, replaced: true } : {}) });
  }
  // turned final through its run (whose poll may see `ready` first): the sample's score and health come too
  const replacedAt = drawn?.replaced ? drawn.rev : null;
  const reloadSample = sample.reload;
  useEffect(() => {
    if (replacedAt !== null) reloadSample();
  }, [replacedAt, reloadSample]);
  const liveState = current ? (current.live_state ?? null) : undefined;
  const lastLive = useRef<{ id: string; state: string | null } | null>(null);
  useEffect(() => {
    if (liveState === undefined) return;
    // the sample's state moved (it finished, or its run's files were parsed): its run has moved on too
    if (lastLive.current?.id === id && lastLive.current.state !== liveState) reloadRun();
    lastLive.current = { id, state: liveState };
  }, [id, liveState, reloadRun]);
  const seen = drawn?.id === id ? drawn.seen : current ? messageTotal(current) : 0;
  const showNew = () => current && drawn && setDrawn({ ...drawn, seen: messageTotal(current), rev: drawn.rev + 1 });
  const replaced = drawn?.id === id && drawn.replaced && provisional === null;
  // the one title format (lib/shell.ts documentTitle, as api/previews.py titles the link):
  // release_team / l1 / epoch 1 · <run> · <project> · cosmos; a shared page names the run only when it knows it
  const projectName = share ? share.info.project.name : data && (me?.projects.find((p) => p.slug === data.project)?.name ?? data.project);
  const runTitle = run?.name || (share || !data?.run_slug ? null : `Run ${data.run_slug}`);
  const notFound = sample.error instanceof ApiError && sample.error.status === 404;
  useDocumentTitle(notFound ? "Sample not found" : data ? sampleTitle(data) : `Sample ${id}`, data ? [projectName, runTitle] : []);
  const arrive = useArrival(data !== undefined, id);

  // The share rail's tab, asked for by the outcome line where the page has no side panel: the Transcript tab
  // shows it (on phones, in its sheet).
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

  // the sample bar: its height for what sits under it (--toolbar-h on the page), its slot for the Transcript
  // tab's view controls
  const pageRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const tabs = data ? tabsOf(data, oneBranch) : [];
  const tab = tabs.some((t) => t.id === requested) ? requested : "transcript";
  useStickyTop(pageRef, barRef, [data !== undefined, tab]);

  // as for a run: the calm not-found page (other failures keep the error box with its retry)
  if (notFound) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Sample not found" />
      </div>
    );
  }
  return (
    <div className="page sample-page" ref={pageRef}>
      {sample.error ? (
        <>
          <SampleSkeleton rows={false} />
          <ErrorBox error={sample.error} onRetry={sample.reload} />
        </>
      ) : !data ? (
        <SampleSkeleton />
      ) : (
        <div className={cx("sample-body", arrive)}>
          <RailContext.Provider value={rail}>
            <SampleBarSlot.Provider value={slot}>
              <SampleHeader sample={data} run={run} order={order} orderPending={orderPending} />
              <ProvisionalNote sample={data} run={run} seen={seen} onShow={showNew} />
              {replaced ? (
                <p className="sample-replaced small muted" role="status">
                  This sample is final now: its transcript was drawn again from the run's files.
                </p>
              ) : null}
              {data.error ? (
                <Callout tone="danger" role="alert" title="This sample raised an error" className="error-box sample-error-box">
                  <p id="sample-error" className="mono small">
                    {data.error}
                  </p>
                </Callout>
              ) : null}
              <div className="sample-bar" ref={barRef}>
                <SampleTabs tab={tab} sample={data} oneBranch={oneBranch} />
                <div className="sample-bar-slot" ref={setSlot} />
              </div>
              {!share && tab !== "transcript" ? <SamplePanel sample={data} tab={tab} /> : null}
              <div
                {...(tabs.length > 1 ? { role: "tabpanel", "aria-labelledby": tabId(PANELS, tab) } : {})}
                id={`${PANELS}-${tab}`}
                className={`tab-panel${tabs.length > 1 ? "" : " tab-panel-only"}`}
                data-reading={tab === "transcript" || tab === "diff" ? "" : undefined}
              >
                <PartBoundary label="This tab" resetKey={tab}>
                  {tab === "transcript" ? <TranscriptTab sample={data} revision={drawn?.rev ?? 0} anchors={anchorsOpen(data.live_state, run)} /> : null}
                  {tab === "branches" ? (
                    <Suspense fallback={<Loading rows={6} />}>
                      <BranchesTab sample={data} />
                    </Suspense>
                  ) : null}
                  {tab === "diff" ? <DiffTab sample={data} /> : null}
                  {tab === "exposure" ? <ExposureTab sample={data} /> : null}
                  {tab === "timeline" ? <TimelineTab sample={data} /> : null}
                </PartBoundary>
              </div>
            </SampleBarSlot.Provider>
          </RailContext.Provider>
        </div>
      )}
    </div>
  );
}
