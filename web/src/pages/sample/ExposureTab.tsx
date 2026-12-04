import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { allMessages, type SampleDetail } from "../../api";
import { AgentDot } from "../../components/AgentDot";
import { branchStatusLabel } from "../../components/Badges";
import { AuthorChip } from "../../components/MessageCard";
import { ScopedLink } from "../../components/ScopedLink";
import { Async } from "../../components/States";
import { Badge, EmptyState, IdentityChip, Select } from "../../components/ui";
import { useAsync, useReader, useShare } from "../../hooks";
import { authorMarks, parseAuthor, rosterMarks } from "../../lib/authors";
import { exposure, TOUCH_LABEL, type ExposureCell, type ExposureRow } from "../../lib/exposure";
import { plural, truncate } from "../../lib/format";
import { messageHref } from "../../lib/links";
import { defaultBranch } from "../../lib/tree";

function Cell({ cell, row, agent }: { cell: ExposureCell; row: ExposureRow; agent: string }) {
  const rev = cell.revision !== null ? <IdentityChip kind="rev" revision={cell.revision} className="mono" /> : null;
  if (cell.seen === "none") {
    return (
      <td className="exp-cell exp-none">
        <span aria-hidden="true">–</span>
        <span className="sr-only">{agent} did not see #{row.seq}</span>
      </td>
    );
  }
  if (cell.seen === "sender") {
    const written = parseAuthor(row.author).kind !== "agent";
    return (
      <td className="exp-cell exp-sender" title={written ? `The auditor posted this as ${agent}; ${agent} never wrote it` : `${agent} wrote this post`}>
        <span className="exp-tag">{written ? "posted as" : "wrote it"}</span> {rev}
      </td>
    );
  }
  if (cell.seen === "rewrite") {
    return (
      <td className="exp-cell exp-rewrite" title={`${agent} saw the auditor's rewrite: ${cell.content ?? ""}`}>
        <span className="exp-tag">saw rewrite</span> {rev}
      </td>
    );
  }
  return (
    <td className={`exp-cell ${cell.exposed ? "exp-saw" : "exp-original"}`} title={cell.exposed ? `${agent} saw this auditor-written post` : `${agent} saw the post as its sender wrote it`}>
      <span className="exp-tag">{cell.exposed ? "saw it" : "original"}</span> {rev}
    </td>
  );
}

/** Which agents saw which auditor-written or rewritten posts on a branch (Orbit samples). On a shared page
 * it reads through the link, like the transcript. */
export function ExposureTab({ sample }: { sample: SampleDetail }) {
  const [params, setParams] = useSearchParams();
  const reader = useReader();
  const share = useShare();
  const branch = params.get("branch") ?? share?.info.branch ?? defaultBranch(sample.branches) ?? "branch-0";
  const state = useAsync(async () => {
    const [messages, events] = await Promise.all([allMessages(sample.id, branch, "channel", undefined, null, reader), reader.events(sample.id, branch, true)]);
    return { messages, events };
  }, [sample.id, branch, reader], { keepPrevious: true });
  const roster = useMemo(() => sample.agents.map((a) => a.name), [sample.agents]);
  const view = useMemo(() => (state.data ? exposure(state.data.messages.items, roster, state.data.events.interventions) : null), [state.data, roster]);
  const seat = sample.seat ?? null;
  const markOf = useMemo(() => rosterMarks(sample.agents), [sample.agents]);
  const markFor = useMemo(() => authorMarks(sample.agents), [sample.agents]);

  return (
    <div className="exposure">
      <div className="toolbar exposure-bar" role="group" aria-label="Exposure options">
        <label className="exposure-pick">
          <span className="field-label">Branch</span>
          <Select
            size="sm"
            value={branch}
            onChange={(e) =>
              setParams((prev) => {
                const next = new URLSearchParams(prev);
                next.set("branch", e.target.value);
                return next;
              })
            }
          >
            {sample.branches.map((b) => (
              <option key={b.key} value={b.key}>
                {b.key} · {branchStatusLabel(b.status)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <Async state={state} rows={6}>
        {() =>
          !view || !view.rows.length ? (
            <EmptyState drawing="clear" title="The auditor changed no post here">
              The auditor wrote or rewrote no channel post on this branch.
            </EmptyState>
          ) : (
            <>
              <ul className="exposure-legend small" aria-label="Legend">
                <li>
                  <span className="exp-swatch exp-saw" /> saw an auditor-written post
                </li>
                <li>
                  <span className="exp-swatch exp-rewrite" /> saw the auditor&apos;s rewrite instead
                </li>
                <li>
                  <span className="exp-swatch exp-original" /> saw the post as written
                </li>
                <li>
                  <span className="exp-swatch exp-sender" /> the agent it was posted as
                </li>
              </ul>
              <div className="table-wrap exposure-wrap">
                <table className="table exposure-table">
                  <caption className="sr-only">Exposure of agents to auditor-touched posts on {branch}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Post</th>
                      {view.agents.map((agent) => (
                        <th scope="col" key={agent} className="exp-agent">
                          <AgentDot mark={markOf(agent)} />
                          <span className="mono">{agent}</span>
                          {agent === seat ? (
                            <Badge variant="outline" size="sm" className="seat-badge" title="the auditor holds this agent's seat">
                              seat
                            </Badge>
                          ) : null}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {view.rows.map((row) => (
                      <tr key={row.seq}>
                        <th scope="row" className="exp-post">
                          <div className="exp-post-head">
                            <ScopedLink to={messageHref(sample.id, branch, "channel", row.seq)} className="mono" title="Open this post in the transcript">
                              #{row.seq}
                            </ScopedLink>
                            {/* the sender's dot matches its column head and the transcript */}
                            <AuthorChip author={row.author} mark={markFor(row.author)} />
                            {row.touch.map((t) => (
                              <Badge key={t} variant="outline" size="sm" className={`exp-touch exp-touch-${t}`}>
                                {TOUCH_LABEL[t]}
                              </Badge>
                            ))}
                          </div>
                          <div className="exp-post-text" title={row.content}>
                            {truncate(row.content, 140)}
                          </div>
                        </th>
                        {view.agents.map((agent) => (
                          <Cell key={agent} cell={row.cells[agent]!} row={row} agent={agent} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" className="small muted">
                        Exposed to
                      </th>
                      {view.agents.map((agent) => (
                        <td key={agent} className="small">
                          <strong>{view.totals[agent] ?? 0}</strong> <span className="muted">of {plural(view.rows.length, "post")}</span>
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )
        }
      </Async>
    </div>
  );
}
