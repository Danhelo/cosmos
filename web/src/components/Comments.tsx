import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, type Comment } from "../api";
import { useAsync, useCurrentProject, useMe, useReader, useShare } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { canDeleteComment } from "../lib/projects";
import { Async } from "./States";

export interface CommentListProps {
  items: Comment[];
  onChanged: () => void;
  empty?: string;
  /** Where keyboard focus goes when a delete leaves the list empty. */
  onEmptied?: () => void;
}

/** Comments in posting order. Bodies are plain text; their authors and admins may delete them. */
export function CommentList({ items, onChanged, empty = "No comments yet.", onEmptied }: CommentListProps) {
  const me = useMe();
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

  return (
    <>
      {items.length ? (
        <ol className="comments" ref={listRef}>
          {items.map((c, i) => (
            <li key={c.id} className="comment" tabIndex={-1}>
              <div className="comment-head">
                <strong>{c.author.login}</strong>
                {c.via ? (
                  <span className="badge comment-via" title={`Posted by ${c.via} for ${c.author.login}`}>
                    via {c.via}
                  </span>
                ) : null}
                <time className="muted small" dateTime={c.created_at} title={formatDate(c.created_at)}>
                  {timeAgo(c.created_at)}
                  {c.edited_at ? " (edited)" : ""}
                </time>
                {canDeleteComment(me, c.author.login, c.project ?? current) ? (
                  <button type="button" className="btn btn-ghost btn-small push" onClick={() => remove(c.id, i)} aria-label={`Delete comment by ${c.author.login}`}>
                    Delete
                  </button>
                ) : null}
              </div>
              <p className="comment-body">{c.body}</p>
            </li>
          ))}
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

export interface CommentFormProps {
  targetType: Comment["target_type"];
  targetId: string;
  onPosted: () => void;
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

/** A comment box for one target; Ctrl/Cmd+Enter posts. */
export function CommentForm({ targetType, targetId, onPosted, label = "Add a comment", placeholder = "Add a comment…", onCancel, autoFocus, draft, onDraft }: CommentFormProps) {
  const id = useId();
  const [own, setOwn] = useState("");
  const body = onDraft ? (draft ?? "") : own;
  const setBody = onDraft ?? setOwn;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.addComment({ target_type: targetType, target_id: targetId, body: body.trim() });
      setBody("");
      onPosted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
  };

  return (
    <form className="comment-form" onSubmit={submit}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea id={id} rows={3} placeholder={placeholder} value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={onKeyDown} autoFocus={autoFocus} />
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

/** A target's comments with a comment box (the run page); on a shared page, read-only. */
export function Comments({ targetType, targetId }: { targetType: Comment["target_type"]; targetId: string }) {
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
      {share ? null : <CommentForm targetType={targetType} targetId={targetId} onPosted={list.reload} />}
    </section>
  );
}
