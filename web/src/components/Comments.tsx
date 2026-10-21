import { useState, type FormEvent } from "react";
import { api, type Comment } from "../api";
import { useAsync, useMe } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { Async } from "./States";

export function Comments({ targetType, targetId }: { targetType: Comment["target_type"]; targetId: string }) {
  const me = useMe();
  const list = useAsync(() => api.comments({ target_type: targetType, target_id: targetId }), [targetType, targetId]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.addComment({ target_type: targetType, target_id: targetId, body: body.trim() });
      setBody("");
      list.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    try {
      await api.deleteComment(id);
      list.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section className="panel" aria-labelledby={`comments-${targetId}`}>
      <h2 id={`comments-${targetId}`} className="panel-title">
        Comments
      </h2>
      <Async state={list} rows={2}>
        {({ items }) =>
          items.length ? (
            <ol className="comments">
              {items.map((c) => (
                <li key={c.id} className="comment">
                  <div className="comment-head">
                    <strong>{c.author.login}</strong>
                    <time className="muted small" dateTime={c.created_at} title={formatDate(c.created_at)}>
                      {timeAgo(c.created_at)}
                      {c.edited_at ? " (edited)" : ""}
                    </time>
                    {me && (me.login === c.author.login || me.role === "admin") ? (
                      <button type="button" className="btn btn-ghost btn-small push" onClick={() => remove(c.id)} aria-label={`Delete comment by ${c.author.login}`}>
                        Delete
                      </button>
                    ) : null}
                  </div>
                  <p className="comment-body">{c.body}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted small">No comments yet.</p>
          )
        }
      </Async>
      <form className="comment-form" onSubmit={submit}>
        <label htmlFor={`comment-input-${targetId}`} className="sr-only">
          Add a comment
        </label>
        <textarea id={`comment-input-${targetId}`} rows={3} placeholder="Add a comment…" value={body} onChange={(e) => setBody(e.target.value)} />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary btn-small" disabled={busy || !body.trim()}>
          {busy ? "Posting…" : "Comment"}
        </button>
      </form>
    </section>
  );
}
