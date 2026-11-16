// A message's thread marker (docs/specs/18 §2.2 "Anatomy of a message row", item 8): shown only when the message
// has a thread. A dot (aurora while an agent is answering in it), the replies and up to three participants; a
// resolved thread reads "Resolved thread" with a small check. It opens the thread in the side panel.
import type { ThreadSummary } from "../../api";
import { Icon } from "../../components/ui";
import { authorName } from "../../lib/threads";

/** Participant names drawn before "+n". */
const NAMES = 3;

/** The participants as the marker names them: up to three, then `+n`. */
export function markerNames(summary: Pick<ThreadSummary, "participants">): string {
  const names = summary.participants.map(authorName);
  const shown = names.slice(0, NAMES).join(", ");
  return names.length > NAMES ? `${shown} +${names.length - NAMES}` : shown;
}

export function ThreadMarker({ summary, onOpen }: { summary: Pick<ThreadSummary, "status" | "comments" | "participants" | "live">; onOpen: () => void }) {
  const resolved = summary.status === "resolved";
  const replies = Math.max(0, summary.comments - 1);
  const names = markerNames(summary);
  return (
    <button type="button" className={`msg-comments${resolved ? " is-resolved" : ""}`} onClick={onOpen}>
      {resolved ? <Icon name="check" size={14} className="msg-comments-check" /> : <span className="msg-comments-dot" data-live={summary.live.length ? "on" : undefined} aria-hidden="true" />}
      <span>{resolved ? "Resolved thread" : "Thread"}</span>
      {!resolved && replies ? (
        <>
          <span aria-hidden="true">·</span>
          <span>
            <span className="msg-comments-count num">{replies}</span> {replies === 1 ? "reply" : "replies"}
          </span>
        </>
      ) : null}
      {names ? (
        <>
          <span aria-hidden="true">·</span>
          <span className="msg-comments-names">{names}</span>
        </>
      ) : null}
    </button>
  );
}
