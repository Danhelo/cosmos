import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SampleDetail, Timeline, TimelineEventNode } from "../../api";
import { AgentDot } from "../../components/AgentDot";
import { ScopedLink } from "../../components/ScopedLink";
import { Badge, DisclosureIcon, Icon, Segmented, Select, usePhone, useTouch, type IconName } from "../../components/ui";
import type { AgentMark } from "../../lib/authors";
import { plural } from "../../lib/format";
import { branchHref, momentHref } from "../../lib/links";
import { agentLanes, durationLabel, labelledTicks, laneBranches, laneStops, markIsProblem, markLine, moveStop, offsetLabel, postAddress, type ActivationBar, type ActivationStatus, type AgentLanes as Layout, type LaneStop, type PostMark } from "../../lib/timeline";

/** How each way an activation ended reads: its words, glyph and tone (completed is the quiet default). */
const STATUS: Record<ActivationStatus, { text: string; glyph: IconName | null; tone: "ok" | "danger" | "notice" | "neutral" }> = {
  completed: { text: "completed", glyph: "circle-check", tone: "ok" },
  failed: { text: "failed", glyph: "octagon-x", tone: "danger" },
  cancelled: { text: "cancelled", glyph: "x", tone: "notice" },
  unfinished: { text: "did not finish", glyph: "clock", tone: "notice" },
  skipped: { text: "skipped", glyph: "circle-dot", tone: "neutral" },
  other: { text: "ended", glyph: null, tone: "neutral" },
};

interface Props {
  sample: SampleDetail;
  timeline: Timeline;
  markOf: (name: string | null | undefined) => AgentMark | null;
}

/**
 * Orbit's `agents` timeline: a lane per agent (its hue and name), a bar per activation on one time axis, the
 * posts it sent as marks on the bar, a tick where each turn ended (Orbit logs `Turn N` as the turn finishes). A bar or a post opens what it holds below the
 * chart, as text. The chart is one tab stop: the arrow keys move along a lane and between lanes. On phones, and
 * in the List view (the default on touch screens, where the bars are small to hit), each agent's activations
 * are a list of rows instead.
 * Audited samples run the schedule once per branch: a picker shows one branch at a time.
 */
export function AgentLanes({ sample, timeline, markOf }: Props) {
  const phone = usePhone();
  const touch = useTouch();
  const branches = useMemo(() => laneBranches(timeline.root), [timeline]);
  // the adopted branch (completed) first, as the transcript does; else the last one run
  const adopted = sample.branches.find((b) => b.status === "completed" && branches.includes(b.key))?.key ?? null;
  const initial = adopted ?? branches[branches.length - 1] ?? null;
  const [branch, setBranch] = useState<string | null>(initial);
  const [view, setView] = useState<"lanes" | "list">(touch ? "list" : "lanes");
  const [picked, setPicked] = useState<string | null>(null);
  const shown = branches.length > 1 ? branch : null;
  const layout = useMemo(() => agentLanes(timeline.root, shown), [timeline, shown]);
  const activations = layout.lanes.reduce((n, l) => n + l.activations.length, 0);
  const problems = layout.lanes.flatMap((l) => l.activations).filter((a) => a.status !== "completed").length;
  const end = layout.marks.find((m) => m.node.record === "orbit.complete")?.node;
  // a plain Orbit sample's nodes carry no branch: its transcript is the sample's one branch
  const linkBranch = shown ?? branches[0] ?? sample.branches[0]?.key ?? null;
  const list = phone || view === "list";
  return (
    <div className="agent-lanes">
      <div className="lanes-toolbar">
        {branches.length > 1 ? (
          <label className="timeline-pick">
            <span className="field-label">Branch</span>
            <Select
              size="sm"
              value={branch ?? ""}
              onChange={(e) => {
                setBranch(e.target.value);
                setPicked(null);
              }}
            >
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                  {b === adopted ? " (adopted)" : ""}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
        {!phone ? (
          <Segmented
            label="Show the agents as"
            value={view}
            onChange={setView}
            options={[
              { value: "lanes", label: "Lanes" },
              { value: "list", label: "List" },
            ]}
          />
        ) : null}
        <span className="muted small num lanes-summary">
          {plural(layout.lanes.length, "agent")} · {plural(activations, "activation")} · {plural(layout.posts, "post")} · {plural(layout.turns.length, "turn")}
          {end?.halt_reason ? (
            <>
              {" "}
              · halted <span className="mono">{end.halt_reason}</span>
            </>
          ) : null}
          {problems ? ` · ${problems} not completed` : ""}
        </span>
      </div>
      <Marks layout={layout} />
      {list ? (
        <LaneList layout={layout} sample={sample} branch={linkBranch} markOf={markOf} />
      ) : (
        <>
          <LaneChart layout={layout} markOf={markOf} picked={picked} pick={setPicked} />
          <Picked layout={layout} picked={picked} sample={sample} branch={linkBranch} />
        </>
      )}
    </div>
  );
}

/** The experiment's start and end, a step that did not complete, a plan amendment: one line each. */
function Marks({ layout }: { layout: Layout }) {
  if (!layout.marks.length) return null;
  return (
    <ul className="lanes-marks small">
      {layout.marks.map((m, i) => {
        const line = markLine(m.node);
        const problem = markIsProblem(m.node);
        return (
          <li key={m.node.uuid ?? i} className={problem ? "lanes-mark-problem" : undefined}>
            {problem ? <Icon name="octagon-x" size={14} title="did not complete" /> : null}
            <span className="muted num">{offsetLabel(m.node.at, layout.range) ?? ""}</span> <span>{line.text}</span>
            {line.code ? <span className="mono"> {line.code}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

const barKey = (a: ActivationBar) => `a:${a.node.id}`;
const postKey = (p: PostMark, i: number) => `p:${p.node.message_id ?? p.node.uuid ?? i}`;
/** The stops the chart draws: those with a place on the axis. */
const drawn = (lane: Layout["lanes"][number]) => laneStops(lane).filter((s) => (s.bar ? s.bar.left !== null : s.post!.x !== null));

function barLabel(agent: string, a: ActivationBar, range: [number, number] | null): string {
  const parts = [agent, a.node.step ?? a.node.activation ?? "activation"];
  if (a.node.turn !== null && a.node.turn !== undefined) parts.push(`turn ${a.node.turn}`);
  parts.push(STATUS[a.status].text);
  const at = offsetLabel(a.node.start, range);
  if (at) parts.push(`at ${at}`);
  const took = durationLabel(a.start, a.end);
  if (took && a.status !== "unfinished") parts.push(took);
  if (a.posts.length) parts.push(plural(a.posts.length, "post"));
  return parts.join(", ");
}

function postLabel(p: PostMark): string {
  const text = (p.node.text ?? "").replace(/\s+/g, " ");
  return `post by ${p.node.agent ?? "?"} ${postAddress(p.node)}: ${text.length > 80 ? `${text.slice(0, 79)}…` : text}`;
}

/** The lanes on one axis: the turns above, a row per agent, a bar per activation and a mark per post. */
function LaneChart({ layout, markOf, picked, pick }: { layout: Layout; markOf: Props["markOf"]; picked: string | null; pick: (key: string | null) => void }) {
  const ticks = labelledTicks(layout.turns.length);
  const toggle = (key: string) => pick(picked === key ? null : key);
  const total = layout.range ? durationLabel(layout.range[0], layout.range[1]) : null;
  const rows = useMemo(() => layout.lanes.map(drawn), [layout]);
  const keys = rows.flat().map((s) => s.key);
  // one tab stop for the whole chart (a roving tabindex): the last stop focused, else the picked one, else the first
  const [active, setActive] = useState<string | null>(null);
  const current = active && keys.includes(active) ? active : picked && keys.includes(picked) ? picked : (keys[0] ?? null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const hint = useId();
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!current) return;
    const next = moveStop(rows, current, e.key);
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    buttons.current.get(next)?.focus();
  };
  const stop = (key: string) => ({
    tabIndex: key === current ? 0 : -1,
    "aria-pressed": picked === key,
    ref: (el: HTMLButtonElement | null) => {
      if (el) buttons.current.set(key, el);
      else buttons.current.delete(key);
    },
    onFocus: () => setActive(key),
    onClick: () => toggle(key),
  });
  return (
    <div className="lanes-chart" role="group" aria-label="Agent lanes" aria-describedby={hint} onKeyDown={onKey}>
      <p id={hint} className="sr-only">
        Arrow keys move along a lane and between lanes; Enter opens a bar or a post below the chart.
      </p>
      <div className="lanes-axis" aria-hidden="true">
        <span className="lanes-axis-name small muted">turn ends</span>
        <div className="lanes-axis-track">
          {layout.turns.map((t, i) =>
            t.x === null ? null : (
              <span key={t.node.uuid ?? i} className="lanes-tick" style={{ left: `${t.x.toFixed(2)}%` }}>
                {ticks.has(i) ? <span className="lanes-tick-label small num">{t.node.turn ?? i}</span> : null}
              </span>
            ),
          )}
          {layout.marks.map((m, i) =>
            m.x === null || !markIsProblem(m.node) ? null : (
              <span key={m.node.uuid ?? `m${i}`} className="lanes-flag" style={{ left: `${m.x.toFixed(2)}%` }}>
                <Icon name="octagon-x" size={14} />
              </span>
            ),
          )}
        </div>
      </div>
      {layout.lanes.map((lane, r) => {
        const mark = markOf(lane.agent);
        const posts = lane.activations.reduce((n, a) => n + a.posts.length, lane.posts.length);
        return (
          <section key={lane.agent} className="lanes-row" aria-label={`${lane.agent}: ${plural(lane.activations.length, "activation")}, ${plural(posts, "post")}`}>
            <div className="lanes-who">
              <AgentDot mark={mark} />
              <span className="mono">{lane.agent}</span>
              <span className="muted small num">{lane.activations.length}</span>
            </div>
            <ol className="lanes-track">
              {lane.activations.length || lane.posts.length ? null : <li className="lanes-idle small muted">no activations</li>}
              {rows[r]!.map((s: LaneStop) =>
                s.bar ? (
                  <li key={s.key} className="lanes-slot" style={{ left: `${s.bar.left!.toFixed(2)}%`, width: `${(s.bar.width ?? 0).toFixed(2)}%` }}>
                    <button
                      type="button"
                      className={`lanes-bar lanes-bar-${s.bar.status}${mark ? ` agent-hue-${mark.hue}` : ""}`}
                      aria-label={barLabel(lane.agent, s.bar, layout.range)}
                      title={barLabel(lane.agent, s.bar, layout.range)}
                      {...stop(s.key)}
                    >
                      {s.bar.status !== "completed" && STATUS[s.bar.status].glyph ? <Icon name={STATUS[s.bar.status].glyph!} size={14} /> : null}
                    </button>
                  </li>
                ) : (
                  <li key={s.key} className="lanes-post-slot" style={{ left: `${s.post!.x!.toFixed(2)}%` }}>
                    <button type="button" className="lanes-post" aria-label={postLabel(s.post!)} title={postLabel(s.post!)} {...stop(s.key)} />
                  </li>
                ),
              )}
            </ol>
          </section>
        );
      })}
      <div className="lanes-foot small muted num" aria-hidden="true">
        <span />
        <span>0 s</span>
        <span>{total ? `+${total}` : ""}</span>
      </div>
    </div>
  );
}

/** What a picked bar or post holds, below the chart: the chart's next tab stop. */
function Picked({ layout, picked, sample, branch }: { layout: Layout; picked: string | null; sample: SampleDetail; branch: string | null }) {
  let body = null;
  for (const lane of layout.lanes) {
    for (const s of laneStops(lane)) {
      if (picked !== s.key) continue;
      body = s.bar ? <ActivationBody agent={lane.agent} a={s.bar} layout={layout} sample={sample} branch={branch} /> : <Post post={s.post!.node} range={layout.range} />;
    }
  }
  return (
    <div className="lanes-picked" aria-live="polite">
      {body ?? <p className="small muted">Pick a bar for its activation, or a dot for the post it sent. In the chart, the arrow keys move between them.</p>}
    </div>
  );
}

function ActivationBody({ agent, a, layout, sample, branch }: { agent: string; a: ActivationBar; layout: Layout; sample: SampleDetail; branch: string | null }) {
  const status = STATUS[a.status];
  const took = a.status === "unfinished" ? null : durationLabel(a.start, a.end);
  const at = a.node.branch ?? branch;
  return (
    <div className="lanes-detail">
      <div className="lanes-detail-head">
        <span className="mono">{agent}</span>
        <span className="mono">{a.node.step ?? a.node.activation}</span>
        {a.status !== "completed" ? (
          <Badge size="sm" tone={status.tone} glyph={status.glyph ?? undefined}>
            {status.text}
          </Badge>
        ) : (
          <span className="muted small">completed</span>
        )}
      </div>
      <dl className="lanes-facts small">
        {a.node.turn !== null && a.node.turn !== undefined ? <Fact term="turn" value={String(a.node.turn)} /> : null}
        {a.node.cycle ? <Fact term="cycle" value={String(a.node.cycle)} /> : null}
        <Fact term="started" value={offsetLabel(a.node.start, layout.range) ?? "unknown"} />
        {took ? <Fact term="took" value={took} /> : null}
        {a.node.reason ? <Fact term="reason" value={a.node.reason} /> : null}
        {a.node.revision !== null && a.node.revision !== undefined ? <Fact term="revision" value={`r${a.node.revision}`} /> : null}
        <Fact term="activation" value={a.node.activation ?? a.node.id} mono />
      </dl>
      {at && sample.branches.some((b) => b.key === at) ? (
        <ScopedLink className="small" to={a.node.revision !== null && a.node.revision !== undefined ? momentHref(sample.id, at, a.node.revision) : branchHref(sample.id, at)}>
          Open in transcript{a.node.revision !== null && a.node.revision !== undefined ? ` at r${a.node.revision}` : ""}
        </ScopedLink>
      ) : null}
      {a.posts.length ? (
        <ol className="lanes-posts">
          {a.posts.map((p, i) => (
            <li key={postKey(p, i)}>
              <Post post={p.node} range={layout.range} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="small muted">No post sent in this activation.</p>
      )}
    </div>
  );
}

function Fact({ term, value, mono }: { term: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="muted">{term}</dt>
      <dd className={mono ? "mono" : undefined}>{value}</dd>
    </div>
  );
}

/** A channel post as text: who, where to, when, and what it said. */
function Post({ post, range }: { post: TimelineEventNode; range: [number, number] | null }) {
  return (
    <div className="lanes-post-card">
      <div className="small">
        <span className="mono">{post.agent}</span> <span className="muted">{postAddress(post)}</span> <span className="muted num">{offsetLabel(post.at, range) ?? ""}</span>
      </div>
      <p className="lanes-post-text">{post.text || <span className="muted">(empty post)</span>}</p>
      {post.truncated ? <p className="small muted">Cut here: the transcript has the whole post.</p> : null}
    </div>
  );
}

/** Each agent's activations as rows that open: the phone layout, and the List view. */
function LaneList({ layout, sample, branch, markOf }: { layout: Layout; sample: SampleDetail; branch: string | null; markOf: Props["markOf"] }) {
  return (
    <div className="lanes-list">
      {layout.lanes.map((lane) => (
        <section key={lane.agent} className="timeline-lane" aria-label={lane.agent}>
          <header className="timeline-lane-head">
            <span className="timeline-who">
              <AgentDot mark={markOf(lane.agent)} />
              <span className="mono">{lane.agent}</span>
            </span>
            <span className="muted small">{plural(lane.activations.length, "activation")}</span>
          </header>
          {lane.activations.length || lane.posts.length ? (
            <ol className="timeline-rows">
              {lane.activations.map((a) => (
                <li key={barKey(a)}>
                  <ListRow agent={lane.agent} a={a} layout={layout} sample={sample} branch={branch} />
                </li>
              ))}
              {lane.posts.map((p, i) => (
                <li key={postKey(p, i)}>
                  <Post post={p.node} range={layout.range} />
                </li>
              ))}
            </ol>
          ) : (
            <p className="small muted">No activations{branch ? ` on ${branch}` : ""}.</p>
          )}
        </section>
      ))}
    </div>
  );
}

function ListRow({ agent, a, layout, sample, branch }: { agent: string; a: ActivationBar; layout: Layout; sample: SampleDetail; branch: string | null }) {
  const [open, setOpen] = useState(false);
  const status = STATUS[a.status];
  return (
    <div className="timeline-span">
      <button type="button" className="timeline-toggle lanes-list-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <DisclosureIcon />
        <span className="timeline-label">
          <span className="mono timeline-rev num">{offsetLabel(a.node.start, layout.range) ?? ""}</span>
          <span className="mono">{a.node.step ?? a.node.activation}</span>
          {a.node.turn !== null && a.node.turn !== undefined ? <span className="timeline-boundary">turn {a.node.turn}</span> : null}
          {a.posts.length ? <span className="timeline-boundary">{plural(a.posts.length, "post")}</span> : null}
        </span>
        {a.status !== "completed" ? (
          <Badge size="sm" tone={status.tone} glyph={status.glyph ?? undefined}>
            {status.text}
          </Badge>
        ) : (
          <span />
        )}
      </button>
      {open ? (
        <div className="timeline-body">
          <ActivationBody agent={agent} a={a} layout={layout} sample={sample} branch={branch} />
        </div>
      ) : null}
    </div>
  );
}
