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

/** A link to something else on the page. `onLeave` (the rail in a sheet) closes the sheet first, so what it
 * shows is not left behind it. */
function OnPage({ id, children, onLeave }: { id: string; children: ReactNode; onLeave?: () => void }) {
  return (
    <a
      href={`#${id}`}
      onClick={(e) => {
        if (!onLeave || !document.getElementById(id)) return revealOnPage(e, id);
        e.preventDefault();
        onLeave();
        // once the sheet has closed and given focus back
        window.setTimeout(() => revealOnPage(e, id), 60);
      }}
    >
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
function OpLinks({ sample, pick, all, onLeave }: { sample: SampleDetail; pick: (op: Intervention) => boolean; all: string; onLeave?: () => void }) {
  const shared = useShare() !== null;
  const loaded = useSampleOps(sample);
  const ops = { data: loaded.data?.filter(pick) };
  const shown = (ops.data ?? []).slice(0, OPS_SHOWN);
  const more = (ops.data?.length ?? 0) - shown.length;
  return (
    <span className="flag-links">
      {shown.map((op) => (
        <ScopedLink key={op.id} to={momentHref(sample.id, op.branch_key, op.revision)} title={op.reason || op.op} onClick={onLeave}>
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
function FlagDetail({ name, sample, onLeave, panels }: { name: string; sample: SampleDetail; onLeave?: () => void; panels: string }) {
  const interventions = (extra: string) =>
    sample.project && sample.run_slug
      ? projectPath(sample.project, `/interventions?${new URLSearchParams({ run: sample.run_slug, scenario: sample.scenario, condition: sample.condition }).toString()}&${extra}`)
      : "";
  switch (name) {
    case "error":
      return (
        <OnPage id="sample-error" onLeave={onLeave}>
          the error
        </OnPage>
      );
    case "limit":
      return <span>{sample.limit_hit ? limitLabel(sample.limit_hit) : "a sample limit"}</span>;
    case "incomplete_score":
      return Object.keys(sample.scores ?? {}).length ? <OnPage id="sample-scores">the scores</OnPage> : <span>no score recorded</span>;
    case "parse_warning":
      return sample.run_slug ? <ScopedLink to={`/runs/${sample.run_slug}#run-warnings`}>the run's warnings</ScopedLink> : null;
    case "results_missing":
      return <span>not in the run's results JSON</span>;
    case "rejected_ops":
      return <OpLinks sample={sample} pick={FLAG_OPS.rejected_ops!} all={interventions("outcome=rejected")} onLeave={onLeave} />;
    case "off_seat":
      return <OpLinks sample={sample} pick={FLAG_OPS.off_seat!} all={interventions("off_seat=true")} onLeave={onLeave} />;
    case "auditor_refused":
      return <span>shown as auditor turns in the transcript</span>;
    default:
      if (name.startsWith("adapter:inspect_swarm:") && sample.panels?.some((p) => p.key === "swarm.ledger")) return <OnPage id={`${panels}swarm.ledger`}>the swarm budget</OnPage>;
      return null;
  }
}

/** The sample's health in its Details section (`sample-health`): its level and each flag, with a link to what
 * raised it. `onLeave` closes the panel's sheet (or the rail's) before a link shows something outside it. */
export function HealthBody({ sample, onLeave }: { sample: SampleDetail; onLeave?: () => void }) {
  const health = sample.health;
  if (!health) return null;
  const flags = orderFlags(health.flags, health.severity);
  const ignored = Object.keys(health.ignored ?? {});
  return (
    <div className="health-body">
      <div className="health-block-head">
        <HealthBadge level={health.level} />
        {!flags.length ? <span className="muted small">no flags</span> : null}
      </div>
      {flags.length ? <FlagList sample={sample} onLeave={onLeave} panels="sample-panel-" /> : null}
      {ignored.length ? <p className="muted small health-ignored">Ignored by the project's rules: {ignored.map((name) => flagInfo(name).label).join(", ")}.</p> : null}
    </div>
  );
}

/** `panels`: the id prefix of the framework panels' blocks beside it (`sample-panel-` in the side panel's
 * Details, `panel-` in the share rail's). */
function FlagList({ sample, onLeave, panels }: { sample: SampleDetail; onLeave?: () => void; panels: string }) {
  const health = sample.health!;
  return (
    <ul className="flag-list flag-list-compact" aria-label="Health flags">
      {orderFlags(health.flags, health.severity).map(([name, count]) => {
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
              <FlagDetail name={name} sample={sample} onLeave={onLeave} panels={panels} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The top of the share rail's Details: its health level and each flag, with a link to what raised it.
 * `onLeave` closes the sheet it is in before a link shows something outside it. */
export function HealthBlock({ sample, onLeave }: { sample: SampleDetail; onLeave?: () => void }) {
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
      {flags.length ? <FlagList sample={sample} onLeave={onLeave} panels="panel-" /> : null}
      {ignored.length ? <p className="muted small health-ignored">Ignored by the project's rules: {ignored.map((name) => flagInfo(name).label).join(", ")}.</p> : null}
    </section>
  );
}
