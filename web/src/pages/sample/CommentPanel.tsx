import { useCallback, useEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ScopedLink, useAppHref } from "../../components/ScopedLink";
import type { Comment, Message, MessageKind } from "../../api";
import { AuthorChip } from "../../components/Badges";
import { CommentForm, CommentList } from "../../components/Comments";
import { ErrorBox, Loading } from "../../components/States";
import type { AsyncState } from "../../hooks";
import { draftSeqs, elsewhereLabel, sameThread, threadCount, threadTarget, type BranchThreads, type Thread } from "../../lib/comments";
import { plural } from "../../lib/format";
import { branchHref, messageHref } from "../../lib/links";

const BUBBLE = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="bubble-icon">
    <path d="M3 3.5h10a1 1 0 011 1v5.5a1 1 0 01-1 1H7.5L4.5 13.5v-2.5H3a1 1 0 01-1-1V4.5a1 1 0 011-1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

/** The comment control on a message card: the thread's size, opens it in the panel. */
export function MessageCommentButton({ seq, count, onOpen }: { seq: number; count: number; onOpen: (seq: number) => void }) {
  return (
    <button
      type="button"
      className={`btn btn-ghost btn-small msg-comments${count ? " has-comments" : ""}`}
      onClick={() => onOpen(seq)}
      aria-label={count ? `${plural(count, "comment")} on message #${seq}, open the thread` : `Comment on message #${seq}`}
      title={count ? "Open this message's comments" : "Comment on this message"}
    >
      {BUBBLE}
      {count ? <span>{count}</span> : null}
    </button>
  );
}

/** A plain click jumps in the page; a modified one (new tab, copy) keeps the link's own href. */
function plainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

interface ThreadProps {
  heading: ReactNode;
  /** What the thread is about, for labels ("the sample", "message #12"). */
  subject: string;
  items: Comment[];
  thread: Thread;
  open: boolean;
  onOpen: (thread: Thread | null) => void;
  /** Cancel was pressed (a message thread with no comments or draft then leaves the panel). */
  onCancel?: () => void;
  target: Pick<Comment, "target_type" | "target_id">;
  onChanged: () => void;
  focusRef?: RefObject<HTMLElement>;
  /** Unposted text by comment target id, kept while the box is closed. */
  drafts: Record<string, string>;
  onDraft: (targetId: string, body: string) => void;
  /** Message threads sit under the "Messages" heading. */
  level?: "h3" | "h4";
  /** A shared page: the comments only, no box. */
  readOnly?: boolean;
}

function ThreadBlock({ heading, subject, items, thread, open, onOpen, onCancel, target, onChanged, focusRef, drafts, onDraft, level: Title = "h3", readOnly = false }: ThreadProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const commentButton = useRef<HTMLButtonElement>(null);
  // Cancel puts focus back on the button that opened the box.
  const cancelled = useRef(false);
  useEffect(() => {
    if (open || !cancelled.current) return;
    cancelled.current = false;
    commentButton.current?.focus();
  }, [open]);
  const draft = drafts[target.target_id];

  return (
    <section className={`thread${open ? " thread-open" : ""}`} aria-label={`Comments on ${subject}`} ref={open ? focusRef : undefined}>
      <div className="thread-head">
        <Title className="thread-title" tabIndex={-1} ref={titleRef}>
          {heading}
        </Title>
        {!open && !readOnly ? (
          <button
            ref={commentButton}
            type="button"
            className="btn btn-ghost btn-small push"
            onClick={() => onOpen(thread)}
            aria-label={draft ? `Continue your draft comment on ${subject}` : `Comment on ${subject}`}
          >
            {draft ? "Continue draft" : "Comment"}
          </button>
        ) : null}
      </div>
      <CommentList items={items} onChanged={onChanged} empty="No comments yet." onEmptied={() => titleRef.current?.focus()} />
      {open && !readOnly ? (
        <CommentForm
          targetType={target.target_type}
          targetId={target.target_id}
          onPosted={onChanged}
          label={`Comment on ${subject}`}
          placeholder={`Comment on ${subject}…`}
          onCancel={() => {
            cancelled.current = true;
            onCancel?.();
            onOpen(null);
          }}
          autoFocus
          draft={draft}
          onDraft={(body) => onDraft(target.target_id, body)}
        />
      ) : null}
    </section>
  );
}

export interface CommentPanelProps {
  id: string;
  sampleId: number;
  branchKey: string;
  state: AsyncState<{ items: Comment[] }>;
  threads: BranchThreads;
  /** The thread whose comment box is open. */
  open: Thread | null;
  onOpen: (thread: Thread | null) => void;
  /** Bumped when a message card asks for its thread: bring it into view and focus it. */
  focusToken: number;
  /** The messages of the current view by seq (for authors), the view's kind, and whether the other view
   * is known to hold the rest (the current one has loaded). */
  messages: Map<number, Message>;
  kind: MessageKind;
  loaded: boolean;
  /** How many transcript messages (chat and channel) the branch has: seqs from there on are the agents' own
   * conversations. Unknown: every message not in this view is in the other transcript view. */
  transcriptSize?: number;
  /** Whose conversation the view shows (kind `agent`). */
  agent?: string | null;
  onJump: (seq: number) => void;
  drafts: Record<string, string>;
  onDraft: (targetId: string, body: string) => void;
  /** Phones: the panel is a sheet with a Close button. */
  onClose?: () => void;
  /** A shared page: comments are shown, never written. */
  readOnly?: boolean;
}



/** Comments on the sample, the branch being viewed and its messages, with one comment box open at a time. */
export function CommentPanel({ id, sampleId, branchKey, state, threads, open, onOpen, focusToken, messages, kind, loaded, transcriptSize, agent = null, onJump, drafts, onDraft, onClose, readOnly = false }: CommentPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const appHref = useAppHref();
  const groupRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef<HTMLElement>(null);
  // Message threads: those with comments, those with an unposted draft, and the open one.
  const listed = new Set([...threads.messages.keys(), ...draftSeqs(drafts, sampleId, branchKey)]);
  if (open?.type === "message") listed.add(open.seq);
  const seqs = [...listed].sort((a, b) => a - b);

  // A message card asked for its thread: focus it once it is drawn (after the comments have loaded).
  const focused = useRef(focusToken);
  useEffect(() => {
    const el = openRef.current;
    if (focusToken === focused.current || !el) return;
    focused.current = focusToken;
    el.scrollIntoView({ block: "nearest" });
    // an empty thread is opened to write in; one with comments to read first
    const target = el.querySelector<HTMLElement>(el.querySelector(".comment") ? ".thread-title" : "textarea");
    target?.focus({ preventScroll: true });
  }, [focusToken, state.data]);

  // Deleting a message thread's last comment removes the thread: keep focus in the panel (the open
  // comment box, else the message threads' heading).
  const { reload } = state;
  const hadFocus = useRef(false);
  const onChanged = useCallback(() => {
    hadFocus.current = panelRef.current?.contains(document.activeElement) ?? false;
    reload();
  }, [reload]);
  useEffect(() => {
    if (!hadFocus.current) return;
    hadFocus.current = false;
    const panel = panelRef.current;
    if (!panel || panel.contains(document.activeElement)) return;
    (openRef.current?.querySelector("textarea") ?? groupRef.current)?.focus();
  }, [state.data]);

  // Cancel on a message thread with no comments or draft drops the thread, Comment button and all: put
  // focus back on the card's comment button that opened it, else (in the sheet, whose page behind is
  // inert, or when the card is not drawn) on the messages heading.
  const dropped = useRef<number | null>(null);
  useEffect(() => {
    const seq = dropped.current;
    dropped.current = null;
    if (seq === null || open || panelRef.current?.contains(document.activeElement)) return;
    const card = onClose ? null : document.querySelector<HTMLElement>(`#msg-${seq} .msg-comments`);
    (card ?? groupRef.current)?.focus();
  }, [open, onClose]);

  const other: MessageKind = kind === "chat" ? "channel" : "chat";
  const total = threadCount(threads);
  const common = { onOpen, onChanged, focusRef: openRef, drafts, onDraft, readOnly };
  return (
    <section id={id} className="comment-panel" aria-labelledby={`${id}-title`} ref={panelRef}>
      <div className="comment-panel-head">
        <h2 id={`${id}-title`} className="panel-title">
          Comments{total ? <span className="tab-count">{total}</span> : null}
        </h2>
        {onClose ? (
          <button type="button" className="btn btn-ghost btn-small push" onClick={onClose}>
            Close
          </button>
        ) : null}
      </div>
      {state.error ? (
        <ErrorBox error={state.error} onRetry={state.reload} title="Couldn't load the comments." />
      ) : !state.data ? (
        <Loading rows={2} label="Loading comments" />
      ) : (
        <>
          <ThreadBlock heading="Sample" subject="the sample" items={threads.sample} thread={{ type: "sample" }} open={sameThread(open, { type: "sample" })} target={threadTarget({ type: "sample" }, sampleId, branchKey)} {...common} />
          <ThreadBlock
            heading={
              <>
                Branch <span className="mono">{branchKey}</span>
              </>
            }
            subject={`branch ${branchKey}`}
            items={threads.branch}
            thread={{ type: "branch" }}
            open={sameThread(open, { type: "branch" })}
            target={threadTarget({ type: "branch" }, sampleId, branchKey)}
            {...common}
          />
          <h3 className="comment-group" ref={groupRef} tabIndex={-1}>
            Messages on {branchKey}
          </h3>
          {seqs.length ? (
            seqs.map((seq) => {
              const thread: Thread = { type: "message", seq };
              const message = messages.get(seq);
              // seqs run on from the channel posts into the model chat (then the agents' conversations)
              const elsewhere = !message && loaded;
              const inAgents = transcriptSize !== undefined && seq >= transcriptSize;
              return (
                <ThreadBlock
                  key={seq}
                  heading={
                    <>
                      <a
                        href={appHref(elsewhere ? messageHref(sampleId, branchKey, inAgents ? "agent" : kind === "agent" ? "chat" : other, seq) : messageHref(sampleId, branchKey, kind, seq, agent))}
                        className="mono"
                        onClick={(e) => {
                          if (!plainClick(e)) return;
                          e.preventDefault();
                          onJump(seq);
                        }}
                        aria-label={`Go to message #${seq}`}
                        title="Go to this message"
                      >
                        #{seq}
                      </a>
                      {message ? (
                        <AuthorChip author={message.author} />
                      ) : elsewhere ? (
                        <span className="muted small">{elsewhereLabel(seq, kind, transcriptSize)}</span>
                      ) : null}
                    </>
                  }
                  subject={`message #${seq}`}
                  level="h4"
                  items={threads.messages.get(seq) ?? []}
                  thread={thread}
                  open={sameThread(open, thread)}
                  onCancel={() => {
                    dropped.current = seq;
                  }}
                  target={threadTarget(thread, sampleId, branchKey)}
                  {...common}
                />
              );
            })
          ) : (
            <p className="muted small">{readOnly ? "No message comments." : "No message comments yet. Each message has a comment button next to its link button."}</p>
          )}
          {threads.elsewhere.size ? (
            <p className="muted small comment-elsewhere">
              Also on{" "}
              {[...threads.elsewhere].map(([key, n], i) => (
                <span key={key}>
                  {i ? ", " : ""}
                  <ScopedLink to={branchHref(sampleId, key)} className="mono">
                    {key}
                  </ScopedLink>{" "}
                  ({plural(n, "comment")})
                </span>
              ))}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
