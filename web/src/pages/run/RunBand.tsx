// The run page's header band (docs/specs/18 §2.1, "Header band"): the crumb and title row with the page's
// actions, the counted header (the whole run's counts, and the grid's health filter), the tags line, the meta
// line, the baseline line and the callouts under them.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Comparison, HealthLevel, ProjectDetail, RunDetail, Tag } from "../../api";
import { RunStatusBadge } from "../../components/Badges";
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
      uploaded {timeAgo(run.created_at)}
    </span>,
    <span key="size" className="num">
      {formatBytes(run.bytes)}
    </span>,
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
              {!ready || run.stalled ? <RunStatusBadge status={run.status} stalled={run.stalled} /> : null}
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
      {stalled ? (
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
