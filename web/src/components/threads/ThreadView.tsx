import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, type Comment, type ThreadMark, type ThreadState, type ThreadSummary } from "../../api";
import { useAsync, useCurrentProject, useMe, useShare } from "../../hooks";
import { localPath } from "../../lib/agents";
import { branchHref, messageHref, rangeHref } from "../../lib/links";
import type { Citation } from "../../lib/markdown";
import type { PanelScope, ThreadTarget, TranscriptFacts } from "../../lib/sidePanel";
import { answerIds, authorName, samplePlace, shownState, threadKey } from "../../lib/threads";
import { useStream } from "../../lib/liveStream";
import { HighlightDialog, type HighlightDraft } from "../Highlights";
import { Button, Callout, cx, EmptyState, focusAfterRemoval, Skeleton, useToast } from "../ui";
import { AgentTurn, firstMessageCitation } from "./AgentTurn";
import { CommentItem, SystemMark, When } from "./CommentItem";
import { Composer, threadDestination } from "./Composer";
import { DrawnCheck, ResolveButton } from "./ResolveButton";
import { getDraft, setDraft, takeCompose } from "./store";

/** Over this many comments, the newest show and a button brings the earlier ones (§2.4 item 3). */
const SHOWN = 50;

/** Where a thread's anchor link goes: the message, range, branch, sample, run, study or claim it is on. */
function targetHref(target: ThreadTarget, summary: ThreadSummary | undefined, transcript: TranscriptFacts | undefined): string | null {
  const place = samplePlace(target);
  if (place && place.branch && place.from !== null) {
    const message = transcript?.messages.get(place.from);
    // in another view than the one shown, the link switches view (as the transcript's own links do)
    const kind = transcript ? (transcript.loaded && !message ? (transcript.kind === "chat" ? "channel" : "chat") : transcript.kind) : "channel";
    const agent = transcript?.agent ?? null;
    return target.target_type === "range" ? rangeHref(place.sample, place.branch, kind, { from: place.from, to: place.to ?? place.from }, agent) : messageHref(place.sample, place.branch, kind, place.from, agent);
  }
  if (place?.branch) return branchHref(place.sample, place.branch);
  if (place) return `/samples/${place.sample}`;
  if (target.target_type === "run") return `/runs/${target.target_id}`;
  if (target.target_type === "study") return `/studies/${target.target_id}`;
  if (target.target_type === "claim") {
    const [study, idx] = target.target_id.split(":");
    return `/studies/${study}?tab=claims#claim-${idx}`;
  }
  return summary?.url ? localPath(summary.url).replace(/[?&]panel=threads&thread=[^&#]*/, "") : null;
}

/** A comment's own link (Copy link): the thread's page with the panel open on it, and `comment`. */
function commentLink(summary: ThreadSummary | undefined, key: string, id: number): string | undefined {
  if (typeof window === "undefined") return undefined;
  const url = new URL(summary?.url ? localPath(summary.url) : window.location.pathname, window.location.origin);
  url.searchParams.set("panel", "threads");
  url.searchParams.set("thread", key);
  url.searchParams.set("comment", String(id));
  return url.toString();
}

/** The marks a thread shows: the state's, else the resolve the row knows of. */
function marksOf(state: ThreadState | null, summary: ThreadSummary | undefined): ThreadMark[] {
  if (state) return state.marks;
  if (summary?.status === "resolved" && summary.resolved_at) return [{ action: "resolved", by: summary.resolved_by, comment_id: null, at: summary.resolved_at }];
  return [];
}

function MarkLine({ mark, draw = false }: { mark: ThreadMark; draw?: boolean }) {
  const who = mark.by?.login ?? "a former member";
  return (
    <p className="thread-mark">
      {mark.action === "resolved" ? <DrawnCheck draw={draw} /> : null}
      <span>
        {mark.action === "resolved" ? `Resolved by ${who}` : mark.comment_id !== null ? "Reopened by a reply" : `Reopened by ${who}`}
        {" · "}
        <When at={mark.at} />
      </span>
    </p>
  );
}

/**
 * Whether a thread opens as its one line (§1: resolved threads fold to one line): a resolved thread folds, a
 * share link's never does. Undefined until the loaded comments are this thread's (a load keeps the last
 * thread's until the next answers; a thread with no comment is not resolved).
 */
export function opensFolded(target: Pick<ThreadTarget, "target_type" | "target_id">, comments: readonly Pick<Comment, "target_type" | "target_id">[], resolved: boolean, readOnly: boolean): boolean | undefined {
  const first = comments[0];
  if (!first || first.target_type !== target.target_type || first.target_id !== target.target_id) return undefined;
  return resolved && !readOnly;
}

export interface ThreadViewProps {
  target: ThreadTarget;
  /** "All threads"; none in a write-up's rail (spec 16's BlockThread). */
  onBack?: () => void;
  /** A share link: no composer, Resolve, More, Stop or Ask again, no live stream. */
  readOnly?: boolean;
  /** The list's row for this thread, when it has one. */
  summary?: ThreadSummary;
  scope?: PanelScope;
  transcript?: TranscriptFacts;
  /** A share link's comments of this thread (read-only), instead of loading them. */
  comments?: Comment[];
  /** Read-only: the thread's state from the share link's `threads`. */
  resolved?: boolean;
  /** Focus moves in when the view opens: to the heading, or to the composer of an empty thread. */
  takeFocus?: boolean;
  /** The thread changed (posted, resolved): the list refreshes. */
  onChanged?: () => void;
  /** Rendered as a list item of the share link's list. */
  as?: "section" | "li";
}

/**
 * One thread (docs/specs/15 §2.4): its head ("All threads", the anchor, Resolve or Reopen), the comments in
 * posting order with each agent's turn after the comment that mentioned it, the marks among them, and the
 * composer. Resolving folds the thread to one line with a drawn check (M15); reopening unfolds it.
 */
export function ThreadView({ target, onBack, readOnly = false, summary, scope, transcript, comments: given, resolved: givenResolved, takeFocus = false, onChanged, as = "section" }: ThreadViewProps) {
  const me = useMe();
  const share = useShare();
  const toast = useToast();
  const current = useCurrentProject().slug;
  const project = summary?.project ?? current;
  const key = threadKey(target);
  const loaded = useAsync(() => (given ? Promise.resolve({ items: given }) : api.comments({ target_type: target.target_type, target_id: target.target_id })), [key, given], { keepPrevious: true });
  const items = useMemo(() => [...(loaded.data?.items ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id), [loaded.data]);
  const gone = loaded.error instanceof ApiError && loaded.error.status === 404;
  const isNew = !given && loaded.data !== undefined && items.length === 0;

  const [state, setState] = useState<ThreadState | null>(null);
  // a reply since the last resolve reopened the thread on the server: the comments loaded after it say so
  const shown = shownState(state?.status ?? (readOnly ? (givenResolved ? "resolved" : "open") : (summary?.status ?? items[0]?.thread_status ?? "open")), marksOf(state, summary), items);
  const status = shown.status;
  const resolved = status === "resolved";
  // "open": the body shows; "leaving": it fades out after Resolve; "folded": the thread is its one line
  const [phase, setPhase] = useState<"open" | "leaving" | "folded" | "arriving">("open");
  // the fold's check draws only when this view resolved the thread (M15), not on a thread opened resolved
  const [drawFold, setDrawFold] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState<HighlightDraft | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const composeRef = useRef<HTMLDivElement>(null);
  const reloadList = useRef(onChanged);
  reloadList.current = onChanged;

  // a new thread to open on: forget what the last one showed
  useEffect(() => {
    setState(null);
    setPhase("open");
    setDrawFold(false);
    setEarlier(false);
  }, [key]);

  // a thread opened resolved shows its one line, unfolded the same way as after Resolve
  const settled = useRef<string | null>(null);
  const folds = opensFolded(target, items, resolved, readOnly);
  useEffect(() => {
    if (settled.current === key || folds === undefined) return;
    settled.current = key;
    if (folds) setPhase("folded");
  }, [key, folds]);

  const reload = loaded.reload;
  useStream(readOnly ? null : `thread:${key}`, reload, 300);

  // the composer of a thread opened to write in (`c`, "New thread", a range) takes focus, else the heading
  const [compose] = useState(() => takeCompose(key));
  const focused = useRef(false);
  useEffect(() => {
    if (!takeFocus || focused.current || loaded.data === undefined) return;
    focused.current = true;
    if (isNew || compose) return; // the composer focuses itself
    headRef.current?.focus({ preventScroll: true });
  }, [takeFocus, loaded.data, isNew, compose]);

  // new comments from others: a button at the bottom when the viewer has scrolled up; nothing scrolls by itself
  const [newReplies, setNewReplies] = useState(false);
  const count = useRef(items.length);
  useEffect(() => {
    const before = count.current;
    count.current = items.length;
    if (items.length <= before || before === 0) return;
    const scroller = bodyRef.current?.closest(".side-panel-body, .sheet-body");
    if (scroller instanceof HTMLElement && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 80) setNewReplies(true);
  }, [items.length]);

  // the body fades out (M15) and the thread becomes its one line; at once when nothing animates
  useLayoutEffect(() => {
    if (phase !== "leaving") return;
    const el = bodyRef.current;
    if (!el || typeof el.getAnimations !== "function" || el.getAnimations().length === 0) setPhase("folded");
  }, [phase]);

  const changeState = async (to: "resolved" | "open") => {
    if (busy) return;
    const before = state;
    const marks = shown.marks;
    const now = new Date().toISOString();
    const optimistic: ThreadState = {
      target_type: target.target_type as ThreadState["target_type"],
      target_id: target.target_id,
      status: to,
      resolved_at: to === "resolved" ? now : null,
      resolved_by: to === "resolved" && me ? { login: me.login } : null,
      marks: [...marks, { action: to === "resolved" ? "resolved" : "reopened", by: me ? { login: me.login } : null, comment_id: null, at: now }],
    };
    setState(optimistic);
    setPhase(to === "resolved" ? "leaving" : "arriving");
    setDrawFold(to === "resolved");
    setBusy(true);
    try {
      const ref = { target_type: optimistic.target_type, target_id: target.target_id };
      setState(to === "resolved" ? await api.resolveThread(ref) : await api.reopenThread(ref));
      reloadList.current?.();
    } catch (e) {
      setState(before);
      setPhase("open");
      toast({ message: e instanceof Error ? e.message : String(e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const onCitation = useCallback(
    (c: Citation) => {
      if (!transcript || !scope || !("sample" in scope) || c.sample !== scope.sample || c.seq === undefined) return false;
      if (c.kind !== "message" && c.kind !== "range") return false;
      transcript.onJump(c.seq, c.kind === "range" ? c.to : undefined);
      return true;
    },
    [transcript, scope],
  );

  // a message or range thread names its messages; any other names the first message its answer cites
  const ownPlace = samplePlace(target);
  const highlightFor = (answer: Comment): HighlightDraft | null => {
    let place = ownPlace && ownPlace.branch && ownPlace.from !== null ? { sample: ownPlace.sample, branch: ownPlace.branch, from: ownPlace.from, to: ownPlace.to ?? ownPlace.from } : null;
    if (!place) {
      const cited = firstMessageCitation(answer.body);
      if (cited?.sample !== undefined && cited.branch && cited.seq !== undefined) place = { sample: cited.sample, branch: cited.branch, from: cited.seq, to: cited.to ?? cited.seq };
    }
    if (!place) return null;
    const onScreen = transcript && scope && "sample" in scope && scope.sample === place.sample && place.from === place.to ? transcript.messages.get(place.from) : undefined;
    const seqs = place.from === place.to ? `#${place.from}` : `#${place.from}–${place.to}`;
    return { sample_id: place.sample, branch_key: place.branch, seq_from: place.from, seq_to: place.to, quote: onScreen?.content ?? null, quote_start: null, quote_end: null, place: `sample ${place.sample} · ${place.branch} ${seqs}` };
  };

  const answers = useMemo(() => answerIds(items), [items]);
  const byId = useMemo(() => new Map(items.map((c) => [c.id, c])), [items]);
  const marks = shown.marks;
  const listed = items.filter((c) => !answers.has(c.id));
  const hidden = earlier ? 0 : Math.max(0, listed.length - SHOWN);

  // an answer's "Reply": the reply box, its draft starting with the agent's handle (a reply wakes only the agents
  // it mentions), takes focus with the caret at the end
  const replyToAgent = (handle: string) => {
    const draft = getDraft(key);
    const mention = new RegExp(`(^|\\s)@${handle}(?![\\w-])`);
    const text = mention.test(draft) ? draft : `@${handle} ${draft.trimStart()}`;
    setDraft(key, text);
    window.requestAnimationFrame(() => {
      const box = composeRef.current?.querySelector("textarea");
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      box.scrollIntoView({ block: "nearest" });
    });
  };

  // comments and turns in posting order, marks among them by time
  const entries: { at: string; node: ReactNode }[] = [];
  listed.slice(hidden).forEach((c, i, list) => {
    const parent = c.parent_id ? byId.get(c.parent_id) : undefined;
    const above = list[i - 1];
    const replyTo = parent && above?.id !== parent.id ? authorName(parent.author) : undefined;
    const link = commentLink(summary, key, c.id);
    const node =
      c.author.kind === "system" ? (
        <SystemMark key={c.id} comment={c} />
      ) : (
        <div key={c.id} className="thread-item">
          <CommentItem
            comment={c}
            replyTo={replyTo}
            project={project}
            readOnly={readOnly}
            link={link}
            onChanged={() => {
              reload();
              reloadList.current?.();
            }}
            onDeleted={(id) => {
              const at = listed.findIndex((x) => x.id === id);
              const next = listed[at + 1] ?? listed[at - 1];
              focusAfterRemoval(next ? `comment-${next.id}` : headRef.current);
            }}
            onCitation={onCitation}
          />
          {(c.mention_states ?? []).map((m) => {
            const answer = m.answer_id !== null ? byId.get(m.answer_id) : undefined;
            const draft = answer ? highlightFor(answer) : null;
            return (
              <AgentTurn
                key={m.id}
                state={m}
                answer={answer}
                project={project}
                readOnly={readOnly}
                link={answer ? commentLink(summary, key, answer.id) : undefined}
                onChanged={reload}
                onDeleted={() => reloadList.current?.()}
                onCitation={onCitation}
                onHighlight={draft && project ? () => setHighlight(draft) : undefined}
                onReply={readOnly || share ? undefined : replyToAgent}
              />
            );
          })}
        </div>
      );
    entries.push({ at: c.created_at, node });
  });
  marks.forEach((m, i) => entries.push({ at: m.at, node: <MarkLine key={`mark-${i}`} mark={m} draw={i === marks.length - 1 && phase === "folded"} /> }));
  entries.sort((a, b) => a.at.localeCompare(b.at));

  const label = target.label;
  const href = targetHref(target, summary, transcript);
  const jump = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!transcript || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const place = samplePlace(target);
    if (!place || place.from === null || !transcript.messages.has(place.from)) return;
    if (!scope || !("sample" in scope) || scope.sample !== place.sample) return;
    e.preventDefault();
    transcript.onJump(place.from, target.target_type === "range" ? (place.to ?? undefined) : undefined);
  };
  const canResolve = !readOnly && !share && !!me && items.length > 0;
  const lastMark = marks[marks.length - 1];
  const Root = as;

  return (
    <Root className={cx("thread-view", readOnly && "is-readonly", resolved && "is-resolved")} data-target={key} aria-label={`Thread on ${label}`}>
      <div className="thread-view-head">
        {onBack ? (
          <button type="button" className="thread-button thread-back" onClick={onBack}>
            All threads
          </button>
        ) : null}
        <h3 className="thread-view-title" ref={headRef} tabIndex={-1} title={`on ${label}`} data-panel-autofocus={!isNew && !compose && !readOnly ? "" : undefined}>
          on {href && !readOnly ? <Link to={href} onClick={jump}>{label}</Link> : label}
        </h3>
        {readOnly && resolved ? <span className="thread-view-state">Resolved</span> : null}
        {canResolve ? <ResolveButton resolved={resolved} busy={busy} onClick={() => void changeState(resolved ? "open" : "resolved")} /> : null}
      </div>
      {gone ? (
        <EmptyState drawing="away" title="This thread is gone" action={onBack ? <Button onClick={onBack}>All threads</Button> : undefined} />
      ) : loaded.error ? (
        <Callout tone="danger" role="alert" title="Couldn't load this thread." className="thread-error">
          <Button size="sm" onClick={reload}>
            Try again
          </Button>
        </Callout>
      ) : loaded.data === undefined || (!readOnly && !share && !me) ? (
        // and until the app knows who is reading: a turn says "on your machine" to its agent's owner, and the
        // longer "on ada-park's machine" drawn first would rewrap the turn's head when it changes
        <Skeleton rows={3} label="Loading the thread" />
      ) : (
        <>
          {phase === "folded" && resolved ? (
            <button type="button" className="thread-fold" aria-expanded={false} onClick={() => setPhase("arriving")}>
              <DrawnCheck draw={drawFold} />
              <span>
                Resolved
                {lastMark?.by ? ` · ${lastMark.by.login}` : ""}
                {lastMark ? (
                  <>
                    {" · "}
                    <When at={lastMark.at} />
                  </>
                ) : null}
              </span>
            </button>
          ) : (
            <div
              ref={bodyRef}
              className={cx("thread-body", phase === "leaving" && "leave", phase === "arriving" && "arrive-fade")}
              onAnimationEnd={(e) => {
                if (e.target !== e.currentTarget) return;
                if (phase === "leaving") setPhase("folded");
                else if (phase === "arriving") setPhase("open");
              }}
            >
              {hidden > 0 ? (
                <button type="button" className="thread-button thread-earlier" onClick={() => setEarlier(true)}>
                  Show {hidden} earlier
                </button>
              ) : null}
              {entries.map((e) => e.node)}
            </div>
          )}
          {newReplies ? (
            <button
              type="button"
              className="thread-button thread-new-replies"
              onClick={() => {
                setNewReplies(false);
                const scroller = bodyRef.current?.closest(".side-panel-body, .sheet-body");
                if (scroller instanceof HTMLElement) scroller.scrollTop = scroller.scrollHeight;
              }}
            >
              New replies
            </button>
          ) : null}
          {readOnly ? null : (
            <div ref={composeRef} className="thread-compose">
              <Composer
                destination={threadDestination(target, isNew, project)}
                draftKey={key}
                autoFocus={isNew || compose}
                onCancel={isNew && onBack ? onBack : undefined}
                onSent={() => {
                  reload();
                  reloadList.current?.();
                  if (resolved) setPhase("arriving");
                }}
              />
            </div>
          )}
        </>
      )}
      {highlight && project ? (
        <HighlightDialog
          project={project}
          draft={highlight}
          onClose={() => setHighlight(null)}
          onSaved={() => {
            setHighlight(null);
            toast({ message: "Saved", tone: "ok" });
          }}
        />
      ) : null}
    </Root>
  );
}
