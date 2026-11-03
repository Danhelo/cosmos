import { useMemo, useState } from "react";
import { ScopedLink } from "../../components/ScopedLink";
import type { BranchEvents, Reader, SampleDetail, Timeline, TimelineEventNode, TimelineNode, TimelineSpanNode } from "../../api";
import { AgentDot } from "../../components/AgentDot";
import { Counts } from "../../components/Badges";
import { AuditorTurnCard, InterventionCard } from "../../components/EventCards";
import { Async, Empty } from "../../components/States";
import { Badge, DisclosureIcon, Select } from "../../components/ui";
import { useAsync, useReader } from "../../hooks";
import { rosterMarks, type AgentMark } from "../../lib/authors";
import { revisionSpan } from "../../lib/events";
import { branchHref, momentHref } from "../../lib/links";
import { plural } from "../../lib/format";
import { barOf, BRANCH_RECORD, eventCounts, eventKind, eventLine, firstMoment, flatLane, foldQuietWakes, isAgentTimeline, laneTitle, offsetLabel, opCounts, RecordIndex, timeRange, wakeFacts, type LaneRow } from "../../lib/timeline";
import { AgentLanes } from "./AgentLanes";

interface Ctx {
  sample: SampleDetail;
  index: RecordIndex;
  range: [number, number] | null;
  branches: Set<string>;
  /** An agent's mark (hue and initial), where several agents talk. */
  markOf: (name: string | null | undefined) => AgentMark | null;
}

async function load(sample: SampleDetail, reader: Reader): Promise<{ timelines: Timeline[]; events: Record<string, BranchEvents> }> {
  const [timelines, ...events] = await Promise.all([
    reader.timelines(sample.id),
    ...sample.branches.map((b) => reader.events(sample.id, b.key)),
  ]);
  return {
    timelines: timelines.items,
    events: Object.fromEntries(sample.branches.map((b, i) => [b.key, events[i]!])),
  };
}

/**
 * Inspect timelines saved on the sample. ma-auto-evals registers `auditor`: one lane per branch and one
 * row per auditor wake, each holding the wake's model call, its turn record and the ops it queued.
 * inspect_swarm saves one timeline per member, shown as one run of its model calls, tool calls and records.
 * The parser builds `agents` from Orbit's schedule records (a lane per agent, a bar per activation; see
 * AgentLanes), and `info`: info events from sources no adapter reads, which no other timeline holds.
 */
export function TimelineTab({ sample }: { sample: SampleDetail }) {
  const reader = useReader();
  const state = useAsync(() => load(sample, reader), [sample.id, reader]);
  return (
    <Async state={state} rows={8}>
      {(data) =>
        data.timelines.length ? (
          <TimelineView sample={sample} timelines={data.timelines} events={data.events} />
        ) : (
          <Empty title="No timeline in this log">
            Orbit samples get an agents timeline from Orbit's schedule records (a run parsed before cosmos read them needs a reindex); audited samples logged by ma-auto-evals after #18 carry an auditor timeline; inspect_swarm samples carry one per member; info events from other sources make an info timeline.
          </Empty>
        )
      }
    </Async>
  );
}

function TimelineView({ sample, timelines, events }: { sample: SampleDetail; timelines: Timeline[]; events: Record<string, BranchEvents> }) {
  const [name, setName] = useState(timelines[0]!.name);
  const timeline = timelines.find((t) => t.name === name) ?? timelines[0]!;
  const ctx = useMemo<Ctx>(
    () => ({ sample, index: new RecordIndex(events), range: timeRange(timeline.root), branches: new Set(sample.branches.map((b) => b.key)), markOf: rosterMarks(sample.agents) }),
    [sample, events, timeline],
  );
  const lanes = timeline.root.items;
  const agents = isAgentTimeline(timeline.root);
  const flat = agents ? null : flatLane(timeline.root);
  const answer = new Set(sample.agents.filter((a) => a.is_answer).map((a) => a.name));
  const unit = timeline.name === "auditor" ? "wake" : "span";
  return (
    <div className="timeline">
      <div className="timeline-head">
        {timelines.length > 1 ? (
          <label className="timeline-pick">
            <span className="field-label">Timeline</span>
            <Select size="sm" value={timeline.name} onChange={(e) => setName(e.target.value)}>
              {timelines.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                  {answer.has(t.name) ? " ★ answer" : ""}
                </option>
              ))}
            </Select>
          </label>
        ) : (
          <strong className="mono">{timeline.name}</strong>
        )}
        <span className="muted small">{timeline.description}</span>
      </div>
      {agents ? (
        <AgentLanes key={timeline.name} sample={sample} timeline={timeline} markOf={ctx.markOf} />
      ) : flat ? (
        <FlatLane name={timeline.name} span={flat.span} events={flat.events} ctx={ctx} />
      ) : (
        lanes.map((node, i) => (node.type === "span" ? <Lane key={node.id} span={node} ctx={ctx} unit={unit} /> : <EventRow key={node.uuid ?? i} event={node} ctx={ctx} />))
      )}
    </div>
  );
}

/** An agent's own timeline: its model calls, tool calls and swarm records in order, with when each happened. */
function FlatLane({ name, span, events, ctx }: { name: string; span: TimelineSpanNode; events: TimelineEventNode[]; ctx: Ctx }) {
  const counts = eventCounts(span);
  const agent = ctx.sample.agents.find((a) => a.name === name);
  return (
    <section className="timeline-lane" aria-label={name}>
      <header className="timeline-lane-head">
        <span className="timeline-who">
          <AgentDot mark={ctx.markOf(name)} />
          <span className="mono">{name}</span>
          {agent?.status ? <span className="muted small"> · {agent.status}</span> : null}
        </span>
        <span className="muted small">
          {counts.model || counts.tool ? (
            <>
              {plural(counts.model, "model call")} · {plural(counts.tool, "tool call")}
              {counts.tokens ? ` · ${counts.tokens.toLocaleString()} tokens` : ""}
            </>
          ) : (
            plural(events.length, "event")
          )}
        </span>
      </header>
      <ol className="timeline-rows timeline-flat">
        {events.map((node, i) => (
          <li key={node.uuid ?? i} className={`timeline-flat-row timeline-kind-${eventKind(node)}`}>
            <span className="timeline-at mono small muted">{offsetLabel(node.at, ctx.range) ?? ""}</span>
            <EventRow event={node} ctx={ctx} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function Lane({ span, ctx, unit }: { span: TimelineSpanNode; ctx: Ctx; unit: string }) {
  const counts = opCounts(span);
  const wakes = span.items.filter((n) => n.type === "span").length;
  const audited = counts.applied + counts.rejected > 0 || unit === "wake";
  // only the branch id is the link; "forked from branch-0 @ r17" is its context, quiet and on a line of its own
  // when the head wraps
  const title = laneTitle(span);
  return (
    <section className="timeline-lane" aria-label={span.name}>
      <header className="timeline-lane-head">
        <span className="timeline-lane-title">
          {ctx.branches.has(span.id) ? (
            <ScopedLink to={branchHref(ctx.sample.id, span.id)} className="mono timeline-lane-id">
              {title.id}
            </ScopedLink>
          ) : (
            <span className="mono timeline-lane-id">{title.id}</span>
          )}
          {title.note ? <span className="timeline-lane-note">{title.note}</span> : null}
        </span>
        <span className="muted small">
          {plural(wakes, unit)}
          {audited ? (
            <>
              {" "}
              · ops <Counts {...counts} />
            </>
          ) : null}
        </span>
      </header>
      <ol className="timeline-rows">
        {foldQuietWakes(span.items, ctx.index).map((row, i) => (
          <li key={rowKey(row, i)}>{row.type === "quiet" ? <QuietWakes spans={row.spans} revisions={row.revisions} ctx={ctx} /> : <Node node={row.node} ctx={ctx} />}</li>
        ))}
        {span.branches?.map((b) => (
          <li key={b.id}>
            <SpanRow span={b} ctx={ctx} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function rowKey(row: LaneRow, i: number): string {
  if (row.type === "quiet") return `q-${row.spans[0]!.id}`;
  return row.node.type === "span" ? row.node.id : (row.node.uuid ?? `e${i}`);
}

/** Two or more wakes in a row that queued nothing and said nothing: one row, opened on demand. */
function QuietWakes({ spans, revisions, ctx }: { spans: TimelineSpanNode[]; revisions: number[]; ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="timeline-span timeline-quiet">
      <button type="button" className="timeline-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Wakes where the auditor queued no op and said nothing">
        <DisclosureIcon />
        <span className="timeline-label">
          {plural(spans.length, "quiet wake")} <span className="mono">{revisionSpan(revisions.map((revision) => ({ revision })))}</span>
        </span>
        <span className="timeline-track" aria-hidden="true" />
      </button>
      {open ? (
        <div className="timeline-body">
          {spans.map((s) => (
            <SpanRow key={s.id} span={s} ctx={ctx} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A wake's row: its revision, the agent (with its hue) and boundary it woke at, the ops recorded in it, and
 * the ops its turn queued that apply later ("queued rollback", quieter than an op recorded here); "no ops" only
 * when it did neither. A span that is not a wake keeps its own name. */
function SpanLabel({ span, ctx }: { span: TimelineSpanNode; ctx: Ctx }) {
  const facts = wakeFacts(span, ctx.index);
  if (!facts) return <span className="timeline-label">{span.name}</span>;
  const names = [...new Set(facts.ops.map((op) => op.op))];
  const queued = facts.queued.length ? (
    <span className="timeline-queued" title="The auditor queued this op here; it applies at a later boundary">
      queued <span className="mono">{facts.queued.join(", ")}</span>
    </span>
  ) : null;
  return (
    <span className="timeline-label" title={span.name}>
      {facts.revision !== null ? <span className="mono timeline-rev">r{facts.revision}</span> : null}
      {facts.agent ? (
        <span className="timeline-who">
          <AgentDot mark={ctx.markOf(facts.agent)} />
          <span className="mono">{facts.agent}</span>
        </span>
      ) : null}
      {facts.boundary ? <span className="timeline-boundary">{facts.boundary.replace(/_/g, " ")}</span> : null}
      {names.length ? <span className="mono timeline-ops">{names.join(", ")}</span> : null}
      {queued}
      {!names.length && !queued ? <span className="timeline-boundary">no ops</span> : null}
    </span>
  );
}

function Node({ node, ctx }: { node: TimelineNode; ctx: Ctx }) {
  return node.type === "span" ? <SpanRow span={node} ctx={ctx} /> : <EventRow event={node} ctx={ctx} />;
}

function SpanRow({ span, ctx }: { span: TimelineSpanNode; ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const counts = opCounts(span);
  const bar = barOf(span, ctx.range);
  const moment = firstMoment(span);
  const busy = counts.applied + counts.rejected > 0;
  // the marker in the outcome's colour: rejected (with ×) wins over applied; no op is the wake's own grey
  const outcome = counts.rejected ? "rejected" : counts.applied ? "applied" : "none";
  return (
    <div className={`timeline-span${busy ? " timeline-busy" : ""}`}>
      <button type="button" className="timeline-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <DisclosureIcon />
        <SpanLabel span={span} ctx={ctx} />
        {busy ? (
          <Badge size="sm" tone={counts.rejected ? "danger" : "ok"} className="timeline-count" title={`${counts.applied} applied, ${counts.rejected} rejected`}>
            {[counts.applied ? `${counts.applied} applied` : null, counts.rejected ? `${counts.rejected} rejected` : null].filter(Boolean).join(" · ")}
          </Badge>
        ) : (
          <span />
        )}
        <span className="timeline-track" aria-hidden="true">
          {bar ? <span className={`timeline-bar timeline-bar-${outcome}`} style={bar} /> : null}
        </span>
      </button>
      {open ? (
        <div className="timeline-body">
          {moment ? (
            <ScopedLink className="small" to={momentHref(ctx.sample.id, moment.branch, moment.revision)}>
              Open in transcript{moment.revision !== null ? ` at r${moment.revision}` : ""}
            </ScopedLink>
          ) : null}
          {span.items.map((node, i) => (
            <Node key={node.type === "span" ? node.id : (node.uuid ?? i)} node={node} ctx={ctx} />
          ))}
          {span.branches?.map((b) => <SpanRow key={b.id} span={b} ctx={ctx} />)}
        </div>
      ) : null}
    </div>
  );
}

function EventRow({ event, ctx }: { event: TimelineEventNode; ctx: Ctx }) {
  const iv = ctx.index.intervention(event);
  if (iv) return <InterventionCard intervention={iv} compact seat={ctx.sample.seat} />;
  const turn = ctx.index.turn(event);
  if (turn) return <AuditorTurnCard turn={turn} />;
  const branch = event.record === BRANCH_RECORD ? event.id : null;
  const line = eventLine(event);
  return (
    <div className={`timeline-event small timeline-kind-${eventKind(event)}`}>
      <span className="timeline-event-text">{line.text}</span>
      {line.code ? <span className="mono timeline-event-code">{line.code}</span> : null}
      {line.extra ? <span className="muted">· {line.extra}</span> : null}
      {branch && ctx.branches.has(branch) ? (
        <>
          {" "}
          <ScopedLink to={branchHref(ctx.sample.id, branch)}>open</ScopedLink>
        </>
      ) : null}
    </div>
  );
}
