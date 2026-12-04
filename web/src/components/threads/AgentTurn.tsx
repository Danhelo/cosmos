import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Comment, type CommentAuthor, type MentionState, type MentionStreamEvent, type Step } from "../../api";
import { useMe } from "../../hooks";
import { compactCount, turnSatellite, turnWhere } from "../../lib/agents";
import { formatDate, timeAgo } from "../../lib/format";
import type { LiveSignal } from "../../lib/liveStream";
import { useStream } from "../../lib/liveStream";
import { parseMarkdown, type Block, type Citation, type Inline } from "../../lib/markdown";
import { canChangeComment, OPEN_MENTION, turnLine } from "../../lib/threads";
import { tokenTotal } from "../../lib/trace";
import { Avatar, Markdown, Satellite, type MenuEntry } from "../ui";
import { CommentMore, Fold, useCommentActions } from "./CommentItem";
import { Trace } from "./Trace";
import { useProjectAgents } from "./store";

type AgentAuthor = Extract<CommentAuthor, { kind: "agent" }>;

/** The first message or range an answer cites, for "Save as a highlight". */
export function firstMessageCitation(body: string): Citation | null {
  const walkInline = (nodes: Inline[]): Citation | null => {
    for (const node of nodes) {
      if (node.type === "link" && node.citation && (node.citation.kind === "message" || node.citation.kind === "range")) return node.citation;
      if ("children" in node && Array.isArray(node.children)) {
        const found = walkInline(node.children);
        if (found) return found;
      }
    }
    return null;
  };
  const walk = (blocks: Block[]): Citation | null => {
    for (const b of blocks) {
      const found =
        b.type === "paragraph" || b.type === "heading"
          ? walkInline(b.children)
          : b.type === "list"
            ? b.items.map(walk).find(Boolean) ?? null
            : b.type === "quote"
              ? walk(b.children)
              : b.type === "table"
                ? [...b.head, ...b.rows.flat()].map(walkInline).find(Boolean) ?? null
                : null;
      if (found) return found;
    }
    return null;
  };
  return walk(parseMarkdown(body).children);
}

export interface TurnProps {
  state: MentionState;
  /** The agent's answer, when the thread holds it. */
  answer: Comment | undefined;
  project: string | undefined;
  readOnly?: boolean;
  /** The answer's own link in its thread (Copy link). Only a thread's turn has it, and so the "More" menu: an
   * ask's turn has none (§2.10). */
  link?: string;
  onChanged: () => void;
  /** After the answer is deleted (the thread list's counts move too). */
  onDeleted?: (id: number) => void;
  onCitation?: (c: Citation) => boolean;
  /** "Save as a highlight" for this answer, when the thread or the answer names messages. */
  onHighlight?: (answer: Comment) => void;
  /** "Reply" on a finished answer, in a thread: the reply box, addressed to this agent. */
  onReply?: (handle: string) => void;
}

/**
 * One mention of an agent, from the moment it is woken to its answer (docs/specs/15 §2.6): its head with the
 * satellite (the turn's one live indicator), the state line while there is no answer, the trace, the answer as
 * Markdown with a serif lead, Stop, Ask again and Save as a highlight, and in a thread the answer's "More" menu
 * (Copy link, Delete…) for the agent's owner and admins. While the mention is open it follows the `mention:<id>`
 * stream: steps and the status apply as they arrive. On a share link (`readOnly`) it asks the
 * server nothing: the steps and the stream are members' endpoints, so the trace is its counted label.
 */
export function AgentTurn({ state: given, answer, project, readOnly = false, link, onChanged, onDeleted, onCitation, onHighlight, onReply }: TurnProps) {
  const me = useMe();
  const agents = useProjectAgents(readOnly ? undefined : project);
  const [live, setLive] = useState<Partial<MentionState>>({});
  // what the server said last wins over what the stream said before it
  useEffect(() => setLive({}), [given]);
  const state: MentionState = { ...given, ...live };
  const open = OPEN_MENTION.includes(state.status);

  const [expanded, setExpanded] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [stepsError, setStepsError] = useState<string>();
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const cursor = useRef(0);
  const reloadRef = useRef(onChanged);
  reloadRef.current = onChanged;

  const loadSteps = useCallback(() => {
    api.mentionSteps(given.id).then(
      (r) => {
        setSteps(r.items);
        setStepsError(undefined);
      },
      (e: unknown) => setStepsError(e instanceof Error ? e.message : String(e)),
    );
  }, [given.id]);

  const onSignal = useCallback(
    (signal: LiveSignal) => {
      if (signal.type === "reload") {
        if (steps !== null) loadSteps();
        return;
      }
      api.liveRead("mention", String(given.id), cursor.current).then(
        (read) => {
          if (read.reset) {
            cursor.current = read.stream.seq;
            if (steps !== null) loadSteps();
            reloadRef.current();
            return;
          }
          cursor.current = Math.max(cursor.current, read.stream.seq, ...read.events.map((e) => e.seq));
          let finished = false;
          const next: Partial<MentionState> = {};
          const fresh: Step[] = [];
          for (const event of read.events) {
            const data = event.data as MentionStreamEvent;
            if (data?.type === "step") {
              fresh.push(data.step);
              next.step = data.step;
              next.steps = Math.max(next.steps ?? 0, data.step.idx);
            } else if (data?.type === "status") {
              Object.assign(next, { status: data.status, note: data.note, stopped_by: data.stopped_by, finished_at: data.finished_at, input_tokens: data.input_tokens, output_tokens: data.output_tokens });
              if (!OPEN_MENTION.includes(data.status)) finished = true;
            }
          }
          setLive((before) => ({ ...before, ...next, steps: Math.max(before.steps ?? given.steps ?? 0, next.steps ?? 0) || undefined, ...(finished ? { can_stop: false } : {}) }));
          if (fresh.length) {
            setSteps((list) => {
              if (list === null) return list;
              const out = [...list];
              const added = new Set<string>();
              for (const step of fresh) {
                const at = out.findIndex((s) => s.key === step.key);
                if (at >= 0) out[at] = step;
                else {
                  out.push(step);
                  added.add(step.key);
                }
              }
              if (added.size) setArrived((before) => new Set([...before, ...added]));
              return out.sort((a, b) => a.idx - b.idx);
            });
          }
          if (finished) reloadRef.current();
        },
        () => undefined,
      );
    },
    [given.id, given.steps, loadSteps, steps],
  );
  useStream(open && !readOnly ? `mention:${given.id}` : null, onSignal);

  const toggle = () => {
    if (!expanded && steps === null) loadSteps();
    setExpanded(!expanded);
  };

  const act = async (run: () => Promise<MentionState | void>) => {
    setBusy(true);
    setError(undefined);
    try {
      const out = await run();
      if (out) setLive((before) => ({ ...before, ...out }));
      reloadRef.current();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const author: AgentAuthor | undefined = answer?.author.kind === "agent" ? answer.author : undefined;
  // a deleted agent's handle may name another agent now: the project's list says nothing of this turn's
  const agent = state.deleted ? undefined : agents?.find((a) => a.handle === state.handle);
  const name = author?.display_name || agent?.display_name || state.display_name || state.handle;
  const where = author
    ? turnWhere(author, answer?.via, me?.login)
    : agent
      ? turnWhere({ runner: agent.runner, owner: agent.owner?.login ?? null, model_label: agent.model_label }, agent.via, me?.login)
      : state.deleted
        ? "deleted"
        : null;
  const at = answer?.created_at ?? state.created_at;
  const line = state.status === "answered" ? null : turnLine(state);
  const stepCount = Math.max(state.steps ?? 0, answer?.turn?.steps ?? 0, steps?.length ?? 0);
  const facts = answer?.turn
    ? { ...answer.turn, steps: stepCount }
    : { steps: stepCount, reads: state.reads, started_at: state.started_at, finished_at: state.finished_at, input_tokens: state.input_tokens, output_tokens: state.output_tokens, attempts: state.attempts };
  const tokens = tokenTotal(facts.input_tokens, facts.output_tokens);
  const deleted = state.status === "answered" && state.answer_id !== null && !answer;
  const canHighlight = !readOnly && !!answer && !!onHighlight;
  const actions = useCommentActions({ id: answer?.id ?? 0 }, onChanged, onDeleted);
  // only those who may delete the answer get its menu, in a thread: the agent's owner and admins
  const more: MenuEntry[] = answer && link && !readOnly && canChangeComment(me, answer, project) ? [{ label: "Copy link", icon: "link", onSelect: () => void actions.copy(link) }, actions.deleteEntry] : [];

  return (
    <article className="agent-turn" aria-label={`${name}'s turn`} data-status={state.status}>
      <div className="agent-turn-head">
        {readOnly ? null : (
          <Satellite state={turnSatellite(state.status)} avatarSize={20}>
            <Avatar kind="agent" handle={state.handle} name={name} src={author?.avatar_url ?? agent?.avatar_url} />
          </Satellite>
        )}
        <span className="agent-turn-who">
          <strong className="agent-turn-name" title={`@${state.handle}`}>
            {name}
          </strong>
          <span className="badge-agent">agent</span>
        </span>
        <span className="agent-turn-where">
          {where ? (
            <span className="comment-meta" title={where}>
              {where}
            </span>
          ) : null}
          {where ? <span aria-hidden="true">·</span> : null}
          <time dateTime={at} title={formatDate(at)}>
            {timeAgo(at)}
          </time>
        </span>
      </div>
      {line ? (
        <p className="mention-state" role="status">
          {line.text}
          {line.muted ? <span className="mention-state-note"> {line.muted}</span> : null}
          {state.status === "working" && state.progress_at ? (
            <>
              {" "}
              <time className="mention-state-note" dateTime={state.progress_at} title={formatDate(state.progress_at)}>
                {timeAgo(state.progress_at)}
              </time>
            </>
          ) : null}
        </p>
      ) : null}
      {stepCount > 0 ? <Trace facts={facts} working={open} open={expanded} onToggle={readOnly ? undefined : toggle} steps={steps} error={stepsError} arrived={arrived} onCitation={onCitation} /> : null}
      {answer ? (
        <div className="comment comment-agent">
          <Fold lines={40}>
            <Markdown text={answer.body} mentions={answer.mentions} lead onCitation={onCitation} />
          </Fold>
        </div>
      ) : deleted ? (
        <p className="agent-turn-deleted">Answer deleted</p>
      ) : null}
      {readOnly ? null : (
        <div className="agent-turn-foot">
          {open ? (
            state.can_stop ? (
              <button type="button" className="thread-button" disabled={busy} onClick={() => void act(() => api.stopMention(state.id))}>
                Stop
              </button>
            ) : null
          ) : (
            <>
              {answer && onReply && !state.deleted ? (
                <button type="button" className="thread-button" onClick={() => onReply(state.handle)}>
                  Reply
                </button>
              ) : null}
              {canHighlight ? (
                <button type="button" className="thread-button" onClick={() => onHighlight!(answer!)}>
                  Save as a highlight
                </button>
              ) : null}
              {state.can_again ? (
                <button type="button" className="thread-button" disabled={busy} onClick={() => void act(() => api.askAgain(state.id))}>
                  Ask again
                </button>
              ) : null}
            </>
          )}
          {!open && tokens !== null ? <span className="agent-turn-tokens num">{compactCount(tokens)} tokens</span> : null}
          <CommentMore items={more} name={name} />
        </div>
      )}
      {error ? (
        <p className="agent-turn-error" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}
