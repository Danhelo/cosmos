import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { api, type Comment, type CommentAuthor, type MentionState, type Mentionable } from "../api";
import { useAsync, useCurrentProject, useMe, useReader, useShare } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { applyMention, filterMentionables, mentionQuery, segments, stateLine, waitingOnAgents, type MentionQuery } from "../lib/mentions";
import { canDeleteComment } from "../lib/projects";
import { Async } from "./States";
import { scrollIntoScroller } from "./ui/focus";

/** How often a thread that waits for an agent looks for its progress and answer. */
const POLL_MS = 4000;

function authorName(author: CommentAuthor): string {
  return author.kind === "agent" ? author.display_name || author.login : author.login;
}

/** A person's or agent's picture, or their initial (an agent's sits in a rounded square). */
export function Avatar({ name, url, agent = false }: { name: string; url: string | null; agent?: boolean }) {
  if (url) return <img className={`avatar${agent ? " avatar-agent" : ""}`} src={url} alt="" width={22} height={22} />;
  return (
    <span className={`avatar-fallback${agent ? " avatar-agent" : ""}`} aria-hidden="true">
      {(name.replace(/^@/, "")[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** The comment's author: a person, an agent (badge, model label, who runs it) or cosmos itself. */
function AuthorLine({ author }: { author: CommentAuthor }) {
  if (author.kind === "agent") {
    return (
      <>
        <Avatar name={author.display_name || author.handle} url={author.avatar_url} agent />
        <strong title={`@${author.handle}`}>{author.display_name || author.handle}</strong>
        <span className="badge badge-outline badge-agent">agent</span>
      </>
    );
  }
  if (author.kind === "system") {
    return (
      <>
        <span className="avatar-fallback avatar-system" aria-hidden="true">
          c
        </span>
        <strong>cosmos</strong>
        <span className="badge">automatic</span>
      </>
    );
  }
  return (
    <>
      <Avatar name={author.login} url={author.avatar_url} />
      <strong>{author.login}</strong>
    </>
  );
}

/** The body as text, its @-mentions styled as chips (never markup). */
export function CommentBody({ comment }: { comment: Pick<Comment, "body" | "mentions"> }) {
  return (
    <p className="comment-body">
      {segments(comment.body, comment.mentions).map((part, i) =>
        "mention" in part ? (
          <span key={i} className={`mention-chip mention-${part.mention.kind}`} title={part.mention.kind === "agent" ? "an agent of this project" : undefined}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}

/** What became of the agents a comment mentioned: working (with its latest progress line), answered, failed. */
export function MentionStates({ states }: { states: MentionState[] }) {
  if (!states.length) return null;
  return (
    <ul className="mention-states" aria-label="Agents mentioned">
      {states.map((state) => {
        const line = stateLine(state);
        return (
          <li key={state.id} className={`mention-state mention-state-${line.tone}`} role={line.tone === "busy" ? "status" : undefined}>
            {line.tone === "busy" ? <span className="spinner" aria-hidden="true" /> : <span className={`state-mark state-mark-${line.tone}`} aria-hidden="true" />}
            <span className="mention-state-text">{line.text}</span>
            {line.tone === "busy" && state.progress_at ? (
              <time className="muted small" dateTime={state.progress_at} title={formatDate(state.progress_at)}>
                {timeAgo(state.progress_at)}
              </time>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export interface CommentListProps {
  items: Comment[];
  onChanged: () => void;
  empty?: string;
  /** Where keyboard focus goes when a delete leaves the list empty. */
  onEmptied?: () => void;
}

/** Comments in posting order. Bodies are plain text; their authors (an agent's owner) and the project's admins
 * may delete them, never on a shared page. While a comment waits for an agent the list refreshes itself. */
export function CommentList({ items, onChanged, empty = "No comments yet.", onEmptied }: CommentListProps) {
  const me = useMe();
  const share = useShare();
  const current = useCurrentProject().slug;
  const [error, setError] = useState<string>();
  const listRef = useRef<HTMLOListElement>(null);
  // After a delete, focus moves to the comment that took the deleted one's place (else the one before).
  const removed = useRef<{ id: number; index: number } | null>(null);
  useEffect(() => {
    const gone = removed.current;
    if (!gone || items.some((c) => c.id === gone.id)) return;
    removed.current = null;
    const rows = listRef.current?.children;
    const row = rows?.[Math.min(gone.index, rows.length - 1)];
    if (row instanceof HTMLElement) (row.querySelector("button") ?? row).focus();
    else onEmptied?.();
  }, [items, onEmptied]);

  const waiting = waitingOnAgents(items);
  const reload = useRef(onChanged);
  reload.current = onChanged;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) reload.current();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const remove = async (id: number, index: number) => {
    setError(undefined);
    try {
      await api.deleteComment(id);
      removed.current = { id, index };
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const byId = new Map(items.map((c) => [c.id, c]));
  // an agent's comment is its owner's to delete; cosmos's own only an admin's
  const mine = (c: Comment) => {
    const author = c.author.kind === "agent" ? (c.author.owner ?? "") : c.author.kind === "system" ? "" : c.author.login;
    return !share && canDeleteComment(me, author, c.project ?? current);
  };

  return (
    <>
      {items.length ? (
        <ol className="comments" ref={listRef}>
          {items.map((c, i) => {
            const parent = c.parent_id ? byId.get(c.parent_id) : undefined;
            // an agent's comment and a reply have a second line, which takes the "via" badge so the head (in
            // a reply, indented in the 320px rail) keeps room for the name
            const meta = c.author.kind === "agent" || Boolean(parent);
            const via =
              c.via && c.via !== "cosmos" ? (
                <span className="badge comment-via" title={`Posted by ${c.via} for ${authorName(c.author)}`}>
                  via {c.via}
                </span>
              ) : null;
            return (
              <li key={c.id} className={`comment${c.author.kind === "agent" ? " comment-agent" : ""}`} tabIndex={-1}>
                <div className="comment-head">
                  <AuthorLine author={c.author} />
                  {meta ? null : via}
                  <time className="muted small" dateTime={c.created_at} title={formatDate(c.created_at)}>
                    {timeAgo(c.created_at)}
                  </time>
                  {c.edited_at ? <span className="comment-edited muted small">(edited)</span> : null}
                  {mine(c) ? (
                    <button type="button" className="btn btn-ghost btn-small push" onClick={() => remove(c.id, i)} aria-label={`Delete comment by ${authorName(c.author)}`}>
                      Delete
                    </button>
                  ) : null}
                </div>
                {meta ? (
                  <p className="comment-meta muted small">
                    {[
                      // the handle people type to mention the agent: on this line it never shrinks to "@…"
                      c.author.kind === "agent" && c.author.display_name && c.author.display_name !== c.author.handle ? `@${c.author.handle}` : "",
                      c.author.kind === "agent" ? c.author.model_label : "",
                      c.author.kind === "agent" ? `run by ${c.author.owner ?? "a former member"}` : "",
                      parent ? `in reply to ${authorName(parent.author)}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {via}
                  </p>
                ) : null}
                <CommentBody comment={c} />
                <MentionStates states={c.mention_states ?? []} />
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="muted small">{empty}</p>
      )}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

// --- the comment box ----------------------------------------------------------------------------

const mentionables = new Map<string, Promise<Mentionable[]>>();

/** Who `@` offers in the project's comment boxes (fetched once per project and page load). */
function useMentionables(project: string | undefined, wanted: boolean): Mentionable[] | undefined {
  const [items, setItems] = useState<Mentionable[]>();
  useEffect(() => {
    if (!project || !wanted || items) return;
    let live = true;
    let pending = mentionables.get(project);
    if (!pending) {
      pending = api.mentionables(project).then((r) => r.items);
      pending.catch(() => mentionables.delete(project));
      mentionables.set(project, pending);
    }
    pending.then(
      (found) => live && setItems(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [project, wanted, items]);
  return items;
}

function MentionOption({ item }: { item: Mentionable }) {
  return (
    <>
      <Avatar name={item.handle} url={item.avatar_url} agent={item.kind === "agent"} />
      <span className="mention-option-text">
        <span className="mention-option-main">
          <span className="mention-option-handle">@{item.handle}</span>
          {item.name && item.name !== item.handle ? <span className="muted"> {item.name}</span> : null}
        </span>
        {item.kind === "agent" ? (
          <span className="mention-option-meta small muted">
            <span className={`agent-status agent-status-${item.status === "disabled" ? "disabled" : item.status === "online" ? "online" : "offline"}`}>
              <span className="status-dot" aria-hidden="true" />
            </span>
            {item.status} · {item.model_label ? `${item.model_label} · ` : ""}run by {item.owner}
          </span>
        ) : null}
      </span>
      {item.kind === "agent" ? <span className="badge badge-outline badge-agent">agent</span> : null}
    </>
  );
}

export interface CommentFormProps {
  targetType: Comment["target_type"];
  targetId: string;
  onPosted: () => void;
  /** The project's slug: `@` then offers its people and agents. */
  project?: string;
  /** Accessible name of the text box. */
  label?: string;
  placeholder?: string;
  /** Shows a Cancel button. */
  onCancel?: () => void;
  autoFocus?: boolean;
  /** The text being written, kept by the caller so it outlives the form (otherwise kept here). */
  draft?: string;
  onDraft?: (body: string) => void;
}

/** A comment box for one target; Ctrl/Cmd+Enter posts; `@` completes people's logins and agents' handles. */
export function CommentForm({ targetType, targetId, onPosted, project, label = "Add a comment", placeholder = "Add a comment…", onCancel, autoFocus, draft, onDraft }: CommentFormProps) {
  const id = useId();
  const listId = `${id}-mentions`;
  const [own, setOwn] = useState("");
  const body = onDraft ? (draft ?? "") : own;
  const setBody = onDraft ?? setOwn;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  // autoFocus without the browser's scroll: in the sticky sample rail that scrolled the page too
  useEffect(() => {
    const el = area.current;
    if (!autoFocus || !el) return;
    el.focus({ preventScroll: true });
    scrollIntoScroller(el);
  }, [autoFocus]);
  const people = useMentionables(project, query !== null);
  const options = query && people ? filterMentionables(people, query.query) : [];
  const open = options.length > 0;
  const chosen = Math.min(active, Math.max(options.length - 1, 0));

  const look = (el: HTMLTextAreaElement) => {
    const found = el.selectionStart === el.selectionEnd ? mentionQuery(el.value, el.selectionStart) : null;
    setQuery((before) => (before?.start === found?.start && before?.query === found?.query ? before : found));
    if (found?.query !== query?.query) setActive(0);
  };

  // Where the caret goes once a picked mention is in the text box. Placed as soon as the new text is in the
  // DOM, before the next key press, so typing straight on lands after the mention.
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (caret.current === null || !el) return;
    el.focus();
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [body]);

  const pick = (item: Mentionable) => {
    if (!query) return;
    const next = applyMention(body, query, item.handle);
    caret.current = next.caret;
    setBody(next.text);
    setQuery(null);
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.addComment({ target_type: targetType, target_id: targetId, body: body.trim() });
      setBody("");
      setQuery(null);
      onPosted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((chosen + step + options.length) % options.length);
        return;
      }
      if ((event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pick(options[chosen]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setQuery(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
  };

  const onCaret = (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget);

  return (
    <form className="comment-form" onSubmit={submit}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="mention-box">
        <textarea
          id={id}
          ref={area}
          rows={3}
          placeholder={project ? `${placeholder.replace(/…$/, "")} (@ mentions people and agents)…` : placeholder}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            look(e.target);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") onCaret(e);
          }}
          onClick={onCaret}
          onBlur={() => setQuery(null)}
          role={project ? "combobox" : undefined}
          aria-autocomplete={project ? "list" : undefined}
          aria-expanded={project ? open : undefined}
          aria-controls={project && open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${chosen}` : undefined}
        />
        {open ? (
          <ul id={listId} role="listbox" className="mention-list" aria-label="People and agents">
            {options.map((item, i) => (
              <li
                key={`${item.kind}-${item.handle}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === chosen}
                className={`mention-option${i === chosen ? " active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(item);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <MentionOption item={item} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="comment-form-actions">
        {onCancel ? (
          <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button type="submit" className="btn btn-primary btn-small" disabled={busy || !body.trim()}>
          {busy ? "Posting…" : "Comment"}
        </button>
      </div>
    </form>
  );
}

/** A target's comments with a comment box (the run page); on a shared page, read-only: no box, so nobody
 * through a share link mentions or wakes anyone. */
export function Comments({ targetType, targetId, project }: { targetType: Comment["target_type"]; targetId: string; project?: string }) {
  const reader = useReader();
  const share = useShare();
  const list = useAsync(() => reader.comments({ target_type: targetType, target_id: targetId }), [targetType, targetId, reader]);
  const titleRef = useRef<HTMLHeadingElement>(null);
  return (
    <section className="panel" aria-labelledby={`comments-${targetId}`}>
      <h2 id={`comments-${targetId}`} className="panel-title" ref={titleRef} tabIndex={-1}>
        Comments
      </h2>
      <Async state={list} rows={2}>
        {({ items }) => <CommentList items={items} onChanged={list.reload} onEmptied={() => titleRef.current?.focus()} />}
      </Async>
      {share ? null : <CommentForm targetType={targetType} targetId={targetId} onPosted={list.reload} project={project} />}
    </section>
  );
}
