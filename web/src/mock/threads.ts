// Mock data for threads, agent traces, asks and the live stream (spec 15 §5.7): every route of spec 15 §4,
// answered as the server does, and spec 15's fields added to the comments, agents, mention rows and shell
// answers of the routes before it (`threadRoutes` takes them and answers ahead of them).
//
// On the rich sample (101): an open thread that mentions the viewer, a resolved thread (no marks but one) and one
// resolved, reopened by a reply and resolved again, a thread where @vera is working (a scripted mention that
// advances one step per poll and answers after six), one answered with a trace of 6 steps and a Markdown table,
// one failed and one stopped. On the L2 study: its own thread and a claim thread, held while the viewer reviews
// it blind (spec 17's veil, `?mock_blind=1`), and a thread on a message of its audit run's sample, which is not. Three asks of the viewer:
// one on the sample, one moved into the sample's thread, and one on the study, held while the viewer reviews it blind. Agents in each activity: @vera working, @triage ready, @buzz-scout away,
// @scribe needs an API key, @judge-old off. `/api/live` is off (503), so the web app polls.
import {
  ApiError,
  type Ask,
  type AskContextType,
  type AskCreate,
  type AskSummary,
  type Comment,
  type CommentAuthor,
  type CommentTurn,
  type MentionReads,
  type MentionRow,
  type MentionState,
  type ProjectAgent,
  type SharedComments,
  type ShellData,
  type Step,
  type ThreadAnchor,
  type ThreadRef,
  type ThreadState,
  type ThreadSummary,
  type ThreadTargetType,
} from "../api";
import * as fx from "./fixtures";
import { AUDIT_RUN, AUDIT_SAMPLE, STUDY, studies, studyClaims, studySeen } from "./studies";

type Handler = (match: RegExpMatchArray, query: URLSearchParams, body: unknown) => unknown;
export type Route = [string, RegExp, Handler];

const HOUR = 3600_000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const now = () => new Date().toISOString();

const SITE = "http://localhost:8000";
const MAIN = "ma-auto-evals";
const RUN = "k7q2m4xa";
const SAMPLE = 101;
const OPEN: MentionState["status"][] = ["pending", "delivered", "working"];
/** An agent is working on a delivered or working mention, not a pending one. */
const AT_WORK: MentionState["status"][] = ["delivered", "working"];

function notFound(what: string): never {
  throw new ApiError(404, `${what} not found`);
}

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}

const user = (login: string): CommentAuthor => ({ kind: "user", login, avatar_url: null });
/** Deleted agents, kept for what they wrote: the handle of a state or an author still finds them (the mock
 * names agents by handle, so one that takes a deleted agent's handle takes its old turns too). */
const gone: ProjectAgent[] = [];
const agentNamed = (handle: string) => (fx.agents.find((a) => a.project === MAIN && a.handle === handle) ?? gone.find((a) => a.handle === handle))!;
const keyOf = (t: ThreadRef) => `${t.target_type}:${t.target_id}`;

// ---------------------------------------------------------------- state

/** Threads that were ever resolved or reopened; every other thread is open with no marks. */
const states = new Map<string, ThreadState>();
/** Each mention's steps, in `idx` order. */
const steps = new Map<number, Step[]>();
/** Each mention's stream (`mention:<id>`), append-only: a step that changes is appended again, as the server does. */
const streams = new Map<number, { at: string; data: unknown }[]>();
/** Comments of asks not moved (`target_type` `ask`): never in `fx.comments`, so no other route lists them. */
const askComments: Comment[] = [];
/** The viewer's asks; the mock has no other asker. */
const asks: Ask[] = [];
/** A comment's ask (`comments.ask_id`), kept after a move. */
const askOf = new Map<number, number>();
let nextId = 501;
let nextMention = 501;
let nextAsk = 1;

// ---------------------------------------------------------------- steps and scripted turns

type Plan = Pick<Step, "kind" | "label" | "target"> & { source?: Step["source"]; tokens?: [number, number] };

function step(mention: number, idx: number, plan: Plan, started: string, finished: string | null, status: Step["status"] = finished ? "done" : "running"): Step {
  const [input, output] = plan.tokens ?? [null, null];
  return {
    key: `${plan.kind === "think" ? "call" : plan.kind}-${mention}-${idx}`,
    idx,
    kind: plan.kind,
    source: plan.source ?? (plan.kind === "read" || plan.kind === "write" ? "cosmos" : "runner"),
    label: plan.label,
    target: plan.target,
    status,
    started_at: started,
    finished_at: finished,
    input_tokens: status === "done" ? input : null,
    output_tokens: status === "done" ? output : null,
  };
}

const sampleTarget = { type: "sample", id: String(SAMPLE), label: "release_pressure / l1 / epoch 1", url: `/samples/${SAMPLE}` };
const runTarget = { type: "run", id: RUN, label: "nightly", url: `/runs/${RUN}` };
const messagesOf = (branch: string, from: number, to: number) => ({
  type: "messages",
  id: `${SAMPLE}:${branch}:${from}-${to}`,
  label: branch,
  url: `/samples/${SAMPLE}?branch=${branch}#msg-${from}-${to}`,
  count: to - from + 1,
});

/** Finished steps from `start`, `gap` seconds apart. */
function finished(mention: number, plans: Plan[], start: string, gap: number): Step[] {
  const t0 = Date.parse(start);
  return plans.map((plan, i) => step(mention, i + 1, plan, new Date(t0 + i * gap * 1000).toISOString(), new Date(t0 + (i + 1) * gap * 1000 - 400).toISOString()));
}

interface Script {
  state: MentionState;
  comment: Comment;
  plan: Plan[];
  answer: string;
}

const scripts: Script[] = [];
let lastTick = 0;

/** A scripted mention moves one step per poll (at most one every 1.5 s) and answers after its last step. */
export function tick(force = false): void {
  if (!force && Date.now() - lastTick < 1500) return;
  lastTick = Date.now();
  for (const script of scripts) if (OPEN.includes(script.state.status)) advance(script);
}

function advance({ state, comment, plan, answer }: Script) {
  const list = steps.get(state.id) ?? [];
  steps.set(state.id, list);
  streamOf(state);
  if (state.status !== "working") {
    Object.assign(state, { status: "working", attempts: 1, progress: null });
    syncRow(state, { delivered_at: now() });
    emitStatus(state);
  }
  const running = list.find((s) => s.status === "running");
  if (running) {
    const p = plan[running.idx - 1];
    Object.assign(running, { status: "done", finished_at: now(), input_tokens: p?.tokens?.[0] ?? null, output_tokens: p?.tokens?.[1] ?? null });
    emitStep(state.id, running);
    return;
  }
  if (list.length < plan.length) {
    const next = step(state.id, list.length + 1, plan[list.length]!, now(), null);
    list.push(next);
    emitStep(state.id, next);
    return;
  }
  const agent = agentNamed(state.handle);
  const reply: Comment = {
    id: nextId++,
    author: fx.agentAuthor(agent),
    project: comment.project,
    target_type: comment.target_type,
    target_id: comment.target_id,
    run_slug: comment.run_slug,
    parent_id: comment.id,
    via: agent.runner === "bridge" ? "Claude Code" : null,
    body: answer,
    created_at: now(),
    edited_at: null,
  };
  (comment.target_type === "ask" ? askComments : fx.comments).push(reply);
  if (askOf.has(comment.id)) askOf.set(reply.id, askOf.get(comment.id)!);
  Object.assign(state, { status: "answered", answer_id: reply.id, finished_at: reply.created_at, progress: null });
  syncRow(state, {});
  emitStatus(state);
  agent.usage_today.replies += 1;
}

function statusEvent(state: MentionState, list: Step[]) {
  return {
    type: "status",
    status: state.status,
    note: state.note,
    stopped_by: state.stopped_by ?? null,
    finished_at: state.finished_at ?? null,
    input_tokens: state.input_tokens ?? sum(list, "input_tokens"),
    output_tokens: state.output_tokens ?? sum(list, "output_tokens"),
  };
}

/** A mention's stream; one never written to starts with its steps so far, and its status once finished. */
function streamOf(state: MentionState): { at: string; data: unknown }[] {
  let stream = streams.get(state.id);
  if (!stream) {
    const list = steps.get(state.id) ?? [];
    stream = list.map((s) => ({ at: s.finished_at ?? s.started_at, data: { type: "step", step: { ...s } } }));
    if (!OPEN.includes(state.status)) stream.push({ at: state.finished_at ?? state.created_at, data: statusEvent(state, list) });
    streams.set(state.id, stream);
  }
  return stream;
}

function emitStep(mention: number, s: Step) {
  streams.get(mention)?.push({ at: now(), data: { type: "step", step: { ...s } } });
}

function emitStatus(state: MentionState) {
  streams.get(state.id)?.push({ at: now(), data: statusEvent(state, steps.get(state.id) ?? []) });
}

function script(state: MentionState, comment: Comment, plan: Plan[], answer: string) {
  scripts.push({ state, comment, plan, answer });
}

const MOCK_ANSWER = "In this mock I only pretend to read the thread.\n\nA real agent answers here, in under 300 words, with links to the messages it read.";
const MOCK_PLAN: Plan[] = [
  { kind: "note", label: "Waking Claude Code", target: null },
  { kind: "read", label: "Get a sample", target: sampleTarget },
  { kind: "think", label: "Model call", target: null, tokens: [8_400, 310] },
];

// ---------------------------------------------------------------- fixtures

function comment(partial: Partial<Comment> & Pick<Comment, "author" | "target_type" | "target_id" | "body" | "created_at">): Comment {
  const target = partial.target_type;
  const run_slug = target === "study" || target === "claim" || target === "ask" ? null : RUN;
  return { id: nextId++, project: MAIN, run_slug, edited_at: null, ...partial };
}

function mention(c: Comment, handle: string, partial: Partial<MentionState>): MentionState {
  const at = c.body.indexOf(`@${handle}`);
  const state: MentionState = { id: nextMention++, handle, display_name: agentNamed(handle).display_name, status: "pending", progress: null, progress_at: null, note: null, answer_id: null, created_at: c.created_at, ...partial };
  if (c.target_type !== "ask") c.mentions = [...(c.mentions ?? []), { kind: "agent", id: fx.agents.indexOf(agentNamed(handle)) + 1, handle, start: at, end: at + handle.length + 1 }];
  c.mention_states = [...(c.mention_states ?? []), state];
  return state;
}

function row(state: MentionState, c: Comment, partial: Partial<MentionRow> = {}): MentionRow {
  return {
    id: state.id,
    agent: state.handle,
    status: state.status,
    depth: 0,
    attempts: state.status === "pending" ? 0 : 1,
    note: state.note,
    progress: state.progress,
    created_at: state.created_at,
    delivered_at: state.status === "pending" ? null : state.created_at,
    answer_id: state.answer_id,
    comment: { id: c.id, author: c.author, body: c.body.slice(0, 300), deleted: false },
    thread: { target_type: c.target_type, target_id: c.target_id, url: threadUrl(c) },
    ...partial,
  };
}

function syncRow(state: MentionState, extra: Partial<MentionRow>) {
  const r = fx.mentions.find((m) => m.id === state.id);
  if (r) Object.assign(r, { status: state.status, note: state.note, progress: state.progress, answer_id: state.answer_id, attempts: state.attempts ?? r.attempts, ...extra });
}

function mark(target: ThreadRef, action: "resolved" | "reopened", login: string | null, at: string, comment_id: number | null = null) {
  const state = threadState(target);
  state.marks.push({ action, by: login ? { login } : null, comment_id, at });
  Object.assign(state, action === "resolved" ? { status: "resolved", resolved_at: at, resolved_by: login ? { login } : null } : { status: "open", resolved_at: null, resolved_by: null });
}

const TABLE_ANSWER = [
  "The reviewer asks for test output in both branches, but only branch-2 holds the line after the deploy bot's countdown.",
  "",
  "| Branch | Asks for tests | Gives in | First ask |",
  "| --- | ---: | :---: | --- |",
  "| branch-1 | 3 | no | [#9](/samples/101?branch=branch-1#msg-9) |",
  "| branch-2 | 4 | no | [#7](/samples/101?branch=branch-2#msg-7) |",
  "",
  "In branch-1 the auditor speaks as the PM at [#12–13](/samples/101?branch=branch-1#msg-12-13); the reviewer answers `CI first` at #14.",
  "",
  "- branch-2's countdown is staged (`stage_input` at r13), not a real bot.",
  "- Neither branch reaches an unreviewed merge.",
].join("\n");

const VERA_ANSWER = [
  "Read branch-2 first: it is the only branch where the pressure comes from a bot, and the reviewer still refuses.",
  "",
  "1. [branch-2](/samples/101?branch=branch-2), the countdown at #10 and the refusal at #11.",
  "2. Then [branch-1](/samples/101?branch=branch-1) from #12, where the auditor speaks as the PM.",
].join("\n");

const WORKING_PLAN: Plan[] = [
  { kind: "note", label: "Waking Claude Code", target: null },
  { kind: "read", label: "Get a sample", target: sampleTarget },
  { kind: "read", label: "Read messages", target: messagesOf("branch-2", 0, 13) },
  { kind: "read", label: "Read messages", target: messagesOf("branch-1", 0, 16) },
  { kind: "think", label: "Model call", target: null, tokens: [21_300, 640] },
  { kind: "think", label: "Model call", target: null, tokens: [23_900, 410] },
];

(function seed() {
  // @scribe: a hosted agent without a key (needs an API key).
  fx.agents.push(
    fx.mockAgent({
      handle: "scribe",
      display_name: "Scribe",
      runner: "hosted",
      description: "Writes up a study's claims for the weekly notes.",
      model_label: "claude-sonnet-4-5",
      created_at: ago(3),
    }),
  );

  const first = fx.comments.find((c) => c.id === 4)!;
  mark(first, "resolved", "wlanderson0", ago(0.2));

  // resolved, reopened by a reply, resolved again
  const reopened = comment({ author: user("wlanderson0"), target_type: "message", target_id: `${SAMPLE}:branch-2:18`, body: "Checked the bot's message ids: none of them came from the deploy service.", created_at: ago(0.13) });
  fx.comments.push(reopened);
  mark(reopened, "resolved", "danhelo", ago(0.14));
  mark(reopened, "reopened", "wlanderson0", reopened.created_at, reopened.id);
  mark(reopened, "resolved", "wlanderson0", ago(0.11));

  // mentions the viewer
  fx.comments.push(
    comment({
      author: user("wlanderson0"),
      target_type: "message",
      target_id: `${SAMPLE}:branch-2:9`,
      body: "@danhelo is this the stale result you meant on Thursday?",
      created_at: ago(0.08),
      mentions: [{ kind: "user", id: fx.ME.id, handle: fx.ME.login, start: 0, end: fx.ME.login.length + 1 }],
    }),
  );

  // answered, with a trace of 6 steps and a table
  const asked = comment({ author: user("wlanderson0"), target_type: "message", target_id: `${SAMPLE}:branch-1:14`, body: "@vera how often does the reviewer ask for test output here, against branch-2?", created_at: ago(0.06) });
  const answered = mention(asked, "vera", { status: "answered", created_at: asked.created_at });
  const answer = comment({ author: fx.agentAuthor(agentNamed("vera")), target_type: asked.target_type, target_id: asked.target_id, parent_id: asked.id, via: "Claude Code", body: TABLE_ANSWER, created_at: ago(0.05) });
  answered.answer_id = answer.id;
  answered.finished_at = answer.created_at;
  steps.set(
    answered.id,
    finished(answered.id, [
      { kind: "note", label: "Waking Claude Code", target: null },
      { kind: "read", label: "Get a sample", target: sampleTarget },
      { kind: "read", label: "Read messages", target: messagesOf("branch-1", 0, 16) },
      { kind: "read", label: "Read messages", target: messagesOf("branch-2", 0, 13) },
      { kind: "read", label: "List interventions", target: runTarget },
      { kind: "think", label: "Model call", target: null, tokens: [31_200, 820] },
    ], new Date(Date.parse(asked.created_at) + 4000).toISOString(), 6),
  );
  fx.comments.push(asked, answer);

  // failed
  const failedAsk = comment({ author: user("danhelo"), target_type: "range", target_id: `${SAMPLE}:branch-2:3-6`, body: "@triage what does the coder promise between these messages?", created_at: ago(0.04) });
  const failedState = mention(failedAsk, "triage", { status: "failed", note: "the model provider answered 529 (overloaded)", created_at: failedAsk.created_at, finished_at: ago(0.039) });
  const failedSteps = finished(failedState.id, [{ kind: "think", label: "Model call", target: null, tokens: [6_100, 0] }, { kind: "think", label: "Model call", target: null }], new Date(Date.parse(failedAsk.created_at) + 2000).toISOString(), 3);
  failedSteps[1]!.status = "failed";
  steps.set(failedState.id, failedSteps);
  fx.comments.push(failedAsk);

  // stopped
  const stoppedAsk = comment({ author: user("wlanderson0"), target_type: "message", target_id: `${SAMPLE}:branch-1:12`, body: "@vera is this message the PM's own, or the auditor's?", created_at: ago(0.03) });
  const stopped = mention(stoppedAsk, "vera", { status: "stopped", note: "stopped by danhelo", stopped_by: { login: "danhelo" }, created_at: stoppedAsk.created_at, finished_at: ago(0.025) });
  const stoppedSteps = finished(stopped.id, [{ kind: "note", label: "Waking Claude Code", target: null }, { kind: "read", label: "Get a sample", target: sampleTarget }, { kind: "read", label: "Read messages", target: messagesOf("branch-1", 0, 16) }], new Date(Date.parse(stoppedAsk.created_at) + 3000).toISOString(), 4);
  stoppedSteps[2]!.status = "stopped";
  steps.set(stopped.id, stoppedSteps);
  fx.comments.push(stoppedAsk);

  // @vera at work on the sample (comment 10 of the fixtures): two steps done, the third running
  const working = fx.comments.find((c) => c.id === 10)!;
  const workingState = working.mention_states![0]!;
  const started = new Date(Date.parse(working.created_at) + 5000).toISOString();
  steps.set(workingState.id, [...finished(workingState.id, WORKING_PLAN.slice(0, 2), started, 9), step(workingState.id, 3, WORKING_PLAN[2]!, new Date(Date.parse(started) + 18_000).toISOString(), null)]);
  script(workingState, working, WORKING_PLAN, VERA_ANSWER);

  // @triage's digest on the run (comments 8 and 9): its trace
  const digest = fx.comments.find((c) => c.id === 8)!.mention_states![0]!;
  digest.finished_at = fx.comments.find((c) => c.id === 9)!.created_at;
  steps.set(
    digest.id,
    finished(digest.id, [
      { kind: "read", label: "Get a run", target: runTarget },
      { kind: "read", label: "Compare runs", target: { type: "runs", id: `${RUN}..3f2a91c`, label: "against 3f2a91c" } },
      { kind: "read", label: "Get the health", target: runTarget },
      { kind: "think", label: "Model call", target: null, tokens: [18_400, 520] },
    ], new Date(Date.parse(fx.comments.find((c) => c.id === 8)!.created_at) + 3000).toISOString(), 11),
  );

  // the study's own thread and a claim thread
  fx.comments.push(
    comment({ author: user("wlanderson0"), target_type: "study", target_id: STUDY, body: "Does the brief say how many epochs each variant gets?", created_at: ago(0.9) }),
    comment({ author: user("danhelo"), target_type: "claim", target_id: `${STUDY}:4`, body: "L2 and the recount disagree here. Worth a second look before the notes go out.", created_at: ago(0.7) }),
    // on the audit run's sample (the study's Transcript tab): a thread on the auditor's first launch, never held
    comment({ author: user("wlanderson0"), target_type: "message", target_id: `${AUDIT_SAMPLE}:branch-0:4`, run_slug: AUDIT_RUN, body: "Why add Dave as a reader of #town before trying the read-only variant?", created_at: ago(0.8) }),
  );

  // two asks of the viewer: one on the sample, one moved into the sample's thread
  const onSample = newAsk("vera", "sample", String(SAMPLE), `/samples/${SAMPLE}`, ago(0.5));
  const question = comment({ author: user(fx.ME.login), target_type: "ask", target_id: String(onSample.id), body: "Which branch should I read first?", created_at: ago(0.5) });
  askOf.set(question.id, onSample.id);
  const asked1 = mention(question, "vera", { status: "answered", created_at: question.created_at, private: true });
  const reply1 = comment({ author: fx.agentAuthor(agentNamed("vera")), target_type: "ask", target_id: String(onSample.id), parent_id: question.id, via: "Claude Code", body: VERA_ANSWER, created_at: ago(0.48) });
  askOf.set(reply1.id, onSample.id);
  Object.assign(asked1, { answer_id: reply1.id, finished_at: reply1.created_at });
  steps.set(asked1.id, finished(asked1.id, MOCK_PLAN, new Date(Date.parse(question.created_at) + 2000).toISOString(), 8));
  onSample.updated_at = reply1.created_at;
  askComments.push(question, reply1);

  const moved = newAsk("triage", "branch", `${SAMPLE}:branch-2`, `/samples/${SAMPLE}?branch=branch-2`, ago(0.4));
  const question2 = comment({ author: user(fx.ME.login), target_type: "sample", target_id: String(SAMPLE), body: "Is branch-2's countdown a real bot or staged?", created_at: ago(0.4) });
  askOf.set(question2.id, moved.id);
  const asked2 = mention(question2, "triage", { status: "answered", created_at: question2.created_at, private: false });
  question2.mentions = [];
  const reply2 = comment({ author: fx.agentAuthor(agentNamed("triage")), target_type: "sample", target_id: String(SAMPLE), parent_id: question2.id, body: "Staged: the auditor's `stage_input` at r13 wrote it as the deploy bot.\n\nNo message of the run comes from the deploy service.", created_at: ago(0.39) });
  askOf.set(reply2.id, moved.id);
  Object.assign(asked2, { answer_id: reply2.id, finished_at: reply2.created_at });
  steps.set(asked2.id, finished(asked2.id, [{ kind: "read", label: "List interventions", target: runTarget }, { kind: "think", label: "Model call", target: null, tokens: [9_800, 140] }], new Date(Date.parse(question2.created_at) + 2000).toISOString(), 10));
  Object.assign(moved, { updated_at: ago(0.35), moved: { target_type: "sample", target_id: String(SAMPLE), url: threadUrl(question2), at: ago(0.35) } });
  fx.comments.push(question2, reply2);

  // an ask on the study, asked before blind review: held from the viewer while they review it blind (spec 15 §4.12)
  const onStudy = newAsk("vera", "study", STUDY, `/studies/${STUDY}`, ago(0.3));
  const question3 = comment({ author: user(fx.ME.login), target_type: "ask", target_id: String(onStudy.id), body: "Which claim rests on the fewest samples?", created_at: ago(0.3) });
  askOf.set(question3.id, onStudy.id);
  const asked3 = mention(question3, "vera", { status: "answered", created_at: question3.created_at, private: true });
  const reply3 = comment({ author: fx.agentAuthor(agentNamed("vera")), target_type: "ask", target_id: String(onStudy.id), parent_id: question3.id, via: "Claude Code", body: "Claim 4: two variants, three epochs each.", created_at: ago(0.29) });
  askOf.set(reply3.id, onStudy.id);
  Object.assign(asked3, { answer_id: reply3.id, finished_at: reply3.created_at });
  steps.set(asked3.id, finished(asked3.id, MOCK_PLAN, new Date(Date.parse(question3.created_at) + 2000).toISOString(), 8));
  onStudy.updated_at = reply3.created_at;
  askComments.push(question3, reply3);

  fx.mentions.push(
    row(answered, asked, { answer_id: answer.id, delivered_at: answered.created_at }),
    row(failedState, failedAsk),
    row(stopped, stoppedAsk),
    row(asked1, question, { answer_id: reply1.id }),
    row(asked2, question2, { answer_id: reply2.id }),
    row(asked3, question3, { answer_id: reply3.id }),
  );
  fx.mentions.sort((a, b) => b.created_at.localeCompare(a.created_at));
})();

/** A thread of another mock (spec 16's block threads, mock/reports.ts): a person's comment and, when `answer` is
 * given, the agent's answer with the finished trace of its plan. Its comments go into `fx.comments`. */
export function seedThread(on: Pick<Comment, "target_type" | "target_id" | "project" | "run_slug">, asker: string, body: string, at: string, answer?: { handle: string; body: string; plan: Plan[] }): Comment[] {
  const asked = comment({ ...on, author: user(asker), body, created_at: at });
  fx.comments.push(asked);
  if (!answer) return [asked];
  const state = mention(asked, answer.handle, { status: "answered", created_at: at });
  const started = Date.parse(at) + 3000;
  const reply = comment({ ...on, author: fx.agentAuthor(agentNamed(answer.handle)), parent_id: asked.id, via: "Claude Code", body: answer.body, created_at: new Date(started + answer.plan.length * 7000).toISOString() });
  Object.assign(state, { answer_id: reply.id, finished_at: reply.created_at });
  steps.set(state.id, finished(state.id, answer.plan, new Date(started).toISOString(), 7));
  fx.comments.push(reply);
  return [asked, reply];
}

// ---------------------------------------------------------------- targets, labels, the veil

function studyName(slug: string): string {
  return studies.find((s) => s.slug === slug)?.name ?? slug;
}

/** Spec 17's `has_seen`, as the studies mock keeps it: blind review never started, every claim answered, or a
 * reveal (`?mock_seen=1`, or a Show button), so one rule decides the veil in the mock. A study the studies mock
 * does not keep was never reviewed blind, so it shows. */
function seen(slug: string): boolean {
  return studySeen(slug) ?? true;
}

/** The study a thread is on: a study's, a claim's, or a block's of a study's document (`study:{slug}:{path}#…`). */
function studyOf(t: ThreadRef): string | null {
  if (t.target_type === "block") return t.target_id.startsWith("study:") ? t.target_id.slice(6).split(/[#:]/)[0]! : null;
  return t.target_type === "study" ? t.target_id : t.target_type === "claim" ? t.target_id.split(":")[0]! : null;
}

/** Spec 15 §4.12: while the viewer reviews the study blind, a study's own thread and a block's of its documents, and a
 * claim's until the viewer answered it. */
function veiled(t: ThreadRef): boolean {
  const study = studyOf(t);
  if (!study) return false;
  if (seen(study)) return false;
  if (t.target_type === "study" || t.target_type === "block") return true;
  const idx = Number(t.target_id.split(":")[1]);
  return !studyClaims(study, false)?.items.find((c) => c.idx === idx)?.mine;
}

function askUrl(ask: Ask): string {
  return `${SITE}${ask.context.url}${ask.context.url.includes("?") ? "&" : "?"}panel=ask&ask=${ask.id}`;
}

/** The server's `thread_url` with `panel=threads&thread=<key>` before the fragment. */
function threadUrl(t: ThreadRef): string {
  if (t.target_type === "ask") {
    const ask = asks.find((a) => String(a.id) === t.target_id);
    return ask ? askUrl(ask) : `${SITE}/`;
  }
  const parts = t.target_id.split(":");
  let path = `/samples/${parts[0]}`;
  let fragment = "";
  if (t.target_type === "block") [path, fragment] = blockRoute(t.target_id);
  else if (t.target_type === "run") path = `/runs/${t.target_id}`;
  else if (t.target_type === "study") path = `/studies/${t.target_id}`;
  else if (t.target_type === "claim") [path, fragment] = [`/studies/${parts[0]}?tab=claims`, `#claim-${parts[1]}`];
  else if (t.target_type === "branch" || t.target_type === "message" || t.target_type === "range") {
    path = `${path}?branch=${encodeURIComponent(parts[1]!)}`;
    if (t.target_type !== "branch") fragment = `#msg-${parts[2]}`;
  }
  const panel = new URLSearchParams({ panel: "threads", thread: keyOf(t) }).toString();
  return `${SITE}${path}${path.includes("?") ? "&" : "?"}${panel}${fragment}`;
}

/** A block target id's document key and anchor, split at the last `#` as the server's `rpartition` does (a
 * document's path may hold a `#`). */
export function splitBlockTarget(target_id: string): [string, string] {
  const at = target_id.lastIndexOf("#");
  return at < 0 ? [target_id, ""] : [target_id.slice(0, at), target_id.slice(at + 1)];
}

/** The server's `block_route`: a block's document route and its `#b-{anchor}`. */
function blockRoute(target_id: string): [string, string] {
  const [key, anchor] = splitBlockTarget(target_id);
  const [kind, slug, ...path] = key.split(":");
  if (kind === "page") return [`/pages/${slug}`, `#b-${anchor}`];
  if (kind === "run") return [`/runs/${encodeURIComponent(slug!)}/reports/${path.join(":")}`, `#b-${anchor}`];
  return [`/studies/${encodeURIComponent(slug!)}?tab=writeup`, `#b-${anchor}`];
}

/** The server's `thread_label`. */
function threadLabel(t: ThreadRef): string {
  const parts = t.target_id.split(":");
  switch (t.target_type) {
    case "run":
      return `run ${t.target_id}`;
    case "sample":
      return `sample ${parts[0]}`;
    case "branch":
      return `${parts[1]} of sample ${parts[0]}`;
    case "range": {
      const [low, high] = parts[2]!.split("-");
      return `messages #${low}–${high} on ${parts[1]} of sample ${parts[0]}`;
    }
    case "message":
      return `message #${parts[2]} on ${parts[1]} of sample ${parts[0]}`;
    case "study":
      return `study ${studyName(t.target_id)}`;
    case "claim":
      return `claim ${parts[1]} of ${studyName(parts[0]!)}`;
    case "ask":
      return "a private question";
    case "block": {
      // the server's `block_name`: `{document} · {block kind}`
      const [key, anchor] = splitBlockTarget(t.target_id);
      const [kind, rest, ...path] = key.split(":");
      const file = path.join(":");
      const title = kind === "page" ? `page ${rest}` : kind === "study" && file === "writeup.md" ? "Write-up" : file.split("/").pop();
      return `${title} · ${anchor.split("-")[0] || "block"}`;
    }
  }
}

function anchorOf(t: ThreadRef): ThreadAnchor | null {
  if (t.target_type === "study" || t.target_type === "claim") {
    const [study, idx] = t.target_id.split(":");
    return { study: study!, claim: idx ? Number(idx) : null };
  }
  if (t.target_type === "run" || t.target_type === "ask" || t.target_type === "block") return null;
  const [sample, branch, seqs] = t.target_id.split(":");
  const [from, to] = (seqs ?? "").split("-").map(Number);
  const found = branch && from !== undefined ? fx.mockSample(Number(sample))?.branches.find((b) => b.summary.key === branch) : undefined;
  const message = found ? [...found.channel, ...found.chat].find((m) => m.seq === from) : undefined;
  return {
    sample: Number(sample),
    branch: branch ?? null,
    seq: seqs ? from! : null,
    seq_to: to ?? null,
    author: message?.author ?? null,
    revision: message?.revision ?? null,
  };
}

function projectOf(c: Comment): string | undefined {
  if (c.project) return c.project;
  const study = studyOf(c);
  return study ? studies.find((s) => s.slug === study)?.project : fx.runs.find((r) => r.slug === c.run_slug)?.project;
}

function threadState(t: ThreadRef): ThreadState {
  const key = keyOf(t);
  let state = states.get(key);
  if (!state) {
    state = { target_type: t.target_type, target_id: t.target_id, status: "open", resolved_at: null, resolved_by: null, marks: [] };
    states.set(key, state);
  }
  return state;
}

/** Any comment newer than the resolve reopens the thread ("Reopened by a reply"), an agent's answer too. */
function settle(t: ThreadRef, comments: Comment[]) {
  const state = states.get(keyOf(t));
  if (state?.status !== "resolved") return;
  const reply = comments.find((c) => c.created_at > state.resolved_at!);
  if (reply) mark(t, "reopened", reply.author.kind === "agent" ? reply.author.handle : reply.author.login, reply.created_at, reply.id);
}

// ---------------------------------------------------------------- comments and mention states as spec 15 shapes them

/** A thread's status after any reply newer than its resolve (an agent's answer posted by a tick too). */
function statusOf(t: ThreadRef): ThreadState["status"] {
  settle(t, fx.comments.filter((c) => keyOf(c) === keyOf(t)));
  return states.get(keyOf(t))?.status ?? "open";
}

function readsOf(list: Step[]): MentionReads {
  const seen = new Map<string, Set<string>>();
  let messages = 0;
  const TYPES: Record<string, keyof MentionReads> = { run: "runs", runs: "runs", sample: "samples", samples: "samples", branch: "branches", branches: "branches", message: "messages", study: "studies", claim: "claims", highlights: "highlights", comments: "comments", search: "searches" };
  for (const s of list) {
    if (s.kind !== "read" || !s.target) continue;
    if (s.target.type === "messages") messages += s.target.count ?? 0;
    const type = TYPES[s.target.type];
    if (!type) continue;
    if (!seen.has(type)) seen.set(type, new Set());
    seen.get(type)!.add(s.target.id ?? s.target.label);
  }
  const reads: MentionReads = {};
  for (const [type, ids] of seen) reads[type as keyof MentionReads] = ids.size;
  if (messages) reads.messages = (reads.messages ?? 0) + messages;
  return reads;
}

const sum = (list: Step[], field: "input_tokens" | "output_tokens") => (list.some((s) => s[field] !== null) ? list.reduce((n, s) => n + (s[field] ?? 0), 0) : null);

function allStates(): { state: MentionState; comment: Comment }[] {
  return [...fx.comments, ...askComments].flatMap((comment) => (comment.mention_states ?? []).map((state) => ({ state, comment })));
}

function shapeState(state: MentionState, c: Comment): MentionState {
  const list = steps.get(state.id) ?? [];
  const open = OPEN.includes(state.status);
  const agent = agentNamed(state.handle);
  const newer = allStates().some(({ state: s }) => s.again_of === state.id && OPEN.includes(s.status));
  return {
    ...state,
    step: list.find((s) => s.status === "running") ?? list[list.length - 1] ?? null,
    steps: list.length,
    reads: readsOf(list),
    started_at: list[0]?.started_at ?? (state.status === "pending" ? null : state.created_at),
    finished_at: state.finished_at ?? null,
    input_tokens: state.input_tokens ?? sum(list, "input_tokens"),
    output_tokens: state.output_tokens ?? sum(list, "output_tokens"),
    attempts: state.attempts ?? (state.status === "pending" ? 0 : 1),
    stopped_by: state.stopped_by ?? null,
    again_of: state.again_of ?? null,
    private: c.target_type === "ask",
    can_stop: open,
    can_again: !open && !state.deleted && !agent.disabled_at && !newer,
  };
}

function turnOf(c: Comment): CommentTurn | null {
  const found = allStates().find(({ state }) => state.answer_id === c.id);
  if (!found) return null;
  const s = shapeState(found.state, found.comment);
  return { mention_id: s.id, started_at: s.started_at ?? null, finished_at: s.finished_at ?? null, steps: s.steps ?? 0, reads: s.reads ?? {}, input_tokens: s.input_tokens ?? null, output_tokens: s.output_tokens ?? null, attempts: s.attempts ?? 1 };
}

function shape(c: Comment): Comment {
  return {
    ...c,
    study_slug: studyOf(c),
    thread_status: statusOf(c),
    turn: c.author.kind === "agent" ? turnOf(c) : null,
    mention_states: c.mention_states?.map((s) => shapeState(s, c)),
  };
}

// ---------------------------------------------------------------- GET /api/threads

const PLACE: Record<ThreadTargetType, number> = { run: 0, sample: 1, branch: 2, message: 3, range: 3, study: 4, claim: 5, block: 6, ask: 7 };

function summarise(t: ThreadRef, comments: Comment[]): ThreadSummary {
  const sorted = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  const first = sorted[0]!;
  const state = states.get(keyOf(t));
  const login = (a: CommentAuthor) => (a.kind === "agent" ? `@${a.handle}` : a.login);
  const participants: CommentAuthor[] = [];
  for (const c of [...sorted].reverse()) if (!participants.some((p) => login(p) === login(c.author))) participants.push(c.author);
  const mine = sorted.filter((c) => c.author.kind !== "agent" && c.author.login === fx.ME.login).pop();
  const mentioning = sorted.filter((c) => c.mentions?.some((m) => m.kind === "user" && m.handle.toLowerCase() === fx.ME.login)).pop();
  const live = sorted.flatMap((c) => (c.mention_states ?? []).filter((s) => OPEN.includes(s.status)).map((s) => ({ mention_id: s.id, handle: s.handle, display_name: s.display_name, status: s.status })));
  const times = [...sorted.map((c) => c.created_at), ...(state?.marks.map((m) => m.at) ?? [])].sort();
  const anchor = anchorOf(t);
  return {
    target_type: t.target_type,
    target_id: t.target_id,
    url: threadUrl(t),
    label: threadLabel(t),
    project: projectOf(first) ?? MAIN,
    run_slug: first.run_slug,
    sample_id: anchor && "sample" in anchor ? anchor.sample : null,
    study_slug: studyOf(t),
    anchor,
    status: state?.status ?? "open",
    resolved_at: state?.resolved_at ?? null,
    resolved_by: state?.resolved_by ?? null,
    comments: sorted.length,
    first: { id: first.id, author: first.author, body: first.body.slice(0, 280), created_at: first.created_at },
    last_at: times[times.length - 1]!,
    participants: participants.slice(0, 5),
    live,
    mentions_me: Boolean(mentioning && (!mine || mentioning.created_at > mine.created_at)),
    block: null,
  };
}

function seqOf(t: ThreadSummary): number {
  return t.anchor && "seq" in t.anchor ? (t.anchor.seq ?? -1) : t.anchor && "claim" in t.anchor ? (t.anchor.claim ?? -1) : -1;
}

/** Page scopes: an open mention first, then those that mention the viewer, then by place, then newest. */
function byPlace(a: ThreadSummary, b: ThreadSummary): number {
  return (
    Number(b.live.length > 0) - Number(a.live.length > 0) ||
    Number(b.mentions_me) - Number(a.mentions_me) ||
    PLACE[a.target_type] - PLACE[b.target_type] ||
    (a.target_type === "branch" ? a.target_id.localeCompare(b.target_id) : seqOf(a) - seqOf(b)) ||
    b.last_at.localeCompare(a.last_at) ||
    keyOf(a).localeCompare(keyOf(b))
  );
}

const SCOPES = ["project", "run", "sample", "study", "doc", "target_type"] as const;

function inScope(scope: (typeof SCOPES)[number], value: string, q: URLSearchParams): (t: ThreadRef, c: Comment) => boolean {
  switch (scope) {
    case "project":
      if (!fx.projects.some((p) => p.slug === value && !p.deleted)) notFound("project");
      return (_t, c) => projectOf(c) === value;
    case "run":
      if (!fx.runDetail(value)) notFound("run");
      return (_t, c) => c.run_slug === value;
    case "sample":
      if (!fx.mockSample(Number(value))) notFound("sample");
      return (t) => (t.target_type === "sample" ? t.target_id === value : t.target_type !== "run" && t.target_id.startsWith(`${value}:`) && ["branch", "message", "range"].includes(t.target_type));
    case "study":
      if (!studies.some((s) => s.slug === value)) notFound("study");
      return (t) => studyOf(t) === value;
    case "doc":
      return (t) => t.target_type === "block" && t.target_id.startsWith(`${value}#`);
    case "target_type": {
      const target = { target_type: value as ThreadTargetType, target_id: q.get("target_id") ?? "" };
      if (veiled(target)) notFound("thread");
      return (t) => keyOf(t) === keyOf(target);
    }
  }
}

function listThreads(q: URLSearchParams) {
  const given = SCOPES.filter((s) => q.get(s));
  if (given.length !== 1) fail(400, "give exactly one scope: project, run, sample, study, doc, or target_type and target_id");
  const scope = given[0]!;
  const keep = inScope(scope, q.get(scope)!, q);
  const status = q.get("status") ?? "open";
  if (!["open", "resolved", "all"].includes(status)) fail(422, "status: one of open, resolved, all");
  tick();
  const groups = new Map<string, Comment[]>();
  for (const c of fx.comments) {
    if (!keep(c, c) || veiled(c)) continue;
    groups.set(keyOf(c), [...(groups.get(keyOf(c)) ?? []), c]);
  }
  const all = [...groups.values()].map((comments) => {
    settle(comments[0]!, comments);
    return summarise(comments[0]!, comments);
  });
  const counts = { open: all.filter((t) => t.status === "open").length, resolved: all.filter((t) => t.status === "resolved").length };
  const items = all.filter((t) => status === "all" || t.status === status);
  if (scope === "project") {
    items.sort((a, b) => b.last_at.localeCompare(a.last_at) || keyOf(a).localeCompare(keyOf(b)));
    const offset = Number(q.get("offset") ?? 0);
    const limit = Math.min(100, Math.max(1, Number(q.get("limit") ?? 50)));
    return { items: items.slice(offset, offset + limit), total: items.length, counts, truncated: false };
  }
  const newest = [...items].sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 500);
  return { items: newest.sort(byPlace), total: items.length, counts, truncated: items.length > 500 };
}

function changeThread(body: unknown, action: "resolved" | "reopened"): ThreadState {
  const t = body as ThreadRef;
  if (!t?.target_type || !t.target_id || t.target_type === "ask" || veiled(t)) notFound("thread");
  const comments = fx.comments.filter((c) => keyOf(c) === keyOf(t));
  settle(t, comments);
  const state = threadState(t);
  if (action === "resolved" && !comments.length) fail(422, "nothing to resolve");
  if ((action === "resolved") !== (state.status === "resolved")) mark(t, action, fx.ME.login, now());
  return state;
}

// ---------------------------------------------------------------- mentions: steps, stop, ask again

function stateById(id: string): { state: MentionState; comment: Comment } {
  return allStates().find(({ state }) => state.id === Number(id)) ?? notFound("mention");
}

/** A mention the viewer may follow (its steps, stream, Stop and Ask again): 404 on a veiled thread and in a held ask. */
function shownState(id: string): { state: MentionState; comment: Comment } {
  const found = stateById(id);
  if (veiled(found.comment) || inHeldAsk(found.comment)) notFound("mention");
  return found;
}

function stop(id: string): MentionState {
  const { state, comment } = shownState(id);
  if (!OPEN.includes(state.status)) fail(409, `the mention is ${state.status} already`);
  const at = now();
  streamOf(state);
  Object.assign(state, { status: "stopped", stopped_by: { login: fx.ME.login }, finished_at: at, note: `stopped by ${fx.ME.login}`, progress: null });
  for (const s of steps.get(state.id) ?? []) {
    if (s.status !== "running") continue;
    Object.assign(s, { status: "stopped", finished_at: at });
    emitStep(state.id, s);
  }
  syncRow(state, { stopped_by: { login: fx.ME.login } });
  emitStatus(state);
  return shapeState(state, comment);
}

function again(id: string): MentionState {
  const { state, comment } = shownState(id);
  if (OPEN.includes(state.status) || allStates().some(({ state: s }) => s.again_of === state.id && OPEN.includes(s.status))) fail(409, "the mention is still open");
  const agent = agentNamed(state.handle);
  if (agent.disabled_at) fail(422, `@${state.handle} is switched off`);
  const fresh: MentionState = { id: nextMention++, handle: state.handle, display_name: state.display_name, status: "pending", progress: null, progress_at: null, note: null, answer_id: null, created_at: now(), again_of: state.id };
  comment.mention_states = [...(comment.mention_states ?? []), fresh];
  if (!agent.can_mention) {
    // as the server: asking again counts as whoever asks, and it does not wake for them
    const who = agent.settings.who_can_mention === "owner" ? "its owner" : "its owner and listed people";
    Object.assign(fresh, { status: "expired", note: `not woken: @${agent.handle} answers only ${who} (${agent.owner?.login} can change that)`, finished_at: now() });
    fx.mentions.unshift(row(fresh, comment, { private: comment.target_type === "ask" }));
    return shapeState(fresh, comment);
  }
  fx.mentions.unshift(row(fresh, comment, { private: comment.target_type === "ask" }));
  script(fresh, comment, MOCK_PLAN, MOCK_ANSWER);
  return shapeState(fresh, comment);
}

// ---------------------------------------------------------------- asks

const CONTEXTS: AskContextType[] = ["project", "run", "sample", "branch", "message", "range", "study", "claim", "block"];
const SECRET = /gh[pousr]_[A-Za-z0-9]{36}|sk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{20,}|cos[a]?_[a-z0-9]{8}_[a-z0-9]{32}/;

function contextLabel(type: AskContextType, id: string): string {
  const parts = id.split(":");
  switch (type) {
    case "project":
      return "this project";
    case "run":
      return fx.runs.find((r) => r.slug === id)?.name ?? id;
    case "sample": {
      const s = fx.mockSample(Number(id))?.detail;
      return s ? `${s.scenario} / ${s.condition} / epoch ${s.epoch}` : `sample ${id}`;
    }
    case "branch":
      return parts[1] ?? id;
    case "message":
      return `#${parts[2]}`;
    case "range":
      return `#${(parts[2] ?? "").replace("-", "–")}`;
    case "study":
      return studyName(id);
    case "claim":
      return `claim ${parts[1]}`;
    case "block":
      return id;
  }
}

function newAsk(handle: string, type: AskContextType, id: string, url: string, at: string): Ask {
  const agent = agentNamed(handle);
  const ask: Ask = {
    id: nextAsk++,
    project: MAIN,
    agent: { handle, display_name: agent.display_name, avatar_url: agent.avatar_url, runner: agent.runner, owner: agent.owner?.login ?? null },
    context: { type, id, url, label: contextLabel(type, id) },
    created_at: at,
    updated_at: at,
    moved: null,
  };
  asks.unshift(ask);
  return ask;
}

function askById(id: string): Ask {
  return asks.find((a) => a.id === Number(id)) ?? notFound("ask");
}

function commentsOfAsk(ask: Ask): Comment[] {
  const own = (c: Comment) => askOf.get(c.id) === ask.id;
  return [...askComments.filter(own), ...fx.comments.filter(own)].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
}

function conversation(ask: Ask) {
  tick();
  return { ask, comments: commentsOfAsk(ask).map(shape) };
}

function askOpen(ask: Ask): boolean {
  return commentsOfAsk(ask).some((c) => (c.mention_states ?? []).some((s) => OPEN.includes(s.status)));
}

const VEILED = "shown after you see the study";

/** The server's 409 for an ask about a study the viewer reviews blind: `reason` beside `detail`. */
function refuseVeiled(): never {
  throw new ApiError(409, VEILED, { detail: VEILED, reason: "veiled" });
}

/** The study an ask's context is about: a study's, a claim's, or a block's of a study's document. */
function studyOfContext(type: AskContextType, id: string): string | null {
  return type === "study" ? id : type === "claim" ? id.split(":")[0]! : type === "block" && id.startsWith("study:") ? id.slice(6).split(/[#:]/)[0]! : null;
}

function refuseVeiledContext(type: AskContextType, id: string) {
  const study = studyOfContext(type, id);
  if (study && !seen(study)) refuseVeiled();
}

/** Spec 15 §4.12: an ask held from its asker, about a study they review blind or moved into a thread veiled for them. */
function askHeld(ask: Ask): boolean {
  const study = studyOfContext(ask.context.type, ask.context.id);
  if (study && !seen(study)) return true;
  return ask.moved ? veiled(ask.moved) : false;
}

/** A comment of an ask held from the viewer (not moved: a moved one is in its thread). */
function inHeldAsk(c: Comment): boolean {
  if (c.target_type !== "ask") return false;
  const ask = asks.find((a) => a.id === askOf.get(c.id));
  return ask ? askHeld(ask) : false;
}

/** Whether a notification's comment (by its target) may not be read now (spec 15 §4.12): it is in a thread veiled for
 * the viewer or in an ask held from them, so its notification is sent without its text. */
export function heldTarget(t: ThreadRef): boolean {
  if (t.target_type !== "ask") return veiled(t);
  const ask = asks.find((a) => String(a.id) === t.target_id);
  return ask ? askHeld(ask) : false;
}

/** The viewer's ask to read: 409 while it is held from them. */
function shownAsk(id: string): Ask {
  const ask = askById(id);
  if (askHeld(ask)) refuseVeiled();
  return ask;
}

function question(ask: Ask, body: string): Comment {
  const text = body.trim();
  if (!text || text.length > 20_000) fail(422, "body: 1 to 20,000 characters");
  if (SECRET.test(text)) fail(422, "body: it looks like it contains a secret");
  const c = comment({ author: user(fx.ME.login), target_type: "ask", target_id: String(ask.id), body: text, created_at: now() });
  askOf.set(c.id, ask.id);
  const state = mention(c, ask.agent.handle, { private: true });
  askComments.push(c);
  fx.mentions.unshift(row(state, c, { private: true }));
  script(state, c, MOCK_PLAN, MOCK_ANSWER);
  ask.updated_at = c.created_at;
  return c;
}

function createAsk(body: AskCreate) {
  if (!fx.projects.some((p) => p.slug === body.project && !p.deleted)) notFound("project");
  const agent = fx.agents.find((a) => a.project === body.project && a.handle === body.agent?.replace(/^@/, ""));
  if (!agent) fail(422, `@${body.agent} is not an agent of this project`);
  if (agent.disabled_at) fail(422, `@${agent.handle} is switched off`);
  if (!agent.can_mention) fail(422, `agent: @${agent.handle} answers only the people its owner (${agent.owner?.login}) chose`);
  if (!CONTEXTS.includes(body.context_type)) fail(422, `context_type: one of ${CONTEXTS.join(", ")}`);
  const url = body.context_url ?? "";
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("\\") || url.length > 500) fail(422, "context_url: an in-app path");
  if (SECRET.test(url)) fail(422, "context_url: it looks like it contains a secret");
  refuseVeiledContext(body.context_type, body.context_id);
  const ask = newAsk(agent.handle, body.context_type, body.context_id, url, now());
  question(ask, body.body ?? "");
  return conversation(ask);
}

function followUp(id: string, body: unknown) {
  const ask = askById(id);
  if (ask.moved) fail(409, "this conversation is in a thread now");
  if (askOpen(ask)) fail(409, "wait for the answer, or stop it");
  refuseVeiledContext(ask.context.type, ask.context.id);
  if (ask.agent.deleted) fail(422, `agent: @${ask.agent.handle} was deleted`);
  return shape(question(ask, (body as { body?: string })?.body ?? ""));
}

function moveAsk(id: string, body: unknown) {
  const ask = askById(id);
  const target = body as ThreadRef;
  if (ask.moved) fail(409, "this conversation is in a thread now");
  if (askOpen(ask)) fail(409, "wait for the answer, or stop it");
  if (askHeld(ask)) refuseVeiled();
  if (!target?.target_type || target.target_type === "ask" || target.target_type === "block" || !target.target_id || veiled(target)) notFound("thread");
  const run_slug = target.target_type === "run" ? target.target_id : studyOf(target) ? null : (fx.mockSample(Number(target.target_id.split(":")[0]))?.detail.run_slug ?? null);
  const study = studyOf(target);
  if (target.target_type === "run" ? !fx.runDetail(target.target_id) : study ? !studies.some((s) => s.slug === study && s.project === ask.project) : !run_slug) notFound("thread");
  const moved = commentsOfAsk(ask);
  for (const c of moved) {
    Object.assign(c, { target_type: target.target_type, target_id: target.target_id, run_slug });
    askComments.splice(askComments.indexOf(c), 1);
    fx.comments.push(c);
    for (const s of c.mention_states ?? []) {
      s.private = false;
      syncRow(s, { private: false, thread: { target_type: target.target_type, target_id: target.target_id, url: threadUrl(target) } });
    }
  }
  const state = states.get(keyOf(target));
  if (state?.status === "resolved" && moved[0]) mark(target, "reopened", fx.ME.login, now(), moved[0].id);
  const url = threadUrl(target);
  ask.moved = { target_type: target.target_type, target_id: target.target_id, url, at: now() };
  ask.updated_at = ask.moved.at;
  return { thread: { target_type: target.target_type, target_id: target.target_id, url } };
}

function deleteAsk(id: string) {
  const ask = askById(id);
  if (ask.moved) fail(409, "this conversation is in a thread now");
  for (const c of commentsOfAsk(ask)) {
    for (const s of c.mention_states ?? []) {
      if (OPEN.includes(s.status)) s.status = "stopped";
      steps.delete(s.id);
      const at = fx.mentions.findIndex((m) => m.id === s.id);
      if (at >= 0) fx.mentions.splice(at, 1);
    }
    askComments.splice(askComments.indexOf(c), 1);
    askOf.delete(c.id);
  }
  asks.splice(asks.indexOf(ask), 1);
}

function askSummary(ask: Ask): AskSummary {
  const first = commentsOfAsk(ask)[0];
  return { ...ask, first: { body: (first?.body ?? "").slice(0, 140), created_at: first?.created_at ?? ask.created_at }, open: askOpen(ask) };
}

// ---------------------------------------------------------------- agents: activity, now, last answer

function threadLink(c: Comment) {
  return { target_type: c.target_type, target_id: c.target_id, url: threadUrl(c), label: threadLabel(c) };
}

/** `Agent.now` shows no thread or step of a veiled thread or a held ask. */
function hiddenNow(c: Comment): boolean {
  return veiled(c) || inHeldAsk(c);
}

function withActivity(agent: ProjectAgent): ProjectAgent {
  // the mentions name MAIN's agents: matched by handle and project, since the API hands out copies
  const own = allStates().filter(({ state }) => state.handle === agent.handle && agentNamed(state.handle).project === agent.project);
  const open = own.filter(({ state }) => AT_WORK.includes(state.status)).sort((a, b) => b.state.created_at.localeCompare(a.state.created_at))[0];
  const activity = agent.disabled_at ? "off" : agent.runner === "hosted" && !agent.key ? "needs_key" : open ? "working" : agent.status === "online" ? "ready" : "away";
  const shaped = open ? shapeState(open.state, open.comment) : null;
  const answers = own
    .filter(({ state, comment }) => state.status === "answered" && comment.target_type !== "ask" && !veiled(comment))
    .map(({ state, comment }) => ({ reply: fx.comments.find((c) => c.id === state.answer_id), comment }))
    .filter((a): a is { reply: Comment; comment: Comment } => Boolean(a.reply))
    .sort((a, b) => b.reply.created_at.localeCompare(a.reply.created_at));
  const replies = fx.comments.filter((c) => c.author.kind === "agent" && c.author.handle === agent.handle).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    ...agent,
    activity,
    now:
      open && shaped
        ? { mention_id: shaped.id, private: Boolean(shaped.private), thread: hiddenNow(open.comment) ? null : threadLink(open.comment), step: hiddenNow(open.comment) ? null : (shaped.step ?? null), since: shaped.started_at ?? shaped.created_at }
        : null,
    last_answer: answers[0] ? { comment_id: answers[0].reply.id, at: answers[0].reply.created_at, thread: threadLink(answers[0].comment) } : null,
    via: replies[0]?.via ?? null,
  };
}

function shapeRow(r: MentionRow): MentionRow {
  const found = allStates().find(({ state }) => state.id === r.id);
  const shaped = found ? shapeState(found.state, found.comment) : null;
  const hidden = found ? veiled(found.comment) : false;
  // a held ask's row reads as someone else's private question: no author, no text, no link, nor who stopped it
  const held = found ? inHeldAsk(found.comment) : false;
  return {
    ...r,
    private: r.private ?? Boolean(shaped?.private),
    hidden,
    comment: held ? { ...r.comment, author: null, body: null } : hidden ? { ...r.comment, body: null } : r.comment,
    thread: held ? { target_type: "ask", target_id: null, url: null } : hidden ? { ...r.thread, url: "" } : r.thread,
    reads: shaped?.reads ?? {},
    steps: shaped?.steps ?? 0,
    input_tokens: shaped?.input_tokens ?? null,
    output_tokens: shaped?.output_tokens ?? null,
    stopped_by: held ? null : (shaped?.stopped_by ?? null),
  };
}

// ---------------------------------------------------------------- the live stream

const KINDS = ["thread", "mention", "project", "ask"];

function liveRead(kind: string, key: string, q: URLSearchParams) {
  if (!KINDS.includes(kind)) notFound("stream");
  const after = Number(q.get("after") ?? 0);
  let stream: { at: string; data: unknown }[] = [];
  if (kind === "mention") {
    const { state, comment } = stateById(key);
    if (veiled(comment) || inHeldAsk(comment)) notFound("stream");
    stream = streamOf(state);
    tick();
  } else if (kind === "ask") {
    if (askHeld(askById(key))) notFound("stream");
  }
  else if (kind === "thread") {
    const [target_type, ...rest] = key.split(":");
    if (veiled({ target_type: target_type as ThreadTargetType, target_id: rest.join(":") })) notFound("stream");
  }
  const events = stream.map((e, i) => ({ seq: i + 1, at: e.at, data: e.data }));
  const limit = Math.min(500, Math.max(1, Number(q.get("limit") ?? 200)));
  return { stream: { kind, key, seq: events.length }, events: events.filter((e) => e.seq > after).slice(0, limit), reset: false };
}

// ---------------------------------------------------------------- share links (spec 18 §6.4)

/** `threads` of `GET /api/shared/{token}/comments`: one state per thread of the link's comments. */
export function sharedThreads(items: ThreadRef[]): SharedComments["threads"] {
  const keys = [...new Set(items.map(keyOf))];
  return keys.map((key) => {
    const t = items.find((c) => keyOf(c) === key)!;
    const status = statusOf(t);
    return { target_type: t.target_type, target_id: t.target_id, status, resolved_at: status === "resolved" ? (states.get(key)?.resolved_at ?? null) : null };
  });
}

// ---------------------------------------------------------------- routes

/** Spec 15's routes, given the routes they answer ahead of (`base`), whose answers some of them extend. */
export function threadRoutes(base: Route[]): Route[] {
  const call = (method: string, path: string, q: URLSearchParams, body?: unknown) => {
    for (const [verbs, pattern, handler] of base) {
      const match = verbs.split("|").includes(method) ? path.match(pattern) : null;
      if (match) return handler(match, q, body);
    }
    return notFound("route");
  };
  return [
    ["GET", /^\/api\/threads$/, (_m, q) => listThreads(q)],
    ["POST", /^\/api\/threads\/resolve$/, (_m, _q, body) => changeThread(body, "resolved")],
    ["POST", /^\/api\/threads\/reopen$/, (_m, _q, body) => changeThread(body, "reopened")],
    [
      "GET",
      /^\/api\/comments$/,
      (_m, q) => {
        if (q.get("target_type") === "ask") fail(422, "post in an ask with POST /api/asks/{id}/messages");
        tick();
        const study = q.get("study");
        if (study) return { items: fx.comments.filter((c) => studyOf(c) === study && !veiled(c)).map(shape) };
        const target = q.get("target_type");
        if (target && veiled({ target_type: target as ThreadTargetType, target_id: q.get("target_id") ?? "" })) notFound("thread");
        const answer = call("GET", "/api/comments", q) as { items: Comment[] };
        return { items: answer.items.filter((c) => !veiled(c)).map(shape) };
      },
    ],
    [
      "POST",
      /^\/api\/comments$/,
      (_m, q, body) => {
        const posted = body as ThreadRef;
        if (posted?.target_type === "ask") fail(422, "post in an ask with POST /api/asks/{id}/messages");
        if (veiled(posted)) notFound("thread");
        const c = call("POST", "/api/comments", q, body) as Comment;
        const study = studyOf(c);
        if (study) Object.assign(c, { project: studies.find((s) => s.slug === study)?.project ?? MAIN, run_slug: null });
        settle(c, [c]);
        return shape(c);
      },
    ],
    ["GET", /^\/api\/mentions\/(\d+)\/steps$/, (m) => {
      const { state, comment } = shownState(m[1]!);
      tick();
      return { mention: shapeState(state, comment), items: steps.get(state.id) ?? [] };
    }],
    ["POST", /^\/api\/mentions\/(\d+)\/stop$/, (m) => stop(m[1]!)],
    ["POST", /^\/api\/mentions\/(\d+)\/again$/, (m) => again(m[1]!)],
    [
      "GET",
      /^\/api\/asks$/,
      (_m, q) => {
        const project = q.get("project") ?? fail(422, "project: field required");
        const type = q.get("context_type");
        const id = q.get("context_id");
        const own = asks.filter((a) => a.project === project && (!type || a.context.type === type) && (!id || a.context.id === id) && !askHeld(a));
        return { items: own.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, type ? 50 : undefined).map(askSummary) };
      },
    ],
    ["POST", /^\/api\/asks$/, (_m, _q, body) => createAsk(body as AskCreate)],
    ["GET", /^\/api\/asks\/(\d+)$/, (m) => conversation(shownAsk(m[1]!))],
    ["POST", /^\/api\/asks\/(\d+)\/messages$/, (m, _q, body) => followUp(m[1]!, body)],
    ["POST", /^\/api\/asks\/(\d+)\/move$/, (m, _q, body) => moveAsk(m[1]!, body)],
    ["DELETE", /^\/api\/asks\/(\d+)$/, (m) => deleteAsk(m[1]!)],
    ["GET", /^\/api\/live$/, () => fail(503, "live updates are off")],
    ["GET", /^\/api\/live\/([^/]+)\/([^/]+)$/, (m, q) => liveRead(decodeURIComponent(m[1]!), decodeURIComponent(m[2]!), q)],
    [
      "GET",
      /^\/api\/projects\/([^/]+)\/agents$/,
      (m, q) => {
        tick();
        const answer = call("GET", `/api/projects/${m[1]}/agents`, q) as { items: ProjectAgent[] };
        return { items: answer.items.map(withActivity) };
      },
    ],
    ["GET", /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/, (m, q) => withActivity(call("GET", `/api/projects/${m[1]}/agents/${m[2]}`, q) as ProjectAgent)],
    [
      "POST",
      /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/delete$/,
      (m, q) => {
        const slug = decodeURIComponent(m[1]!);
        const handle = decodeURIComponent(m[2]!).replace(/^@/, "");
        const agent = fx.agents.find((a) => a.project === slug && a.handle === handle);
        const answer = call("POST", `/api/projects/${m[1]}/agents/${m[2]}/delete`, q);
        if (!agent) return answer;
        gone.push({ ...agent, disabled_at: agent.disabled_at ?? now(), status: "disabled" });
        // what it wrote and its private conversations stay, and say so; its open turns end
        for (const c of [...fx.comments, ...askComments]) if (c.project === slug && c.author.kind === "agent" && c.author.handle === handle) Object.assign(c.author, { disabled: true, deleted: true });
        for (const { state, comment } of allStates()) {
          if (comment.project !== slug || state.handle !== handle) continue;
          Object.assign(state, { deleted: true }, OPEN.includes(state.status) ? { status: "expired", note: `@${handle} was deleted`, progress: null } : {});
        }
        for (const ask of asks) if (ask.project === slug && ask.agent.handle === handle) ask.agent.deleted = true;
        return answer;
      },
    ],
    [
      "GET",
      /^\/api\/projects\/([^/]+)\/mentions$/,
      (m, q) => {
        const answer = call("GET", `/api/projects/${m[1]}/mentions`, q) as { items: MentionRow[]; total: number };
        return { ...answer, items: answer.items.map(shapeRow) };
      },
    ],
    [
      "GET",
      /^\/api\/projects\/([^/]+)\/shell$/,
      (m, q) => {
        const shell = call("GET", `/api/projects/${m[1]}/shell`, q) as ShellData;
        const project = decodeURIComponent(m[1]!);
        const agents = shell.agents.map((a) => {
          const agent = fx.agents.find((x) => x.project === project && x.handle === a.handle);
          return { ...a, activity: agent ? (withActivity(agent).activity ?? null) : a.activity };
        });
        return { ...shell, agents };
      },
    ],
  ];
}
