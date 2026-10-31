import { memo, useState } from "react";
import { ScopedLink } from "./ScopedLink";
import type { AuditorTurn, Intervention } from "../api";
import { offSeatTitle, revisionSpan, wokeAt } from "../lib/events";
import { pretty } from "../lib/format";
import { queuedOps, type Provenance } from "../lib/revisions";
import { AuthorChip, OutcomeBadge } from "./Badges";
import { Button, DisclosureIcon, IdentityChip } from "./ui";

function hasValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** The message an op targets, resolved from its `message_id` to a transcript position. */
export interface OpTarget {
  seq: number;
  author: string;
  href: string;
  onOpen?: () => void;
}

/** A branch that continues from this op (a rollback's fork). */
export interface OpFork {
  key: string;
  href: string;
  forkRevision: number | null;
}

export interface InterventionCardProps {
  intervention: Intervention;
  compact?: boolean;
  seat?: string | null;
  target?: OpTarget | null;
  forks?: OpFork[];
}

export const InterventionCard = memo(function InterventionCard({ intervention: iv, compact, seat, target, forks }: InterventionCardProps) {
  const [open, setOpen] = useState(false);
  const details: [string, unknown][] = (
    [
      ["original", iv.original],
      ["replacement", iv.replacement],
      ["payload", iv.payload],
      ["details", iv.details],
    ] as [string, unknown][]
  ).filter(([, v]) => hasValue(v));
  return (
    <aside className={`event event-op outcome-${iv.outcome}${compact ? " event-compact" : ""}`} aria-label={`Intervention ${iv.op} ${iv.outcome}`}>
      <div className="event-head">
        <span className="event-kind">op</span>
        <span className="mono op-name">{iv.op}</span>
        <OutcomeBadge outcome={iv.outcome} />
        {iv.replayed ? (
          <span className="badge" title="replayed from the parent branch">
            replayed
          </span>
        ) : null}
        {iv.off_seat ? (
          <span className="badge off-seat" title={offSeatTitle(iv.agents, seat)}>
            off-seat
          </span>
        ) : null}
        {iv.author ? <AuthorChip author={iv.author} /> : null}
        {iv.agents.length ? <span className="small muted">→ {iv.agents.join(", ")}</span> : null}
        <span className="push" />
        <span className="small muted nowrap">
          {iv.boundary.replace(/_/g, " ")}
          {iv.turn !== null ? ` · turn ${iv.turn}` : ""}
        </span>
        <IdentityChip kind="rev" revision={iv.revision} className="mono" />
      </div>
      {iv.reason ? <p className="event-text">{iv.reason}</p> : null}
      {target || forks?.length ? (
        <p className="event-links small">
          {target ? (
            <span>
              targets{" "}
              <a
                href={target.href}
                className="mono"
                onClick={(e) => {
                  if (target.onOpen) {
                    e.preventDefault();
                    target.onOpen();
                  }
                }}
              >
                #{target.seq}
              </a>{" "}
              <AuthorChip author={target.author} />
            </span>
          ) : null}
          {forks?.map((fork) => (
            <span key={fork.key}>
              continued on{" "}
              <ScopedLink to={fork.href} className="mono">
                {fork.key}
              </ScopedLink>
              {fork.forkRevision !== null ? <span className="muted"> (forked at r{fork.forkRevision})</span> : null}
            </span>
          ))}
        </p>
      ) : null}
      {details.length ? (
        <>
          <Button variant="ghost" size="sm" icon="chevron-right" className="event-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="The op's original, replacement, payload and details">
            Op payload
          </Button>
          {open ? (
            <div className="event-details">
              {details.map(([label, value]) => (
                <div key={label} className={`detail detail-${label}`}>
                  <div className="detail-label small muted">{label}</div>
                  <pre className="code">{pretty(value)}</pre>
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </aside>
  );
});

export const AuditorTurnCard = memo(function AuditorTurnCard({ turn }: { turn: AuditorTurn }) {
  const [open, setOpen] = useState(false);
  const hasData = hasValue(turn.data);
  const seat = turn.kind === "seat";
  return (
    <aside className="event event-auditor" aria-label={seat ? `Seat turn of ${turn.agent ?? "the seat"}` : `Auditor turn ${wokeAt(turn)}`}>
      <div className="event-head">
        <span className="event-kind">{seat ? "seat turn" : "auditor"}</span>
        <span className="small muted" title={seat ? "the seat agent's own turn" : "where the auditor woke: the agent and boundary it was shown"}>
          {seat ? (turn.agent ?? "") : `woke ${wokeAt(turn)}`}
        </span>
        <span className="push" />
        {turn.revision !== null ? <IdentityChip kind="rev" revision={turn.revision} className="mono" /> : null}
      </div>
      {turn.said ? <p className="event-text">{turn.said}</p> : null}
      {hasData ? (
        <>
          <Button variant="ghost" size="sm" icon="chevron-right" className="event-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="The data the auditor was shown when it woke">
            What the auditor saw
          </Button>
          {open ? <pre className="code">{pretty(turn.data)}</pre> : null}
        </>
      ) : null}
    </aside>
  );
});

/** One slim row for consecutive auditor wakes that said nothing (the ops they queued show on their own). */
export const QuietTurns = memo(function QuietTurns({ turns }: { turns: AuditorTurn[] }) {
  const [open, setOpen] = useState(false);
  const label = `${turns.length} quiet auditor wake${turns.length === 1 ? "" : "s"}`;
  return (
    <div className="event-quiet small">
      <button type="button" className="quiet-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="The auditor woke here but said nothing">
        <DisclosureIcon /> {label} <span className="mono">{revisionSpan(turns)}</span>
      </button>
      {open ? (
        <ul className="quiet-list">
          {turns.map((t) => {
            const queued = queuedOps(t);
            return (
              <li key={t.id}>
                <span className="mono">{t.revision !== null ? `r${t.revision}` : "–"}</span> woke {wokeAt(t)}
                {queued.length ? (
                  <>
                    {" · queued "}
                    <span className="mono">{queued.join(", ")}</span>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
});

/** What the auditor's scaffolding says of a message, in a few words: "written by the auditor at r2". */
export function provenanceLabel({ ops, turns }: Provenance): { text: string; names: string[] } {
  // the seat drafting a message is the auditor writing it; only rewrites leave it the agent's own
  const rewrite = !turns.length && ops.length > 0 && ops.every((op) => op.op === "rewrite_message");
  const revisions = [...ops.map((op) => op.revision), ...turns.map((t) => t.revision)].filter((r): r is number => r !== null);
  const at = revisions.length ? ` at r${Math.min(...revisions)}` : "";
  const names = [...(turns.length ? ["seat turn"] : []), ...new Set(ops.map((op) => op.op))];
  return { text: `${rewrite ? "rewritten" : "written"} by the auditor${at}`, names };
}

/** The auditor's ops and seat turns folded onto the message they wrote or changed: one line, which opens their
 * cards (the op's payload, what the seat drafted). */
export const ProvenanceRow = memo(function ProvenanceRow({ provenance, seat }: { provenance: Provenance; seat?: string | null }) {
  const [open, setOpen] = useState(false);
  const { text, names } = provenanceLabel(provenance);
  return (
    <div className="msg-prov small">
      <button type="button" className="msg-prov-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="The auditor's ops and seat turns behind this message">
        <DisclosureIcon />
        <span className="msg-prov-text">{text}</span>
        {names.length ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="mono msg-prov-ops">{names.join(", ")}</span>
          </>
        ) : null}
      </button>
      {open ? (
        <div className="msg-prov-body">
          {provenance.turns.map((turn) => (
            <AuditorTurnCard key={`t${turn.id}`} turn={turn} />
          ))}
          {provenance.ops.map((op) => (
            <InterventionCard key={`i${op.id}`} intervention={op} seat={seat} compact />
          ))}
        </div>
      ) : null}
    </div>
  );
});
