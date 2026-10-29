import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ScopedLink } from "../../components/ScopedLink";
import type { DiffRow, Message, MessageKind, SampleDetail } from "../../api";
import { BranchStatusBadge } from "../../components/Badges";
import { InterventionCard } from "../../components/EventCards";
import { MessageCard } from "../../components/MessageCard";
import { Async, Empty } from "../../components/States";
import { useAsync, useReader } from "../../hooks";
import { effectiveStatus, splitAtFork, STATUS_LABEL, summarize } from "../../lib/diff";
import { plural } from "../../lib/format";
import { messageHref } from "../../lib/links";
import { defaultDiffPair } from "../../lib/tree";

const PREFIX_TAIL = 2;

function Side({ message, side, sampleId, branch, kind }: { message: Message | null; side: "A" | "B"; sampleId: number; branch: string; kind: MessageKind }) {
  return (
    <div className={`diff-cell diff-${side.toLowerCase()}`}>
      <span className="diff-side-label">{side}</span>
      {message ? (
        <MessageCard
          message={message}
          compact
          actions={
            <ScopedLink className="small" to={messageHref(sampleId, branch, kind, message.seq)} title={`Open #${message.seq} in the ${branch} transcript`}>
              open
            </ScopedLink>
          }
        />
      ) : (
        <div className="diff-blank">no message</div>
      )}
    </div>
  );
}

function Row({ row, ...rest }: { row: DiffRow; sampleId: number; a: string; b: string; kind: MessageKind }) {
  const status = effectiveStatus(row);
  return (
    <div className={`diff-row diff-${status}`}>
      {/* narrow screens hide the gutter; this carries the row status there instead */}
      <div className="diff-row-status small">
        <span aria-hidden="true">{status === "same" ? "=" : status === "changed" ? "≠" : status === "left_only" ? "‹" : "›"}</span> {STATUS_LABEL[status]}
      </div>
      <Side message={row.left} side="A" sampleId={rest.sampleId} branch={rest.a} kind={rest.kind} />
      <div className="diff-gutter" title={STATUS_LABEL[status]}>
        <span className="sr-only">{STATUS_LABEL[status]}</span>
        <span aria-hidden="true">{status === "same" ? "=" : status === "changed" ? "≠" : status === "left_only" ? "‹" : "›"}</span>
      </div>
      <Side message={row.right} side="B" sampleId={rest.sampleId} branch={rest.b} kind={rest.kind} />
    </div>
  );
}

export function DiffTab({ sample }: { sample: SampleDetail }) {
  const [params, setParams] = useSearchParams();
  const fallback = defaultDiffPair(sample.branches);
  const a = params.get("a") ?? fallback?.[0];
  const b = params.get("b") ?? fallback?.[1];
  const kind: MessageKind = params.get("kind") === "chat" ? "chat" : "channel";
  const [showPrefix, setShowPrefix] = useState(false);
  const reader = useReader();
  const diff = useAsync(() => (a && b ? reader.diff(sample.id, { a, b, kind }) : Promise.resolve(null)), [sample.id, a, b, kind, reader]);

  if (sample.branches.length < 2) return <Empty title="This sample has a single branch, so there is nothing to diff." />;
  const set = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) next.set(k, v);
      return next;
    });
  const branchA = sample.branches.find((x) => x.key === a);
  const branchB = sample.branches.find((x) => x.key === b);

  return (
    <div className="diff">
      <div className="toolbar" role="group" aria-label="Diff options">
        <label className="field">
          <span className="field-label">A</span>
          <select value={a} onChange={(e) => set({ a: e.target.value })}>
            {sample.branches.map((x) => (
              <option key={x.key}>{x.key}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => a && b && set({ a: b, b: a })} aria-label="Swap A and B" title="Swap A and B">
          ⇄
        </button>
        <label className="field">
          <span className="field-label">B</span>
          <select value={b} onChange={(e) => set({ b: e.target.value })}>
            {sample.branches.map((x) => (
              <option key={x.key}>{x.key}</option>
            ))}
          </select>
        </label>
        <div className="segmented" role="radiogroup" aria-label="Message kind">
          {(["channel", "chat"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "active" : ""} onClick={() => set({ kind: k })}>
              {k === "channel" ? "Channel posts" : "Model chat"}
            </button>
          ))}
        </div>
      </div>
      {a === b ? <div className="notice">A and B are the same branch.</div> : null}
      <Async state={diff} rows={8}>
        {(result) => {
          if (!result || !a || !b) return <Empty title="Pick two branches to compare." />;
          if (!result.rows.length) return <Empty title="Neither branch has messages of this kind." />;
          const { prefix, rest } = splitAtFork(result.rows, result.common_prefix);
          const hidden = showPrefix ? 0 : Math.max(0, prefix.length - PREFIX_TAIL);
          const counts = summarize(rest);
          const rowProps = { sampleId: sample.id, a: result.a, b: result.b, kind };
          return (
            <>
              <div className="diff-heads">
                <div className="diff-head">
                  <span className="diff-side-label">A</span> <span className="mono">{result.a}</span> {branchA ? <BranchStatusBadge status={branchA.status} /> : null}
                </div>
                <div className="diff-head-gap" />
                <div className="diff-head">
                  <span className="diff-side-label">B</span> <span className="mono">{result.b}</span> {branchB ? <BranchStatusBadge status={branchB.status} /> : null}
                </div>
              </div>
              <p className="small muted diff-summary">
                {prefix.length} shared before the fork · after it: {counts.changed} changed, {counts.left_only} only in A, {counts.right_only} only in B, {counts.same} same
              </p>
              {hidden ? (
                <button type="button" className="btn btn-small diff-expand" onClick={() => setShowPrefix(true)}>
                  Show {plural(hidden, "identical message")} before the fork
                </button>
              ) : null}
              {prefix.slice(hidden).map((row, i) => (
                <Row key={`p${i}`} row={row} {...rowProps} />
              ))}
              <div className="fork-marker" role="separator" aria-label={`Fork point at revision ${result.fork_revision ?? "unknown"}`}>
                <div className="fork-line">
                  <span className="fork-label">
                    fork{result.fork_revision !== null ? ` at r${result.fork_revision}` : ""}
                  </span>
                  {branchB?.fork_reason ? <span className="small">{branchB.fork_reason}</span> : null}
                </div>
                {result.interventions.length ? (
                  <div className="fork-ops">
                    <div className="small muted">Auditor ops applied in {result.b} at or after the fork</div>
                    {result.interventions.map((iv) => (
                      <InterventionCard key={iv.id} intervention={iv} compact seat={sample.seat} />
                    ))}
                  </div>
                ) : (
                  <div className="small muted fork-ops">No auditor ops applied in {result.b} at the fork.</div>
                )}
              </div>
              {rest.map((row, i) => (
                <Row key={`r${i}`} row={row} {...rowProps} />
              ))}
              {!rest.length ? <p className="muted small">No messages after the fork.</p> : null}
            </>
          );
        }}
      </Async>
    </div>
  );
}
