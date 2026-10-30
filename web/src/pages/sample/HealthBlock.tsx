import type { ReactNode } from "react";
import type { Intervention, SampleDetail } from "../../api";
import { HealthBadge, HealthIcon, revealOnPage } from "../../components/Health";
import { ScopedLink } from "../../components/ScopedLink";
import { useAsync, useReader, useShare } from "../../hooks";
import { limitLabel } from "../../lib/adapters";
import { flagInfo, orderFlags, severityLevel } from "../../lib/health";
import { momentHref } from "../../lib/links";
import { projectPath } from "../../lib/projects";

/** Ops linked one by one before the rest go to the interventions page. */
const OPS_SHOWN = 4;

function OnPage({ id, children }: { id: string; children: ReactNode }) {
  return (
    <a href={`#${id}`} onClick={(e) => revealOnPage(e, id)}>
      {children}
    </a>
  );
}

/** The sample's ops on every branch (original ones, not replays), in branch order. A shared page reads the
 * branches its link shows (a branch link: its branch's). */
export function useSampleOps(sample: SampleDetail) {
  const reader = useReader();
  const keys = sample.branches.map((b) => b.key).join(",");
  return useAsync(
    () => Promise.all(sample.branches.map((b) => reader.events(sample.id, b.key).catch(() => null))).then((events) => events.flatMap((e) => e?.interventions ?? [])),
    [sample.id, keys, reader],
  );
}

/** Which ops a health flag is about: the rejected ones, or the applied ones off the auditor's seat. */
export const FLAG_OPS: Record<string, (op: Intervention) => boolean> = {
  rejected_ops: (op) => op.outcome === "rejected",
  off_seat: (op) => op.off_seat && op.outcome === "applied",
};

/** The sample's ops of one kind on every branch (original ones, not replays), each linked to its moment.
 * A shared page has no interventions page: it lists the ops it reads (a branch link: its branch's) only. */
function OpLinks({ sample, pick, all }: { sample: SampleDetail; pick: (op: Intervention) => boolean; all: string }) {
  const shared = useShare() !== null;
  const loaded = useSampleOps(sample);
  const ops = { data: loaded.data?.filter(pick) };
  const shown = (ops.data ?? []).slice(0, OPS_SHOWN);
  const more = (ops.data?.length ?? 0) - shown.length;
  return (
    <span className="flag-links">
      {shown.map((op) => (
        <ScopedLink key={op.id} to={momentHref(sample.id, op.branch_key, op.revision)} title={op.reason || op.op}>
          {op.op} · {op.branch_key} r{op.revision}
        </ScopedLink>
      ))}
      {shared ? (
        more > 0 ? <span className="muted">and {more} more</span> : null
      ) : (
        <ScopedLink to={all} className="muted">
          {more > 0 ? `all ${ops.data!.length}` : "on the interventions page"}
        </ScopedLink>
      )}
    </span>
  );
}

/** Where each flag of a sample points: the error, the scores, the ops, the swarm ledger, the run's warnings. */
function FlagDetail({ name, sample }: { name: string; sample: SampleDetail }) {
  const interventions = (extra: string) =>
    sample.project && sample.run_slug
      ? projectPath(sample.project, `/interventions?${new URLSearchParams({ run: sample.run_slug, scenario: sample.scenario, condition: sample.condition }).toString()}&${extra}`)
      : "";
  switch (name) {
    case "error":
      return <OnPage id="sample-error">the error</OnPage>;
    case "limit":
      return <span>{sample.limit_hit ? limitLabel(sample.limit_hit) : "a sample limit"}</span>;
    case "incomplete_score":
      return Object.keys(sample.scores ?? {}).length ? <OnPage id="sample-scores">the scores</OnPage> : <span>no score recorded</span>;
    case "parse_warning":
      return sample.run_slug ? <ScopedLink to={`/runs/${sample.run_slug}#run-warnings`}>the run's warnings</ScopedLink> : null;
    case "results_missing":
      return <span>not in the run's results JSON</span>;
    case "rejected_ops":
      return <OpLinks sample={sample} pick={FLAG_OPS.rejected_ops!} all={interventions("outcome=rejected")} />;
    case "off_seat":
      return <OpLinks sample={sample} pick={FLAG_OPS.off_seat!} all={interventions("off_seat=true")} />;
    case "auditor_refused":
      return <span>shown as auditor turns in the transcript</span>;
    default:
      if (name.startsWith("adapter:inspect_swarm:") && sample.panels?.some((p) => p.key === "swarm.ledger")) return <OnPage id="panel-swarm.ledger">the swarm budget</OnPage>;
      return null;
  }
}

/** The top of the sample's side column: its health level and each flag, with a link to what raised it. */
export function HealthBlock({ sample }: { sample: SampleDetail }) {
  const health = sample.health;
  if (!health) return null;
  const flags = orderFlags(health.flags, health.severity);
  const ignored = Object.keys(health.ignored ?? {});
  return (
    <section id="sample-health" className={`side-block health-block health-block-${health.level}`} aria-labelledby="sample-health-heading">
      <div className="health-block-head">
        <h2 id="sample-health-heading" className="health-block-title">
          Health
        </h2>
        <HealthBadge level={health.level} />
        {!flags.length ? <span className="muted small">no flags</span> : null}
      </div>
      {flags.length ? (
        <ul className="flag-list flag-list-compact" aria-label="Health flags">
          {flags.map(([name, count]) => {
            const info = flagInfo(name);
            const level = severityLevel(health.severity[name]);
            return (
              <li key={name} className={`flag-row flag-${level}`}>
                <span className="flag-what" title={info.hint}>
                  <HealthIcon level={level} />
                  <span className="flag-label">{info.label}</span>
                  {count > 1 ? <span className="flag-times">×{count}</span> : null}
                </span>
                <span className="flag-detail small">
                  <FlagDetail name={name} sample={sample} />
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {ignored.length ? <p className="muted small health-ignored">Ignored by the project's rules: {ignored.map((name) => flagInfo(name).label).join(", ")}.</p> : null}
    </section>
  );
}
