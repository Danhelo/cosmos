import { forwardRef } from "react";
import type { CommentAuthor, ThreadSummary } from "../../api";
import { toPlainText } from "../../lib/markdown";
import { rowState, threadKey } from "../../lib/threads";
import { Avatar, cx } from "../ui";
import { When } from "./CommentItem";
import { DrawnCheck } from "./ResolveButton";

/** Up to three participants' avatars (an agent's tile), then "+<n>". */
function Participants({ people }: { people: CommentAuthor[] }) {
  const shown = people.slice(0, 3);
  const more = people.length - shown.length;
  return (
    <span className="thread-row-people">
      {shown.map((p, i) => (p.kind === "agent" ? <Avatar key={i} kind="agent" handle={p.handle} name={p.display_name} src={p.avatar_url} size={20} /> : <Avatar key={i} kind="user" login={p.login} src={p.avatar_url} size={20} />))}
      {more > 0 ? <span className="thread-row-more num">+{more}</span> : null}
    </span>
  );
}

/**
 * One row of the threads list (docs/specs/15 §2.2 items 2 and 3): the anchor label, the participants and the
 * last activity; the first comment as plain text, two lines at most; the state. A resolved row is one line.
 */
export const ThreadRow = forwardRef<HTMLButtonElement, { thread: ThreadSummary; label: string; draft: boolean; onOpen: () => void }>(function ThreadRow({ thread, label, draft, onOpen }, ref) {
  const key = threadKey(thread);
  if (thread.status === "resolved") {
    return (
      <button ref={ref} type="button" className="thread-row is-resolved" data-thread={key} onClick={onOpen}>
        <DrawnCheck />
        <span className="thread-row-line" title={label}>
          Resolved · {label}
          {thread.resolved_by ? ` · ${thread.resolved_by.login}` : ""}
          {thread.resolved_at ? (
            <>
              {" · "}
              <When at={thread.resolved_at} />
            </>
          ) : null}
        </span>
      </button>
    );
  }
  const state = rowState(thread, draft);
  const first = toPlainText(thread.first.body).trim();
  return (
    <button ref={ref} type="button" className="thread-row" data-thread={key} onClick={onOpen}>
      <span className="thread-row-head">
        <span className="thread-row-anchor" title={label}>
          {label}
        </span>
        {thread.participants.length ? (
          <>
            <span aria-hidden="true">·</span>
            <Participants people={thread.participants} />
          </>
        ) : null}
        <span className="thread-row-time">
          <When at={thread.last_at} />
        </span>
      </span>
      {first ? <span className="thread-row-first">{first}</span> : null}
      {state ? (
        <span className={cx("thread-row-state", `is-${state.tone}`)}>
          {state.text}
          {state.at ? (
            <>
              {" · "}
              <When at={state.at} />
            </>
          ) : null}
        </span>
      ) : null}
    </button>
  );
});
