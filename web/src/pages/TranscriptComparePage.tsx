import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, type CompareResult, type CompareSide, type Intervention, type MessageKind, type SampleDetail } from "../api";
import { BranchStatusBadge } from "../components/Badges";
import { DiffRowView, type OpenLink } from "../components/DiffRows";
import { InterventionCard } from "../components/EventCards";
import { ProjectCrumb } from "../components/Projects";
import { Async, Empty, ErrorBox, Loading } from "../components/States";
import { DisclosureIcon } from "../components/ui";
import { useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { hasChannelPosts } from "../lib/adapters";
import { defaultKind, parseRef, refString, sampleTitle } from "../lib/compare";
import { splitAtFork, summarize } from "../lib/diff";
import { plural } from "../lib/format";
import { branchHref, compareHref, messageHref } from "../lib/links";
import { projectPath } from "../lib/projects";
import { defaultBranch } from "../lib/tree";
import { breakable } from "../lib/wrap";
import { SampleTags } from "./SamplePage";

const PREFIX_TAIL = 2;

/** A side in the sticky header: the sample and the branch compared. */
const sideName = (side: CompareSide) => `${sampleTitle(side)} · ${side.branch}`;
const KIND_LABEL: Record<MessageKind, string> = { channel: "Channel posts", chat: "Model chat", agent: "One agent" };

/** Two sample ids or links to compare, for a page opened without them (or with ones it cannot read). */
function PickForm({ a, b, problem }: { a: string; b: string; problem?: string }) {
  const navigate = useNavigate();
  const [left, setLeft] = useState(a);
  const [right, setRight] = useState(b);
  const [error, setError] = useState(problem);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const refA = parseRef(left);
    const refB = parseRef(right);
    if (!refA || !refB) {
      setError(`${!refA ? "A" : "B"} is not a sample: give its id (812), id and branch (812:branch-1), or a link to it.`);
      return;
    }
    navigate(compareHref(refString(refA), refString(refB)));
  };
  return (
    <form className="panel compare-pick" onSubmit={submit}>
      <p className="small muted">Any two transcripts: epochs of a cell, conditions, runs or projects you can open. Paste a sample&apos;s link or type its id.</p>
      <div className="compare-pick-fields">
        <label className="field grow">
          <span className="field-label">A</span>
          <input value={left} onChange={(e) => setLeft(e.target.value)} placeholder="812, 812:branch-1 or a sample link" aria-label="Sample A" autoFocus={!a} />
        </label>
        <label className="field grow">
          <span className="field-label">B</span>
          <input value={right} onChange={(e) => setRight(e.target.value)} placeholder="815 or a sample link" aria-label="Sample B" />
        </label>
        <button type="submit" className="btn btn-primary">
          Compare
        </button>
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** One side's sample, run and branch picker. */
function SideCard({ label, side, detail, onBranch }: { label: "A" | "B"; side: CompareSide; detail: SampleDetail | undefined; onBranch: (branch: string) => void }) {
  const branch = detail?.branches.find((b) => b.key === side.branch);
  return (
    <section className={`compare-side compare-side-${label.toLowerCase()}`} aria-label={`Side ${label}`}>
      <div className="compare-side-head">
        <span className="diff-side-label compare-label">{label}</span>
        <Link to={branchHref(side.id, side.branch)} className="compare-title">
          <span className="mono">{breakable(side.scenario)}</span>
          <span className="muted"> / </span>
          <span className="mono">{breakable(side.condition)}</span>
          <span className="muted"> / epoch {side.epoch}</span>
        </Link>
      </div>
      <p className="small muted compare-meta">
        {side.run_slug ? (
          <>
            run{" "}
            <Link to={`/runs/${side.run_slug}`} className="mono">
              {side.run_slug}
            </Link>{" "}
            ·{" "}
          </>
        ) : null}
        {side.task} · {side.sample_id}
      </p>
      <div className="compare-branch">
        {detail && detail.branches.length > 1 ? (
          <label className="field">
            <span className="field-label">Branch</span>
            <select value={side.branch} onChange={(e) => onBranch(e.target.value)}>
              {detail.branches.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.key} · {b.status ?? "running"}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="mono small">{side.branch}</span>
        )}
        {branch ? <BranchStatusBadge status={branch.status} /> : null}
      </div>
      {detail ? <SampleTags sample={detail} /> : null}
    </section>
  );
}

function Ops({ label, ops, seat }: { label: string; ops: Intervention[]; seat: string | null | undefined }) {
  return (
    <div className="compare-ops-side">
      <div className="small muted">
        <span className="diff-side-label compare-label">{label}</span> {ops.length ? plural(ops.length, "applied op") : "no auditor ops"}
      </div>
      {ops.map((iv) => (
        <InterventionCard key={iv.id} intervention={iv} compact seat={seat} />
      ))}
    </div>
  );
}

function Result({ result, kind, agent, details }: { result: CompareResult; kind: MessageKind; agent: string | null; details: [SampleDetail | undefined, SampleDetail | undefined] }) {
  const [showPrefix, setShowPrefix] = useState(false);
  if (!result.rows.length) {
    return <Empty title={kind === "agent" ? `Neither side has a conversation of ${agent}.` : `Neither side has ${kind === "chat" ? "model chat messages" : "channel posts"}.`} />;
  }
  const { prefix, rest } = splitAtFork(result.rows, result.common_prefix);
  const hidden = showPrefix ? 0 : Math.max(0, prefix.length - PREFIX_TAIL);
  const counts = summarize(rest);
  const open =
    (side: CompareSide): OpenLink =>
    (message) => ({ href: messageHref(side.id, side.branch, kind, message.seq, agent), title: `Open #${message.seq} in its transcript` });
  const rowProps = { openA: open(result.samples.a), openB: open(result.samples.b) };
  const opsCount = result.interventions.a.length + result.interventions.b.length;
  return (
    <>
      <p className="small muted diff-summary">
        {!rest.length ? (
          `The two transcripts are alike: ${plural(prefix.length, "message")}, none different.`
        ) : (
          <>
            {prefix.length ? `${plural(prefix.length, "message")} alike at the start · then: ` : ""}
            {counts.changed} changed, {counts.left_only} only in A, {counts.right_only} only in B, {counts.same} same
          </>
        )}
      </p>
      {opsCount ? (
        <details className="side-block compare-ops">
          <summary>
            <DisclosureIcon />
            Auditor ops that shaped each side <span className="tab-count">{opsCount}</span>
          </summary>
          <div className="compare-ops-grid">
            <Ops label="A" ops={result.interventions.a} seat={details[0]?.seat} />
            <Ops label="B" ops={result.interventions.b} seat={details[1]?.seat} />
          </div>
        </details>
      ) : null}
      <div className="diff-heads">
        <div className="diff-head">
          <span className="diff-side-label">A</span> <span className="mono clip">{sideName(result.samples.a)}</span>
        </div>
        <div className="diff-head-gap" />
        <div className="diff-head">
          <span className="diff-side-label">B</span> <span className="mono clip">{sideName(result.samples.b)}</span>
        </div>
      </div>
      {hidden ? (
        <button type="button" className="btn btn-small diff-expand" onClick={() => setShowPrefix(true)}>
          Show {plural(hidden, "identical message")} at the start
        </button>
      ) : null}
      {prefix.slice(hidden).map((row, i) => (
        <DiffRowView key={`p${i}`} row={row} {...rowProps} />
      ))}
      {prefix.length && rest.length ? (
        <div className="compare-split" role="separator" aria-label="The transcripts differ from here">
          <span>they differ from here</span>
        </div>
      ) : null}
      {rest.map((row, i) => (
        <DiffRowView key={`r${i}`} row={row} {...rowProps} />
      ))}
    </>
  );
}

export function TranscriptComparePage() {
  const [params, setParams] = useSearchParams();
  const rawA = params.get("a") ?? "";
  const rawB = params.get("b") ?? "";
  const refA = parseRef(rawA);
  const refB = parseRef(rawB);
  const ready = refA !== null && refB !== null;

  const details = useAsync(
    () => (ready ? Promise.all([api.sample(refA.sample), api.sample(refB.sample)]) : Promise.resolve(null)),
    [ready ? refA.sample : null, ready ? refB.sample : null],
  );
  const [detailA, detailB] = details.data ?? [undefined, undefined];
  // Each side's branch: the one asked for, else the one its sample opens on (as the API picks it).
  const branchA = refA?.branch ?? (detailA ? (defaultBranch(detailA.branches) ?? null) : null);
  const branchB = refB?.branch ?? (detailB ? (defaultBranch(detailB.branches) ?? null) : null);
  const agents = useMemo(() => [...new Set([...(detailA?.agents ?? []), ...(detailB?.agents ?? [])].map((a) => a.name))], [detailA, detailB]);
  const asked = params.get("kind");
  const kind: MessageKind = asked === "chat" || asked === "channel" || (asked === "agent" && agents.length) ? asked : defaultKind(detailA, detailB);
  const agent = kind === "agent" ? (params.get("agent") && agents.includes(params.get("agent")!) ? params.get("agent")! : (agents[0] ?? null)) : null;

  const result = useAsync(
    () => (ready && details.data ? api.compareSamples({ a: refString({ sample: refA.sample, branch: branchA }), b: refString({ sample: refB.sample, branch: branchB }), kind, agent }) : Promise.resolve(null)),
    [ready, details.data, refA?.sample, refB?.sample, branchA, branchB, kind, agent],
  );
  const data = result.data;
  useEnterProject(data?.samples.a.project);
  const me = useMe();
  const titleProject = data && (me?.projects.find((p) => p.slug === data.samples.a.project)?.name ?? data.samples.a.project);
  // as api/previews.py titles the link: <sample A> vs <sample B> · <project> · cosmos
  useDocumentTitle(data ? `${sampleTitle(data.samples.a)} vs ${sampleTitle(data.samples.b)}` : "Compare transcripts", [titleProject]);

  const set = (patch: Record<string, string | null>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });
  const swap = () => set({ a: rawB, b: rawA });
  const channels = (detailA && hasChannelPosts(detailA)) || (detailB && hasChannelPosts(detailB));
  const kinds: MessageKind[] = [...(channels ? (["channel"] as const) : []), "chat", ...(agents.length ? (["agent"] as const) : [])];
  const project = data?.samples.a.project;

  return (
    <div className="page compare-page">
      <div className="page-head">
        <div>
          <p className="crumbs">
            {project ? (
              <>
                <ProjectCrumb slug={project} />
                <Link to={projectPath(project)}>Runs</Link>
                {" / "}
              </>
            ) : null}
            <span>Compare</span>
          </p>
          <h1>Compare transcripts</h1>
        </div>
      </div>
      {!ready ? (
        <PickForm a={rawA} b={rawB} problem={rawA || rawB ? "Give two samples to compare: an id, an id and branch (812:branch-1), or a link to each." : undefined} />
      ) : details.error ? (
        <ErrorBox error={details.error} onRetry={details.reload} />
      ) : !details.data || !data ? (
        result.error ? (
          <ErrorBox error={result.error} onRetry={result.reload} />
        ) : (
          <Loading rows={8} />
        )
      ) : (
        <>
          <div className="compare-sides">
            <SideCard label="A" side={data.samples.a} detail={detailA} onBranch={(branch) => set({ a: refString({ sample: data.samples.a.id, branch }) })} />
            <button type="button" className="btn btn-ghost btn-small compare-swap" onClick={swap} aria-label="Swap A and B" title="Swap A and B">
              ⇄
            </button>
            <SideCard label="B" side={data.samples.b} detail={detailB} onBranch={(branch) => set({ b: refString({ sample: data.samples.b.id, branch }) })} />
          </div>
          <div className="toolbar" role="group" aria-label="Compare options">
            <div className="segmented" role="radiogroup" aria-label="Message kind">
              {kinds.map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "active" : ""} onClick={() => set({ kind: k, agent: k === "agent" ? (agent ?? agents[0] ?? null) : null })}>
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
            {kind === "agent" ? (
              <label className="field">
                <span className="field-label">Agent</span>
                <select value={agent ?? ""} onChange={(e) => set({ agent: e.target.value })}>
                  {agents.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            ) : null}
            {result.loading ? (
              <span className="muted small" role="status">
                Comparing…
              </span>
            ) : null}
          </div>
          <Async state={result} rows={8}>
            {(r) => (r ? <Result key={`${r.a}|${r.b}|${r.kind}|${r.agent ?? ""}`} result={r} kind={kind} agent={agent} details={[detailA, detailB]} /> : null)}
          </Async>
        </>
      )}
    </div>
  );
}
