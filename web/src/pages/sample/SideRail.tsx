// The sample page's side rail: Notes (comments and highlights on the branch being read) and Details (health,
// scores, the sample's facts, authors, agents, metrics, framework panels, store). On wide screens it sits beside
// the transcript; below 1100px the same two tabs open in one sheet.
import type { ReactNode } from "react";
import type { Message, SampleDetail } from "../../api";
import { AgentDot } from "../../components/AgentDot";
import { AuthorLegend } from "../../components/AuthorLegend";
import { Counts } from "../../components/Badges";
import { Badge, DisclosureIcon, Tabs, tabId } from "../../components/ui";
import { adapterBadges, statusTone } from "../../lib/adapters";
import { rosterMarks } from "../../lib/authors";
import { pretty } from "../../lib/format";
import { scoreEntries } from "../../lib/outcome";
import { HealthBlock } from "./HealthBlock";
import type { RailTab } from "./rail";
import { MetricsBlock, PanelBlocks, StoreBlock } from "./SideBlocks";

export function StatusDot({ status }: { status: string | null }) {
  if (!status) return null;
  return <span className={`status-dot status-${statusTone(status)}`} role="img" title={status} aria-label={status} />;
}

/** The sample's own facts: what the page header's meta line says, for phones (which leave that line out). */
function FactsBlock({ sample }: { sample: SampleDetail }) {
  const frameworks = adapterBadges(sample.adapters).map((b) => b.label);
  const rows: [string, ReactNode][] = [
    ["task", sample.task],
    ["sample id", <span className="mono">{sample.sample_id}</span>],
    ["epoch", sample.epoch],
    ...(sample.facets?.model ? ([["model", <span className="mono">{sample.facets.model}</span>]] as [string, ReactNode][]) : []),
    ...(frameworks.length ? ([["recorded by", frameworks.join(", ")]] as [string, ReactNode][]) : []),
  ];
  return (
    <details open className="side-block facts-block">
      <summary>
        <DisclosureIcon />
        Sample
      </summary>
      <dl className="facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function ScoresBlock({ sample }: { sample: SampleDetail }) {
  const scores = scoreEntries(sample.scores);
  if (!scores.length && !sample.results) return null;
  return (
    <details open id="sample-scores" className="side-block">
      <summary>
        <DisclosureIcon />
        Scores
      </summary>
      {scores.length ? (
        <ul className="kv-list">
          {scores.map((s) => (
            <li key={s.name} title={s.explanation}>
              <span>{s.name}</span>
              <span className="mono small">{s.value}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {sample.results ? (
        <details className="results-row">
          <summary>
            <DisclosureIcon />
            Results row
          </summary>
          <pre className="code small">{pretty(sample.results)}</pre>
        </details>
      ) : null}
    </details>
  );
}

function AgentsBlock({ sample, seat, onAgent }: { sample: SampleDetail; seat: string | null; onAgent?: (name: string) => void }) {
  // a plain Inspect sample has no roster: no block rather than an empty one
  if (!sample.agents.length && !seat) return null;
  const markOf = rosterMarks(sample.agents);
  const output = sample.agents.find((a) => a.is_answer);
  return (
    <details open className="side-block">
      <summary>
        <DisclosureIcon />
        Agents ({sample.agents.length})
      </summary>
      <ul className="kv-list agents-list">
        {sample.agents.map((a) => (
          <li key={a.name}>
            <span className="agent-line">
              <AgentDot mark={markOf(a.name)} />
              <StatusDot status={a.status ?? null} />
              {onAgent ? (
                <button type="button" className="link-button" onClick={() => onAgent(a.name)} title={`Open ${a.name}'s own conversation`}>
                  {a.name}
                </button>
              ) : (
                a.name
              )}
              {a.is_answer ? (
                <span className="answer-note" title={a.source === "orbit" ? "Orbit's output agent: the sample's chat is its conversation" : "this member's output is the answer"}>
                  <span aria-hidden="true">★</span> {a.source === "orbit" ? "output agent" : "answer"}
                </span>
              ) : null}
              {a.name === seat ? (
                <Badge variant="outline" size="sm" className="seat-note" title="the auditor holds this agent's seat; ops on other agents are off-seat">
                  seat
                </Badge>
              ) : null}
              {a.role && a.role !== "seat" && a.role !== "member" ? <span className="muted small"> · {a.role}</span> : null}
            </span>
            {a.model ? (
              <span className="muted small clip mono" title={a.model}>
                {a.model.split("/").slice(-1)[0]}
              </span>
            ) : null}
          </li>
        ))}
        {!sample.agents.length ? <li className="muted small">No roster recorded.</li> : null}
      </ul>
      {output ? (
        <p className="muted small agents-foot">
          <span aria-hidden="true">★</span> {output.source === "orbit" ? "output agent (its answer is scored)" : "answer (its output is what the scorers read)"}
        </p>
      ) : null}
      {seat && !sample.agents.some((a) => a.name === seat) ? <p className="muted small">Seat: {seat}</p> : null}
    </details>
  );
}

/** The branch being read: what the strip over the transcript says of it (phones leave that out). */
export interface BranchFacts {
  key: string;
  /** Its status, with more than one branch. */
  status: string | null;
  /** Messages in the view being read; null while they load. */
  messages: number | null;
  /** The agent whose own conversation is read, if any. */
  agent: string | null;
  /** Its own ops (not replays) and the auditor's turns, on an audited branch. */
  ops: { applied: number; rejected: number } | null;
  auditorTurns: number | null;
  ended: string | null;
}

function BranchBlock({ facts }: { facts: BranchFacts }) {
  const rows: [string, ReactNode][] = [
    ...(facts.status ? ([["status", facts.status]] as [string, ReactNode][]) : []),
    ...(facts.messages !== null ? ([[facts.agent ? `${facts.agent}'s messages` : "messages", facts.messages.toLocaleString()]] as [string, ReactNode][]) : []),
    ...(facts.ops ? ([["ops", <Counts applied={facts.ops.applied} rejected={facts.ops.rejected} />]] as [string, ReactNode][]) : []),
    ...(facts.auditorTurns !== null ? ([["auditor turns", facts.auditorTurns]] as [string, ReactNode][]) : []),
    ...(facts.ended ? ([["ended", facts.ended]] as [string, ReactNode][]) : []),
  ];
  return (
    <details open className="side-block facts-block branch-block">
      <summary>
        <DisclosureIcon />
        Branch <span className="mono">{facts.key}</span>
      </summary>
      <dl className="facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** Details: everything known about the sample besides its transcript. `onLeave` closes the sheet it is in
 * before one of its links shows something on the page. */
export function DetailsPanel({ sample, seat, legendSource, wide, branchFacts, onAgent, onLeave }: { sample: SampleDetail; seat: string | null; legendSource: Message[]; wide: boolean; branchFacts?: BranchFacts | null; onAgent?: (name: string) => void; onLeave?: () => void }) {
  return (
    <div className="rail-details">
      <HealthBlock sample={sample} onLeave={onLeave} />
      <ScoresBlock sample={sample} />
      <FactsBlock sample={sample} />
      {branchFacts ? <BranchBlock facts={branchFacts} /> : null}
      <details open className="side-block">
        <summary>
          <DisclosureIcon />
          Authors
        </summary>
        <AuthorLegend messages={legendSource} />
      </details>
      <AgentsBlock sample={sample} seat={seat} onAgent={onAgent} />
      <MetricsBlock metrics={sample.metrics} wide />
      <PanelBlocks panels={sample.panels ?? []} wide={wide} />
      <StoreBlock sample={sample} />
    </div>
  );
}

/** The rail's two tabs and the one shown. `notes` is null where there are none to show (a shared page whose
 * link leaves comments out). */
export function SideRail({ id, tab, onTab, notes, notesCount, details }: { id: string; tab: RailTab; onTab: (tab: RailTab) => void; notes: ReactNode | null; notesCount?: number; details: ReactNode }) {
  const shown: RailTab = notes === null ? "details" : tab;
  const items = [
    ...(notes !== null ? [{ id: "notes" as const, label: "Notes", count: notesCount || undefined }] : []),
    { id: "details" as const, label: "Details" },
  ];
  return (
    <div className="side-rail">
      <Tabs items={items} value={shown} onChange={onTab} label="Sample notes and details" panelId={id} className="rail-tabs" />
      <div role="tabpanel" id={`${id}-${shown}`} aria-labelledby={tabId(id, shown)} className="rail-panel">
        {shown === "notes" ? notes : details}
      </div>
    </div>
  );
}
