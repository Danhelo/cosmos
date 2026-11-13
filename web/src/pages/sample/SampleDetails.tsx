// The sample's Details (docs/specs/18 §2.2 "Side panel on the sample page"): `sampleDetails` gives its sections
// for spec 14's side panel (health, scores, the sample's facts, the branch being read, authors, agents,
// metrics, the framework panels, the store), and the share rail draws the same sections with `SampleDetails`.
// `HighlightsHere` is the branch's highlights under the Threads tab's list (`threadsAfter`), not a section.
import type { ReactNode } from "react";
import type { Message, SampleDetail } from "../../api";
import { AgentDot } from "../../components/AgentDot";
import { AuthorLegend } from "../../components/AuthorLegend";
import { CountBadge, Counts, StatusDot } from "../../components/Badges";
import { Details, Facts } from "../../components/panel/Details";
import { Badge, DisclosureIcon } from "../../components/ui";
import { adapterBadges, adapterLabel, metricGroups } from "../../lib/adapters";
import { rosterMarks } from "../../lib/authors";
import { pretty } from "../../lib/format";
import { inView } from "../../lib/highlights";
import { scoreEntries } from "../../lib/outcome";
import type { DetailsSection } from "../../lib/sidePanel";
import { HealthBody } from "./HealthBlock";
import { HighlightsBlock, type HighlightsBlockProps } from "./Highlights";
import { MetricsBody, PanelBody, StoreBody } from "./SideBlocks";

/** The branch being read: what the branch path over the transcript says of it (phones leave that out). */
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

export interface SampleDetailsInput {
  sample: SampleDetail;
  /** The agent whose seat the auditor holds (`seatOf`). */
  seat: string | null;
  /** The loaded messages, for the Authors legend (Transcript tab). */
  legendSource: Message[];
  branchFacts?: BranchFacts | null;
  /** Opens an agent's own conversation (Transcript tab). */
  onAgent?: (name: string) => void;
  /** Closes the panel's sheet (phones) before a link shows something on the page. */
  onLeave?: () => void;
  /** The sample page's tab: the branch, the authors and the agents' links are the Transcript tab's. */
  tab: string;
}

/** The seat agent: the sample's own field, else the results row's. */
export function seatOf(sample: SampleDetail): string | null {
  if (sample.seat) return sample.seat;
  const fromRow = sample.results?.["seat"];
  return typeof fromRow === "string" && fromRow ? fromRow : null;
}

function MetaBody({ sample }: { sample: SampleDetail }) {
  const frameworks = adapterBadges(sample.adapters).map((b) => b.label);
  const rows: [string, ReactNode][] = [
    ["task", sample.task],
    ["sample id", <span className="mono">{sample.sample_id}</span>],
    ["epoch", sample.epoch],
    ...(sample.facets?.model ? ([["model", <span className="mono">{sample.facets.model}</span>]] as [string, ReactNode][]) : []),
    ...(frameworks.length ? ([["recorded by", frameworks.join(", ")]] as [string, ReactNode][]) : []),
  ];
  return <Facts rows={rows} />;
}

function ScoresBody({ sample }: { sample: SampleDetail }) {
  const scores = scoreEntries(sample.scores);
  return (
    <>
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
    </>
  );
}

function BranchBody({ facts }: { facts: BranchFacts }) {
  const rows: [string, ReactNode][] = [
    ...(facts.status ? ([["status", facts.status]] as [string, ReactNode][]) : []),
    ...(facts.messages !== null ? ([[facts.agent ? `${facts.agent}'s messages` : "messages", facts.messages.toLocaleString()]] as [string, ReactNode][]) : []),
    ...(facts.ops ? ([["ops", <Counts applied={facts.ops.applied} rejected={facts.ops.rejected} />]] as [string, ReactNode][]) : []),
    ...(facts.auditorTurns !== null ? ([["auditor turns", facts.auditorTurns]] as [string, ReactNode][]) : []),
    ...(facts.ended ? ([["ended", facts.ended]] as [string, ReactNode][]) : []),
  ];
  return <Facts rows={rows} />;
}

function AgentsBody({ sample, seat, onAgent }: { sample: SampleDetail; seat: string | null; onAgent?: (name: string) => void }) {
  const markOf = rosterMarks(sample.agents);
  const output = sample.agents.find((a) => a.is_answer);
  return (
    <>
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
                <span className="agent-name">{a.name}</span>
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
    </>
  );
}

/**
 * The sample's Details sections, in order, each with its id (`openSide("details", id)` opens it): `sample-health`
 * Health, `sample-scores` Scores, `sample-meta` Sample, `sample-branch` Branch <key> (Transcript tab),
 * `sample-authors` Authors (Transcript tab), `sample-agents` Agents (its names open their conversations on the
 * Transcript tab only), `sample-metrics` Metrics, `sample-panel-<name>` per framework panel, `sample-store` Store.
 * A section the sample has nothing for is left out.
 */
export function sampleDetails({ sample, seat, legendSource, branchFacts, onAgent, onLeave, tab }: SampleDetailsInput): DetailsSection[] {
  const transcript = tab === "transcript";
  const sections: DetailsSection[] = [];
  if (sample.health) sections.push({ id: "sample-health", title: "Health", body: <HealthBody sample={sample} onLeave={onLeave} /> });
  if (scoreEntries(sample.scores).length || sample.results) sections.push({ id: "sample-scores", title: "Scores", body: <ScoresBody sample={sample} /> });
  sections.push({ id: "sample-meta", title: "Sample", body: <MetaBody sample={sample} /> });
  if (transcript && branchFacts) sections.push({ id: "sample-branch", title: `Branch ${branchFacts.key}`, body: <BranchBody facts={branchFacts} /> });
  if (transcript) sections.push({ id: "sample-authors", title: "Authors", body: <AuthorLegend messages={legendSource} /> });
  // a plain Inspect sample has no roster: no section rather than an empty one
  if (sample.agents.length || seat) sections.push({ id: "sample-agents", title: "Agents", body: <AgentsBody sample={sample} seat={seat} onAgent={transcript ? onAgent : undefined} /> });
  if (metricGroups(sample.metrics).length) sections.push({ id: "sample-metrics", title: "Metrics", body: <MetricsBody metrics={sample.metrics} /> });
  for (const panel of sample.panels ?? []) {
    sections.push({ id: `sample-panel-${panel.key}`, title: `${panel.title || panel.key} · ${adapterLabel(panel.adapter)}`, body: <PanelBody panel={panel} /> });
  }
  if (sample.store_keys?.length) sections.push({ id: "sample-store", title: "Store", body: <StoreBody sample={sample} /> });
  return sections;
}

/** The same sections where there is no side panel (the share rail and its sheet). */
export function SampleDetails(props: SampleDetailsInput) {
  return (
    <div className="details-sample">
      <Details sections={sampleDetails(props)} />
    </div>
  );
}

/** Highlights here: the branch's highlights under the Threads tab's list (spec 14's `threadsAfter`), members and
 * the Transcript tab only. */
export function HighlightsHere(props: HighlightsBlockProps) {
  // the count of highlights on this view sits beside the heading, so the heading's text stays "Highlights here"
  const count = props.items?.filter((h) => inView(h, props.branchKey, props.kind, props.agent)).length;
  return (
    <section id="sample-highlights" className="sample-highlights" aria-labelledby="sample-highlights-heading">
      <div className="sample-highlights-head">
        <h3 id="sample-highlights-heading">Highlights here</h3>
        {count !== undefined ? <CountBadge count={count} /> : null}
      </div>
      <HighlightsBlock {...props} />
    </section>
  );
}
