// The sample page's outcome strip, under its title: what to trust about the sample at a glance. Its health
// and each flag (linked to its moment, else to the Details tab), each scorer, the answer (linked to its
// message), the ops and the adopted branch, and the limit that stopped it.
import type { ReactNode } from "react";
import type { Intervention, SampleDetail } from "../../api";
import { HealthBadge, HealthIcon, revealOnPage } from "../../components/Health";
import { ScopedLink } from "../../components/ScopedLink";
import { Badge, Icon } from "../../components/ui";
import { useAsync, useReader } from "../../hooks";
import { isAudited, limitLabel } from "../../lib/adapters";
import { flagInfo, orderFlags, severityLevel } from "../../lib/health";
import { messageHref, momentHref } from "../../lib/links";
import { answerSource, firstLine, lastAnswer, scoreEntries } from "../../lib/outcome";
import { defaultBranch } from "../../lib/tree";
import { FLAG_OPS, useSampleOps } from "./HealthBlock";
import { useRail } from "./rail";

/** Scorers named in the strip; the rest are counted, with a link to the Details tab. */
const SCORES_SHOWN = 2;
/** How many of the last messages of the answer's view are read to find the answer. */
const TAIL = 50;

function Item({ label, className, children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`outcome-item${className ? ` ${className}` : ""}`}>
      {label ? <span className="outcome-label">{label}</span> : null}
      {children}
    </div>
  );
}

/** A flag of the sample's health: a link to the moment that raised it when there is one, else to its line in
 * the Details tab. */
function Flag({ sample, ops, name, count, level }: { sample: SampleDetail; ops: Intervention[] | undefined; name: string; count: number; level: "clean" | "notice" | "dirty" }) {
  const rail = useRail();
  const info = flagInfo(name);
  const pick = FLAG_OPS[name];
  const first = pick ? ops?.find(pick) : undefined;
  const body = (
    <>
      <HealthIcon level={level} />
      <span>{info.label}</span>
      {count > 1 ? <span className="outcome-times num">×{count}</span> : null}
    </>
  );
  const title = `${info.hint}${first ? " Opens the first one." : ""}`;
  if (first) {
    return (
      <ScopedLink to={momentHref(sample.id, first.branch_key, first.revision)} className="outcome-flag" title={title}>
        {body}
      </ScopedLink>
    );
  }
  if (name === "error" && sample.error) {
    return (
      <a href="#sample-error" className="outcome-flag" title={info.hint} onClick={(e) => revealOnPage(e, "sample-error")}>
        {body}
      </a>
    );
  }
  return (
    <button type="button" className="outcome-flag" title={`${info.hint} Shows it in Details.`} onClick={() => rail.show("details", "sample-health")}>
      {body}
    </button>
  );
}

/** The sample's ops: ✓ applied and ✗ rejected, told apart by the glyph as well as the colour. */
function OpCounts({ applied, rejected }: { applied: number; rejected: number }) {
  return (
    <span className="outcome-counts num" title={`${applied} applied, ${rejected} rejected`}>
      <span className={`outcome-count${applied ? " outcome-count-applied" : ""}`}>
        <Icon name="check" size={14} />
        <span className="sr-only">applied</span> {applied}
      </span>
      <span className={`outcome-count${rejected ? " outcome-count-rejected" : ""}`}>
        <Icon name="x" size={14} />
        <span className="sr-only">rejected</span> {rejected}
      </span>
    </span>
  );
}

/** The answer: the answering agent's last post (or the answer a scorer read), on one line. */
function Answer({ sample }: { sample: SampleDetail }) {
  const reader = useReader();
  const source = answerSource(sample);
  const branch = defaultBranch(sample.branches) ?? "branch-0";
  const found = useAsync(async () => {
    if (!source || source.type !== "messages") return null;
    const query = { kind: source.kind, ...(source.agent ? { agent: source.agent } : {}) };
    const head = await reader.messages(sample.id, branch, { ...query, offset: 0, limit: 1 });
    if (!head.total) return null;
    const tail = head.total <= 1 ? head : await reader.messages(sample.id, branch, { ...query, offset: Math.max(0, head.total - TAIL), limit: TAIL });
    return lastAnswer(tail.items, source);
  }, [sample.id, branch, reader, source?.type, source && "kind" in source ? `${source.kind}|${source.agent}|${source.name}` : null]);
  if (!source) return null;
  if (source.type === "score") {
    return (
      <Item label="Answer" className="outcome-answer">
        <span className="outcome-answer-text" title={`As the ${source.scorer} scorer read it`}>
          {firstLine(source.text)}
        </span>
      </Item>
    );
  }
  const answer = found.data;
  if (!answer) return null;
  const who = source.name;
  return (
    <Item label="Answer" className="outcome-answer">
      <ScopedLink to={messageHref(sample.id, branch, source.kind, answer.seq, source.agent)} className="outcome-answer-text" title={`#${answer.seq}${who ? ` by ${who}` : ""}: ${answer.content.slice(0, 400)}`}>
        {who ? (
          <span className="outcome-answer-who">
            <span aria-hidden="true">★</span> {who}
          </span>
        ) : null}
        <span className="outcome-answer-quote">{firstLine(answer.content)}</span>
      </ScopedLink>
    </Item>
  );
}

export function OutcomeStrip({ sample }: { sample: SampleDetail }) {
  const rail = useRail();
  const health = sample.health;
  // the limit has its own chip
  const flags = health ? orderFlags(health.flags, health.severity).filter(([name]) => !(name === "limit" && sample.limit_hit)) : [];
  const scores = scoreEntries(sample.scores);
  const audited = isAudited(sample);
  const adopted = sample.branches.length > 1 ? defaultBranch(sample.branches) : undefined;
  // read once for every flag that links to its first op
  const ops = useSampleOps(sample);
  return (
    <div className="outcome-strip" role="group" aria-label="Outcome">
      {health ? (
        <Item className="outcome-health">
          <HealthBadge level={health.level} />
          {flags.length ? (
            <span className="outcome-flags">
              {flags.map(([name, count]) => (
                <Flag key={name} sample={sample} ops={ops.data} name={name} count={count} level={severityLevel(health.severity[name])} />
              ))}
            </span>
          ) : null}
        </Item>
      ) : null}
      {scores.length ? (
        <Item label={scores.length > 1 ? "Scores" : "Score"} className="outcome-scores">
          {scores.slice(0, SCORES_SHOWN).map((s) => (
            <span key={s.name} className="outcome-score" title={s.explanation}>
              <span className="outcome-score-name">{s.name}</span> <strong className="mono">{s.value}</strong>
            </span>
          ))}
          {scores.length > SCORES_SHOWN ? (
            <button type="button" className="outcome-more" onClick={() => rail.show("details", "sample-scores")}>
              +{scores.length - SCORES_SHOWN} more
            </button>
          ) : null}
        </Item>
      ) : null}
      <Answer sample={sample} />
      {audited ? (
        <Item label="Ops" className="outcome-ops">
          <OpCounts {...sample.interventions} />
          {sample.branches.length > 1 ? <span className="outcome-scope">across {sample.branches.length} branches</span> : null}
        </Item>
      ) : null}
      {adopted ? (
        <Item label="Adopted" className="outcome-adopted">
          <span className="outcome-adopted-branch" title="The branch the run kept: the sample's chat and answer are this branch's">
            <Icon name="git-branch" size={14} /> <span className="mono">{adopted}</span>
          </span>
        </Item>
      ) : null}
      {sample.limit_hit ? (
        <Item className="outcome-limit">
          <Badge tone="notice" glyph="clock" className="limit-badge" title={sample.limit_hit.reason ?? undefined}>
            stopped · {limitLabel(sample.limit_hit)}
          </Badge>
        </Item>
      ) : null}
      {/* before the run's health is computed, the error still shows */}
      {sample.error && !health ? (
        <Item className="outcome-error">
          <a href="#sample-error" className="outcome-flag" onClick={(e) => revealOnPage(e, "sample-error")}>
            <Icon name="octagon-x" size={14} /> error
          </a>
        </Item>
      ) : null}
    </div>
  );
}
