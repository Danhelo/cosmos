// The sample page's outcome line (docs/specs/18 §2.2), under its title: labelled facts joined by " · ", never a
// sentence. Its health and each flag (linked to its moment, else to Details), each scorer, the answer (linked to
// its message), the ops (each count linked to its first op), the adopted branch, and the limit that stopped it.
// On phones it keeps the health first and two items, the rest behind `+<n> more`.
import { useState, type ReactNode } from "react";
import type { Intervention, SampleDetail } from "../../api";
import { HealthBadge, HealthIcon, revealOnPage } from "../../components/Health";
import { ScopedLink } from "../../components/ScopedLink";
import { Badge, Icon } from "../../components/ui";
import { useAsync, useReader } from "../../hooks";
import { isAudited, limitLabel } from "../../lib/adapters";
import { flagInfo, orderFlags, severityLevel } from "../../lib/health";
import { messageHref, momentHref } from "../../lib/links";
import { answerSource, firstLine, foldOutcome, lastAnswer, opTargets, outcomeItems, scoreEntries, type AnswerSource, type OutcomeItem } from "../../lib/outcome";
import { defaultBranch } from "../../lib/tree";
import { FLAG_OPS, useSampleOps } from "./HealthBlock";
import { useOpenSide } from "./side";

/** Scorers named in the line; the rest are counted, with a link to Details. */
const SCORES_SHOWN = 2;
/** How many of the last messages of the answer's view are read to find the answer. */
const TAIL = 50;

function Item({ label, className, folded, children }: { label?: string; className?: string; folded?: boolean; children: ReactNode }) {
  return (
    <div className={`outcome-item${className ? ` ${className}` : ""}${folded ? " outcome-folded" : ""}`}>
      {label ? <span className="outcome-label">{label}</span> : null}
      {children}
    </div>
  );
}

/** A flag of the sample's health: a link to the moment that raised it when there is one, else to its line in
 * Details. */
function Flag({ sample, ops, name, count, level }: { sample: SampleDetail; ops: Intervention[] | undefined; name: string; count: number; level: "clean" | "notice" | "dirty" }) {
  const openSide = useOpenSide();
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
  if (first) {
    return (
      <ScopedLink to={momentHref(sample.id, first.branch_key, first.revision)} className="outcome-flag" title={info.hint}>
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
    <button type="button" className="outcome-flag" title={info.hint} onClick={() => openSide("details", "sample-health")}>
      {body}
    </button>
  );
}

/** One of the Ops counts: its glyph and number, a link to its first op when there is one. */
function OpCount({ sample, op, count, kind }: { sample: SampleDetail; op: Intervention | null; count: number; kind: "applied" | "rejected" }) {
  const body = (
    <>
      <Icon name={kind === "applied" ? "check" : "x"} size={14} />
      <span className="sr-only">{kind}</span> {count}
    </>
  );
  const className = `outcome-count${count ? ` outcome-count-${kind}` : ""}`;
  if (count > 0 && op) {
    return (
      <ScopedLink to={momentHref(sample.id, op.branch_key, op.revision)} className={className}>
        {body}
      </ScopedLink>
    );
  }
  return <span className={className}>{body}</span>;
}

/** The answer: the answering agent's last post (or the answer a scorer read), found in the adopted branch. */
function useAnswer(sample: SampleDetail, source: AnswerSource | null) {
  const reader = useReader();
  const branch = defaultBranch(sample.branches) ?? "branch-0";
  const found = useAsync(async () => {
    if (!source || source.type !== "messages") return null;
    const query = { kind: source.kind, ...(source.agent ? { agent: source.agent } : {}) };
    const head = await reader.messages(sample.id, branch, { ...query, offset: 0, limit: 1 });
    if (!head.total) return null;
    const tail = head.total <= 1 ? head : await reader.messages(sample.id, branch, { ...query, offset: Math.max(0, head.total - TAIL), limit: TAIL });
    return lastAnswer(tail.items, source);
  }, [sample.id, branch, reader, source?.type, source && "kind" in source ? `${source.kind}|${source.agent}|${source.name}` : null]);
  return { branch, answer: found.data ?? null };
}

/** `provisional`: a live run's provisional sample (spec 21 §1), whose scores and answer are not the record yet:
 * neither is shown until the run's files are parsed. */
export function OutcomeStrip({ sample, provisional = false }: { sample: SampleDetail; provisional?: boolean }) {
  const openSide = useOpenSide();
  const [unfolded, setUnfolded] = useState(false);
  const health = sample.health;
  // the limit has its own item
  const flags = health ? orderFlags(health.flags, health.severity).filter(([name]) => !(name === "limit" && sample.limit_hit)) : [];
  const scores = scoreEntries(sample.scores);
  const audited = isAudited(sample);
  const adopted = sample.branches.length > 1 ? defaultBranch(sample.branches) : undefined;
  const source = provisional ? null : answerSource(sample);
  const { branch, answer } = useAnswer(sample, source);
  // read once for every flag that links to its first op, and for the Ops counts' links
  const ops = useSampleOps(sample);
  const targets = opTargets(ops.data ?? [], adopted);
  const items = outcomeItems(sample, { answer: source?.type === "score" || Boolean(answer), audited, provisional });
  const { shown, folded } = foldOutcome(items);
  const fold = (item: OutcomeItem) => !unfolded && !shown.includes(item);

  const render: Record<OutcomeItem, () => ReactNode> = {
    health: () =>
      health ? (
        <Item key="health" className="outcome-health" folded={fold("health")}>
          <HealthBadge level={health.level} />
          {flags.length ? (
            <span className="outcome-flags">
              {flags.map(([name, count]) => (
                <Flag key={name} sample={sample} ops={ops.data} name={name} count={count} level={severityLevel(health.severity[name])} />
              ))}
            </span>
          ) : null}
        </Item>
      ) : null,
    scores: () => (
      <Item key="scores" label={scores.length > 1 ? "Scores" : "Score"} className="outcome-scores" folded={fold("scores")}>
        {scores.slice(0, SCORES_SHOWN).map((s) => (
          <span key={s.name} className="outcome-score" title={s.explanation}>
            <span className="outcome-score-name">{s.name}</span> <span className="outcome-value mono">{s.value}</span>
          </span>
        ))}
        {scores.length > SCORES_SHOWN ? (
          <button type="button" className="outcome-more" onClick={() => openSide("details", "sample-scores")}>
            +{scores.length - SCORES_SHOWN} more
          </button>
        ) : null}
      </Item>
    ),
    answer: () => {
      if (source?.type === "score") {
        return (
          <Item key="answer" label="Answer" className="outcome-answer" folded={fold("answer")}>
            <span className="outcome-answer-text" title={`As the ${source.scorer} scorer read it`}>
              <span className="outcome-answer-quote">“{firstLine(source.text)}”</span>
            </span>
          </Item>
        );
      }
      if (!answer || !source) return null;
      const who = source.name;
      return (
        <Item key="answer" label="Answer" className="outcome-answer" folded={fold("answer")}>
          <ScopedLink to={messageHref(sample.id, branch, source.kind, answer.seq, source.agent)} className="outcome-answer-text" title={`#${answer.seq}${who ? ` by ${who}` : ""}: ${answer.content.slice(0, 400)}`}>
            {who ? (
              <span className="outcome-answer-who">
                <span aria-hidden="true">★</span> {who}
              </span>
            ) : null}
            <span className="outcome-answer-quote">“{firstLine(answer.content)}”</span>
          </ScopedLink>
        </Item>
      );
    },
    ops: () => (
      <Item key="ops" label="Ops" className="outcome-ops" folded={fold("ops")}>
        <span className="outcome-counts num">
          <OpCount sample={sample} op={targets.applied} count={sample.interventions.applied} kind="applied" />
          <OpCount sample={sample} op={targets.rejected} count={sample.interventions.rejected} kind="rejected" />
        </span>
        {sample.branches.length > 1 ? <span className="outcome-scope">across {sample.branches.length} branches</span> : null}
      </Item>
    ),
    adopted: () => (
      <Item key="adopted" label="Adopted" className="outcome-adopted" folded={fold("adopted")}>
        <span className="outcome-adopted-branch">
          <Icon name="git-branch" size={14} /> <span className="mono">{adopted}</span>
        </span>
      </Item>
    ),
    limit: () =>
      sample.limit_hit ? (
        <Item key="limit" className="outcome-limit" folded={fold("limit")}>
          <Badge tone="notice" glyph="clock" className="limit-badge" title={sample.limit_hit.reason ?? undefined}>
            stopped · {limitLabel(sample.limit_hit)}
          </Badge>
        </Item>
      ) : null,
    // before the run's health is computed, the error still shows
    error: () => (
      <Item key="error" className="outcome-error" folded={fold("error")}>
        <a href="#sample-error" className="outcome-flag" onClick={(e) => revealOnPage(e, "sample-error")}>
          <Icon name="octagon-x" size={14} /> error
        </a>
      </Item>
    ),
  };
  if (!items.length) return null;
  return (
    <div className="outcome-strip" role="group" aria-label="Outcome">
      {items.map((item) => render[item]())}
      {/* phones: the rest of the line behind one link-button, which unfolds it in place */}
      {folded && !unfolded ? (
        <button type="button" className="outcome-more outcome-unfold" aria-expanded={false} onClick={() => setUnfolded(true)}>
          +{folded} more
        </button>
      ) : null}
    </div>
  );
}
