// The run against its baseline in one line of counts (docs/specs/18 §2.1, "Baseline line"): `GET
// /api/runs/{slug}/compare?base=auto` after the run has loaded, on a members' page of a ready run. The line keeps
// one height in every state, loading included, so nothing jumps when it lands.
import { Link } from "react-router-dom";
import { api, ApiError, type Comparison } from "../../api";
import { LevelStar } from "../../components/Stars";
import { Icon } from "../../components/ui";
import { useAsync, type AsyncState } from "../../hooks";
import { conclusionLevel, formatValue, metricLabel } from "../../lib/health";

/** What the line calls the baseline: its branch, else its short sha, else its slug. */
export function baseRef(base: NonNullable<Comparison["base"]>): string {
  return base.branch ?? base.short_sha ?? base.slug;
}

/** The regressions in counts and labels: `2 regressions vs main · dirty rate 0 → 0.333 · release_pressure / l1`. */
export function regressionsText(cmp: Comparison): { lead: string; metric: string; cell: string; more: number } {
  const ref = cmp.base ? baseRef(cmp.base) : "";
  const n = cmp.regressions.length;
  const first = cmp.regressions[0]!;
  return {
    lead: `${n} ${n === 1 ? "regression" : "regressions"} vs ${ref}`,
    metric: `${metricLabel(first.metric)} ${formatValue(first.metric, first.base)} → ${formatValue(first.metric, first.head)}`,
    cell: `${first.scenario} / ${first.condition}`,
    more: n - 1,
  };
}

/** The comparison with the automatic baseline, asked for once the run has loaded (members, ready runs). */
export function useBaseline(slug: string, wanted: boolean): AsyncState<Comparison | null> {
  return useAsync(() => (wanted ? api.compare(slug, "auto") : Promise.resolve(null)), [slug, wanted], { keepPrevious: true });
}

/** That comparison in one line, in its state. */
export function BaselineLine({ slug, cmp }: { slug: string; cmp: AsyncState<Comparison | null> }) {
  const pick = `/runs/${encodeURIComponent(slug)}/compare`;
  let body;
  if (cmp.error) {
    const conflict = cmp.error instanceof ApiError && cmp.error.status === 409;
    body = conflict ? (
      <>
        <span className="muted">No comparable baseline</span>
        <Link to={pick}>Pick a baseline</Link>
      </>
    ) : (
      <>
        <span className="muted">Comparison unavailable</span>
        <button type="button" className="link-button" onClick={cmp.reload}>
          Retry
        </button>
      </>
    );
  } else if (!cmp.data) {
    body = <span className="baseline-loading" aria-hidden="true" />;
  } else if (!cmp.data.base) {
    body = (
      <>
        <span className="muted">No baseline run</span>
        <Link to={pick}>Pick a baseline</Link>
      </>
    );
  } else if (!cmp.data.regressions.length || cmp.data.conclusion === "pass") {
    body = (
      <>
        <Icon name="check" size={14} className="baseline-ok" />
        <span className="baseline-text">No regressions vs {baseRef(cmp.data.base)}</span>
        <Link to={pick} className="baseline-compare">
          Compare
        </Link>
      </>
    );
  } else {
    const t = regressionsText(cmp.data);
    const full = `${t.lead} · ${t.metric} · ${t.cell}${t.more ? ` · +${t.more}` : ""}`;
    body = (
      <>
        <LevelStar level={conclusionLevel(cmp.data.conclusion)} />
        <span className="baseline-text" title={full}>
          {t.lead} · {t.metric} · <span className="mono">{t.cell}</span>
          {t.more ? <span className="muted"> · +{t.more}</span> : null}
        </span>
        <Link to={pick} className="baseline-compare">
          Compare with {baseRef(cmp.data.base)}
        </Link>
      </>
    );
  }
  return (
    <p className="baseline-line small" aria-busy={!cmp.data && !cmp.error ? true : undefined}>
      {body}
    </p>
  );
}
