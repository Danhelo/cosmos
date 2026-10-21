import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type BranchEvents, type SampleDetail, type Timeline, type TimelineEventNode, type TimelineNode, type TimelineSpanNode } from "../../api";
import { Counts } from "../../components/Badges";
import { AuditorTurnCard, InterventionCard } from "../../components/EventCards";
import { Async, Empty } from "../../components/States";
import { useAsync } from "../../hooks";
import { branchHref, momentHref } from "../../lib/links";
import { barOf, BRANCH_RECORD, eventLabel, firstMoment, opCounts, RecordIndex, timeRange } from "../../lib/timeline";

interface Ctx {
  sample: SampleDetail;
  index: RecordIndex;
  range: [number, number] | null;
  branches: Set<string>;
}

async function load(sample: SampleDetail): Promise<{ timelines: Timeline[]; events: Record<string, BranchEvents> }> {
  const [timelines, ...events] = await Promise.all([
    api.timelines(sample.id),
    ...sample.branches.map((b) => api.events(sample.id, b.key)),
  ]);
  return {
    timelines: timelines.items,
    events: Object.fromEntries(sample.branches.map((b, i) => [b.key, events[i]!])),
  };
}

/**
 * Inspect timelines saved on the sample. ma-auto-evals registers `auditor`: one lane per branch and one
 * row per auditor wake, each holding the wake's model call, its turn record and the ops it queued.
 */
export function TimelineTab({ sample }: { sample: SampleDetail }) {
  const state = useAsync(() => load(sample), [sample.id]);
  return (
    <Async state={state} rows={8}>
      {(data) =>
        data.timelines.length ? (
          <TimelineView sample={sample} timelines={data.timelines} events={data.events} />
        ) : (
          <Empty title="No timeline in this log">Audited samples logged by ma-auto-evals after #18 carry an auditor timeline.</Empty>
        )
      }
    </Async>
  );
}

function TimelineView({ sample, timelines, events }: { sample: SampleDetail; timelines: Timeline[]; events: Record<string, BranchEvents> }) {
  const [name, setName] = useState(timelines[0]!.name);
  const timeline = timelines.find((t) => t.name === name) ?? timelines[0]!;
  const ctx = useMemo<Ctx>(
    () => ({ sample, index: new RecordIndex(events), range: timeRange(timeline.root), branches: new Set(sample.branches.map((b) => b.key)) }),
    [sample, events, timeline],
  );
  const lanes = timeline.root.items;
  return (
    <div className="timeline">
      <div className="timeline-head">
        {timelines.length > 1 ? (
          <label className="small">
            Timeline{" "}
            <select value={timeline.name} onChange={(e) => setName(e.target.value)}>
              {timelines.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <strong className="mono">{timeline.name}</strong>
        )}
        <span className="muted small">{timeline.description}</span>
      </div>
      {lanes.map((node, i) => (node.type === "span" ? <Lane key={node.id} span={node} ctx={ctx} /> : <EventRow key={node.uuid ?? i} event={node} ctx={ctx} />))}
    </div>
  );
}

function Lane({ span, ctx }: { span: TimelineSpanNode; ctx: Ctx }) {
  const counts = opCounts(span);
  const wakes = span.items.filter((n) => n.type === "span").length;
  return (
    <section className="timeline-lane" aria-label={span.name}>
      <header className="timeline-lane-head">
        {ctx.branches.has(span.id) ? (
          <Link to={branchHref(ctx.sample.id, span.id)} className="mono">
            {span.name}
          </Link>
        ) : (
          <span className="mono">{span.name}</span>
        )}
        <span className="muted small">
          {wakes} wake{wakes === 1 ? "" : "s"} · ops <Counts {...counts} />
        </span>
      </header>
      <ol className="timeline-rows">
        {span.items.map((node, i) => (
          <li key={node.type === "span" ? node.id : (node.uuid ?? i)}>
            <Node node={node} ctx={ctx} />
          </li>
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

function Node({ node, ctx }: { node: TimelineNode; ctx: Ctx }) {
  return node.type === "span" ? <SpanRow span={node} ctx={ctx} /> : <EventRow event={node} ctx={ctx} />;
}

function SpanRow({ span, ctx }: { span: TimelineSpanNode; ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const counts = opCounts(span);
  const bar = barOf(span, ctx.range);
  const moment = firstMoment(span);
  const busy = counts.applied + counts.rejected > 0;
  return (
    <div className={`timeline-span${busy ? " timeline-busy" : ""}`}>
      <button type="button" className="timeline-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span className="timeline-name">{span.name}</span>
        <span className="timeline-track" aria-hidden="true">
          {bar ? <span className="timeline-bar" style={bar} /> : null}
        </span>
      </button>
      {open ? (
        <div className="timeline-body">
          {moment ? (
            <Link className="small" to={momentHref(ctx.sample.id, moment.branch, moment.revision)}>
              Open in transcript{moment.revision !== null ? ` at r${moment.revision}` : ""}
            </Link>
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
  return (
    <div className="timeline-event small muted">
      <span className="mono">{eventLabel(event)}</span>
      {branch && ctx.branches.has(branch) ? (
        <>
          {" "}
          <Link to={branchHref(ctx.sample.id, branch)}>open</Link>
        </>
      ) : null}
    </div>
  );
}
