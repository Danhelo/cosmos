// The run page's header band (docs/specs/18 §2.1, "Header band"): the crumb and title row with the page's
// actions, the counted header (the whole run's counts, and the grid's health filter), the tags line, the meta
// line, the baseline line and the callouts under them.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Comparison, HealthLevel, ProjectDetail, RunDetail, Tag } from "../../api";
import { PartialBadge, RunStatusBadge } from "../../components/Badges";
import { HealthBadge } from "../../components/Health";
import { useProjectTags } from "../../components/Highlights";
import { ScopedLink } from "../../components/ScopedLink";
import { ShareButton, ShareButtonHeld } from "../../components/ShareButton";
import { PanelToggle } from "../../components/SidePanel";
import { ErrorBox } from "../../components/States";
import { TagsPlaceholder, TargetTags } from "../../components/Tags";
import { Term } from "../../components/Term";
import { Callout, cx, OverflowMenu, PageHeader, usePhone, type MenuEntry } from "../../components/ui";
import { useMe, useShare, type AsyncState } from "../../hooks";
import { adapterBadges } from "../../lib/adapters";
import { formatBytes, formatDate, timeAgo } from "../../lib/format";
import { ciLabel } from "../../lib/github";
import { runScore } from "../../lib/grid";
import { LEVEL_LABEL, LEVELS } from "../../lib/health";
import { lastHeard, liveRunState, runLiveCounts, shownBytes, whenVerb } from "../../lib/liveRun";
import { runsPath } from "../../lib/projects";
import { provenance } from "../../lib/provenance";
import { breakable } from "../../lib/wrap";
import { BaselineLine } from "./BaselineLine";

/** The parser's message without its "parse failed:" lead-in, which the callout's title already says. */
function parseError(error: string | null | undefined): string {
  return (error ?? "").replace(/^\s*parse failed:\s*/i, "") || "No details recorded.";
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

/** The meta line: commit, branch, who uploaded it and how, when, its size and frameworks. */
function runMeta(run: RunDetail): ReactNode[] {
  const size = shownBytes(run);
  const tree = new Map(provenance(run.manifest)).get("Working tree");
  const frameworks = adapterBadges(run.adapters)
    .filter((b) => b.name !== "agents")
    .map((b) => b.label);
  return [
    run.sha ? (
      <ScopedLink key="sha" className="mono" to={runsPath(run.project, `?pr=${run.pr ?? ""}&sha=${run.sha}`)} title={`The runs of commit ${run.sha}`}>
        {run.short_sha ?? run.sha.slice(0, 7)}
      </ScopedLink>
    ) : null,
    run.branch ? (
      <span key="branch" className="run-meta-branch">
        on {run.branch}
      </span>
    ) : null,
    ciLabel(run.source) ? <CiSourceLink key="via" run={run} /> : run.uploader ? <span key="uploader">{run.uploader}</span> : null,
    <span key="when" title={formatDate(run.created_at)}>
      {whenVerb(run)} {timeAgo(run.created_at)}
    </span>,
    // a streaming run has no files yet, so no size
    size === null ? null : (
      <span key="size" className="num">
        {formatBytes(size)}
      </span>
    ),
    frameworks.length ? <span key="fw">{frameworks.join(" + ")}</span> : null,
    tree && tree !== "clean" ? (
      <span key="tree" className="run-meta-dirty">
        uncommitted changes
      </span>
    ) : null,
  ].filter((m) => m !== null);
}

/** One cell of the counted header: the number above its label. A button cell (`button.run-count`) covers its
 * whole cell; a level with no sample is plain and muted. */
function Count({ n, label, tone, pressed, name, onPress, children }: { n: number; label: ReactNode; tone: string; pressed?: boolean; name?: string; onPress?: () => void; children?: ReactNode }) {
  const zero = n === 0 && tone !== "samples";
  // samples is pressed while nothing is filtered; only a pressed level is drawn pressed (the filter)
  return (
    <div className={cx("run-count-cell", `run-count-${tone}`, zero && "is-zero", pressed && tone !== "samples" && "is-pressed")}>
      <dt>{label}</dt>
      <dd className="mono num">
        {onPress && !zero ? (
          <button type="button" className="run-count" aria-pressed={pressed} aria-label={name} onClick={onPress}>
            {children ?? n}
          </button>
        ) : (
          (children ?? n)
        )}
      </dd>
    </div>
  );
}

const TERM_OF_LEVEL: Record<HealthLevel, string> = { clean: "unflagged", notice: "warning", dirty: "problem" };

/** The counted header: always the whole run's counts, whatever the grid is narrowed to. The level cells set the
 * grid's health filter; samples clears it. */
function RunCounts({ run, level, onLevel, audited }: { run: RunDetail; level: HealthLevel | null; onLevel: (level: HealthLevel | null) => void; audited: boolean }) {
  const share = useShare();
  const phone = usePhone();
  const ready = run.status === "ready";
  if (runLiveCounts(run)) return <LiveCounts run={run} />;
  if (!ready) {
    return (
      <div className="run-counts run-counts-skeleton" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="run-count-placeholder" />
        ))}
      </div>
    );
  }
  const health = run.health;
  const ops = run.interventions;
  const opsNumber = (
    <>
      {ops.applied} <span className="run-count-slash">/</span> {ops.rejected}
    </>
  );
  const score = runScore(run.samples);
  return (
    <dl className="run-counts" data-level={health?.level}>
      <Count n={run.samples.length} label="samples" tone="samples" pressed={level === null} name="Show every sample" onPress={health ? () => onLevel(null) : undefined} />
      {score ? (
        <div className="run-count-cell run-count-score">
          <dt>
            <Term id="score">{score.kind === "passed" ? "passed" : "mean score"}</Term>
            {score.scorer ? <span className="run-count-scorer"> · {score.scorer}</span> : null}
            {score.scored < score.total ? <span className="run-count-scorer"> · {score.scored} scored</span> : null}
          </dt>
          <dd className="mono num">
            {score.kind === "passed" ? (
              <>
                {score.passed} <span className="run-count-slash">/</span> {score.scored}
              </>
            ) : (
              // two places: the header's numbers share one row on a phone
              score.mean.toFixed(2)
            )}
          </dd>
        </div>
      ) : null}
      {health
        ? LEVELS.map((l) => {
            const n = health.samples[l];
            return <Count key={l} n={n} label={<Term id={TERM_OF_LEVEL[l]}>{LEVEL_LABEL[l]}</Term>} tone={l} pressed={level === l} name={`Show only the ${n} ${LEVEL_LABEL[l]} samples`} onPress={() => onLevel(level === l ? null : l)} />;
          })
        : null}
      {audited ? (
        <div className="run-count-cell run-count-ops">
          <dt>
            <Term id="ops-applied-rejected">{phone ? "ops ✓ / ✗" : "auditor ops applied / rejected"}</Term>
          </dt>
          <dd className="mono num">
            {share ? (
              opsNumber
            ) : (
              <Link to="?tab=interventions" className="run-count run-count-link">
                {opsNumber}
              </Link>
            )}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

/** A live run's counted header (spec 21 §1), until its final parse: samples finished of the total ("12 of 18",
 * or "12" while the total is not known), running (not heard from, once the run stalled: nothing is known to
 * run), dropped streams and errors when there are some, and when cosmos last heard from it. The numbers change
 * in place on each poll; they never count up. */
function LiveCounts({ run }: { run: RunDetail }) {
  const counts = runLiveCounts(run)!;
  const heard = lastHeard(run.live);
  return (
    <dl className="run-counts run-counts-live" data-live={liveRunState(run) ?? undefined}>
      <div className="run-count-cell run-count-samples">
        <dt>samples done</dt>
        <dd className="mono num">
          {counts.finished}
          {counts.total === null ? null : (
            <>
              {" "}
              <span className="run-count-slash">/</span> {counts.total}
            </>
          )}
        </dd>
      </div>
      {counts.quiet ? (
        <div className="run-count-cell run-count-quiet">
          <dt>not heard from</dt>
          <dd className="mono num">{counts.quiet}</dd>
        </div>
      ) : (
        <div className={cx("run-count-cell", "run-count-running", counts.running === 0 && "is-zero")}>
          <dt>running</dt>
          <dd className="mono num">{counts.running}</dd>
        </div>
      )}
      {counts.dropped ? (
        <div className="run-count-cell run-count-dropped">
          <dt>dropped</dt>
          <dd className="mono num">{counts.dropped}</dd>
        </div>
      ) : null}
      {counts.errors ? (
        <div className="run-count-cell run-count-dirty">
          <dt>{counts.errors === 1 ? "error" : "errors"}</dt>
          <dd className="mono num">{counts.errors}</dd>
        </div>
      ) : null}
      <div className="run-count-cell run-count-heard">
        <dt>last heard</dt>
        <dd className="num" title={formatDate(heard)}>
          {timeAgo(heard)}
        </dd>
      </div>
    </dl>
  );
}

/** One line under a live run's callout when the server dropped some samples' streams (a secret-scan hit or a
 * size cap; the API gives no reason): those samples go on, and their messages come with the run's files. */
function droppedLine(run: RunDetail): ReactNode {
  const dropped = runLiveCounts(run)?.dropped ?? 0;
  if (!dropped) return null;
  return (
    <p className="run-live-dropped">
      {dropped === 1 ? "One sample's stream was dropped" : `${dropped} samples' streams were dropped`}; {dropped === 1 ? "its" : "their"} messages come with the run's files.
    </p>
  );
}

/** The callout under a live run's band: what its state means and what it lacks until its files are uploaded. */
function LiveCallout({ run }: { run: RunDetail }) {
  const state = liveRunState(run);
  const dropped = droppedLine(run);
  const after = "Results, health and the baseline come after the run, when its files are uploaded.";
  if (state === "running") {
    return (
      <Callout tone="info" role="status" title="This run is live" className="run-callout run-live-callout">
        Samples appear as they start and finish, and what they show is provisional until the run's files are uploaded. {after} The page updates by itself.
        {dropped}
      </Callout>
    );
  }
  if (state === "ended") {
    return (
      <Callout tone="info" role="status" title={`The run ${run.live?.end_state === "finished" || !run.live?.end_state ? "finished" : `ended (${run.live.end_state})`}`} className="run-callout run-live-callout">
        It shows what arrived while it ran until its files are uploaded with <code>cosmos upload</code>. The page updates by itself.
        {dropped}
      </Callout>
    );
  }
  if (state === "stalled") {
    return (
      <Callout tone="notice" role="status" title="This live run stalled" className="run-callout run-live-callout">
        Nothing has arrived since {formatDate(lastHeard(run.live))}. It keeps what arrived; an upload of its files still continues it. Without one it is closed as partial.
        {dropped}
      </Callout>
    );
  }
  if (state === "partial") {
    return (
      <Callout tone="notice" role="status" title="Partial: this run did not finish uploading" className="run-callout run-live-callout">
        Its stream stopped and its files never came, so it keeps what arrived while it was live: samples may be missing, and the ones here may lack their scores and the end of their transcripts.
      </Callout>
    );
  }
  return null;
}

export interface RunBandProps {
  run: RunDetail;
  /** The project, for the Share button (members); null while it loads or on a share link. */
  project: ProjectDetail | null;
  overflow: MenuEntry[];
  pin: ReactNode;
  level: HealthLevel | null;
  onLevel: (level: HealthLevel | null) => void;
  audited: boolean;
  /** The run's own tags (members): the tags line shows when there are some. */
  tags: Tag[] | undefined;
  /** The comparison with the baseline (members' pages of a ready run). */
  baseline: AsyncState<Comparison | null>;
}

export function RunBand({ run, project, overflow, pin, level, onLevel, audited, tags, baseline }: RunBandProps) {
  const share = useShare();
  const me = useMe();
  const phone = usePhone();
  const vocabulary = useProjectTags(share ? undefined : run.project);
  const ready = run.status === "ready";
  const pending = run.status !== "ready" && run.status !== "failed";
  const stalled = pending && Boolean(run.stalled);
  // Only the uploader's own re-run resumes the upload; anyone else's starts a second run.
  const resumer = me && run.uploader === me.login ? "You can" : run.uploader ? `${run.uploader} can` : "Its uploader can";
  const pr = run.pr ? (
    share ? (
      <span className="run-pr num">PR #{run.pr}</span>
    ) : (
      <ScopedLink className="run-pr num" to={runsPath(run.project, `?pr=${run.pr}`)} title={`The runs of PR #${run.pr}`}>
        PR #{run.pr}
      </ScopedLink>
    )
  ) : null;
  const meta = phone ? [] : runMeta(run);
  return (
    <div className="run-band">
      <div className="run-title-row">
        <nav className="crumbs run-crumbs" aria-label="Breadcrumbs">
          {share ? <span>{share.info.project.name}</span> : <ScopedLink to={runsPath(run.project)}>Runs</ScopedLink>}
          <span className="crumb-sep" aria-hidden="true">
            /
          </span>
          {run.study ? (
            <>
              <ScopedLink to={`/studies/${encodeURIComponent(run.study.slug)}`} title={`Study ${run.study.name}`} className="run-crumb-study">
                {run.study.name}
              </ScopedLink>
              <span className="crumb-sep" aria-hidden="true">
                /
              </span>
            </>
          ) : null}
        </nav>
        <PageHeader
          className="run-head"
          title={run.name ? breakable(run.name) : <span className="mono">{run.slug}</span>}
          badges={
            <>
              {pr}
              {!ready || run.stalled ? <RunStatusBadge status={run.status} stalled={run.stalled} live={run.live} /> : null}
              {run.partial ? <PartialBadge /> : null}
              {run.health && ready ? <HealthBadge level={run.health.level} /> : null}
              <span className="run-marks" />
            </>
          }
          pin={share ? undefined : pin}
          actions={!share && ready ? project ? <ShareButton project={project} targetType="run" targetId={run.slug} /> : <ShareButtonHeld /> : undefined}
          overflow={!share && overflow.some((item) => item !== "separator") ? <OverflowMenu items={overflow} label="More run actions" /> : undefined}
          aside={share ? undefined : <PanelToggle />}
        />
      </div>
      <RunCounts run={run} level={level} onLevel={onLevel} audited={audited} />
      {!share && tags?.length ? (
        <div className="run-tags">
          <TargetTags project={run.project} targetType="run" targetId={run.slug} tags={tags} vocabulary={vocabulary.data} label="this run" add={false} />
        </div>
      ) : !share && !tags && run.tags?.length ? (
        <div className="run-tags">
          <TagsPlaceholder />
        </div>
      ) : null}
      {meta.length ? (
        <p className="page-header-meta run-meta">
          {meta.map((m, i) => (
            <span key={i} className="run-meta-item">
              {i ? <span className="run-meta-sep"> · </span> : null}
              {m}
            </span>
          ))}
        </p>
      ) : null}
      {!share && ready ? <BaselineLine slug={run.slug} cmp={baseline} /> : null}
      {run.status === "failed" ? <ErrorBox title="This run could not be parsed" mono error={new Error(parseError(run.error))} className="run-callout" /> : null}
      {run.reindex_error ? (
        <Callout tone="notice" role="status" title="Re-parsing this run failed" className="run-callout">
          It still shows the data from its previous parse. <span className="mono small">{run.reindex_error}</span>
        </Callout>
      ) : null}
      {run.status === "running" || run.partial ? (
        <LiveCallout run={run} />
      ) : stalled ? (
        <Callout tone="notice" role="status" title="This upload stalled" className="run-callout">
          Nothing has arrived for over an hour, so it was probably interrupted. {resumer} resume it by running the same <code>cosmos upload</code> again; an abandoned upload is deleted automatically.
        </Callout>
      ) : pending ? (
        <Callout tone="info" role="status" className="run-callout">
          This run is <strong>{run.status}</strong>. The page refreshes when it is ready.
        </Callout>
      ) : null}
    </div>
  );
}

/** Still shapes of the band while the run loads (and above a load error): the title bar, five counts, the meta bar. */
export function RunBandSkeleton() {
  return (
    <div className="run-band run-band-skeleton" aria-hidden="true">
      <span className="skeleton run-skeleton-title" />
      <div className="run-counts run-counts-skeleton">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="run-count-placeholder" />
        ))}
      </div>
      <span className="skeleton run-skeleton-meta" />
    </div>
  );
}
