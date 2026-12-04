import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { MessageKind, SampleDetail } from "../../api";
import { BranchStatusBadge } from "../../components/Badges";
import { DiffRowView, type OpenLink } from "../../components/DiffRows";
import { InterventionCard } from "../../components/EventCards";
import { Async } from "../../components/States";
import { Button, EmptyState, Segmented, Select } from "../../components/ui";
import { useAsync, useReader } from "../../hooks";
import { authorMarks } from "../../lib/authors";
import { splitAtFork, summarize } from "../../lib/diff";
import { plural } from "../../lib/format";
import { messageHref } from "../../lib/links";
import { defaultDiffPair } from "../../lib/tree";
import { useStickyTop } from "./stickyTop";

const PREFIX_TAIL = 2;

export function DiffTab({ sample }: { sample: SampleDetail }) {
  const [params, setParams] = useSearchParams();
  const fallback = defaultDiffPair(sample.branches);
  const a = params.get("a") ?? fallback?.[0];
  const b = params.get("b") ?? fallback?.[1];
  const kind: MessageKind = params.get("kind") === "chat" ? "chat" : "channel";
  const [showPrefix, setShowPrefix] = useState(false);
  const reader = useReader();
  const diff = useAsync(() => (a && b ? reader.diff(sample.id, { a, b, kind }) : Promise.resolve(null)), [sample.id, a, b, kind, reader], { keepPrevious: true });
  // the A/B heads stick under the top bar where it stays on screen
  const root = useRef<HTMLDivElement>(null);
  useStickyTop(root);
  const marks = useMemo(() => authorMarks(sample.agents), [sample.agents]);

  if (sample.branches.length < 2) return <EmptyState drawing="pair" title="One branch, nothing to diff" />;
  const set = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) next.set(k, v);
      return next;
    });
  const branchA = sample.branches.find((x) => x.key === a);
  const branchB = sample.branches.find((x) => x.key === b);

  return (
    <div className="diff" ref={root}>
      <div className="toolbar diff-bar" role="group" aria-label="Diff options">
        <label className="diff-pick">
          <span className="field-label">A</span>
          <Select size="sm" value={a} onChange={(e) => set({ a: e.target.value })}>
            {sample.branches.map((x) => (
              <option key={x.key}>{x.key}</option>
            ))}
          </Select>
        </label>
        <Button variant="ghost" size="sm" icon="swap" iconOnly aria-label="Swap A and B" title="Swap A and B" onClick={() => a && b && set({ a: b, b: a })} />
        <label className="diff-pick">
          <span className="field-label">B</span>
          <Select size="sm" value={b} onChange={(e) => set({ b: e.target.value })}>
            {sample.branches.map((x) => (
              <option key={x.key}>{x.key}</option>
            ))}
          </Select>
        </label>
        <Segmented
          label="View"
          value={kind}
          onChange={(k) => set({ kind: k })}
          options={[
            { value: "channel", label: "Channel posts", title: "What the agents posted to each other (Orbit's channels)" },
            { value: "chat", label: "Model chat", title: "The model-visible chat of each branch" },
          ]}
        />
      </div>
      {a === b ? <div className="notice">A and B are the same branch.</div> : null}
      <Async state={diff} rows={8}>
        {(result) => {
          if (!result || !a || !b) return <EmptyState drawing="pair" title="Pick two branches" />;
          if (!result.rows.length)
            return (
              <EmptyState drawing="pair" title="No messages of this kind">
                Neither branch has messages of this kind.
              </EmptyState>
            );
          const { prefix, rest } = splitAtFork(result.rows, result.common_prefix);
          const hidden = showPrefix ? 0 : Math.max(0, prefix.length - PREFIX_TAIL);
          const counts = summarize(rest);
          const open =
            (branch: string): OpenLink =>
            (message) => ({ href: messageHref(sample.id, branch, kind, message.seq), title: `Open #${message.seq} in the ${branch} transcript` });
          const rowProps = { openA: open(result.a), openB: open(result.b), markA: marks, markB: marks };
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
                <Button variant="ghost" size="sm" className="diff-expand" onClick={() => setShowPrefix(true)}>
                  Show {plural(hidden, "identical message")} before the fork
                </Button>
              ) : null}
              {prefix.slice(hidden).map((row, i) => (
                <DiffRowView key={`p${i}`} row={row} {...rowProps} />
              ))}
              <div className="fork-marker" role="separator" aria-label={`Fork point at revision ${result.fork_revision ?? "unknown"}`}>
                <div className="fork-line">
                  <span className="fork-label">
                    fork{result.fork_revision !== null ? ` at r${result.fork_revision}` : ""}
                  </span>
                  {branchB?.fork_reason ? <span className="fork-reason">“{branchB.fork_reason}”</span> : null}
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
                <DiffRowView key={`r${i}`} row={row} {...rowProps} />
              ))}
              {!rest.length ? <p className="muted small">No messages after the fork.</p> : null}
            </>
          );
        }}
      </Async>
    </div>
  );
}
