import { memo, useState, type ReactNode } from "react";
import type { Message, Rewrite } from "../api";
import { parseAuthor } from "../lib/authors";
import { pretty } from "../lib/format";
import { markParts, type QuoteMark } from "../lib/highlights";
import { AuthorChip } from "./Badges";
import { CopyButton } from "./CopyButton";

const CLAMP = 1600;

function Addressing({ message }: { message: Message }) {
  if (message.kind === "channel") {
    const to = message.recipients.length ? message.recipients.join(", ") : null;
    const text = `${message.channel ? `#${message.channel}` : ""}${to ? ` → ${to}` : ""}`;
    return (
      <span className="msg-addr muted small" title={text}>
        {text}
      </span>
    );
  }
  return (
    <span className="msg-addr muted small">
      {message.role}
      {message.tool_call_id ? ` · ${message.tool_call_id}` : null}
    </span>
  );
}

function Rewrites({ rewrites }: { rewrites: Rewrite[] }) {
  return (
    <div className="msg-rewrites">
      {rewrites.map((rw, i) => (
        <div key={`${rw.revision}-${rw.sequence ?? i}`} className="msg-rewrite">
          <div className="msg-rewrite-head small">
            <span className="author author-amber">auditor rewrite</span>
            <span>
              {rw.recipients?.length ? (
                <>
                  <strong>{rw.recipients.join(", ")}</strong> saw this instead
                </>
              ) : (
                "every recipient saw this instead"
              )}
            </span>
            <span className="rev mono small">r{rw.revision}</span>
            {rw.replayed ? <span className="muted">replayed from the parent branch</span> : null}
          </div>
          <div className="msg-content">{rw.content}</div>
        </div>
      ))}
    </div>
  );
}

export interface MessageCardProps {
  message: Message;
  highlighted?: boolean;
  compact?: boolean;
  /** Absolute link to this message; shows a copy-link button when set. */
  permalink?: () => string;
  onAnchor?: (seq: number) => void;
  /** Extra controls shown at the end of the header. */
  actions?: ReactNode;
  /** A short context line under the header (e.g. where a replayed post came from). */
  note?: ReactNode;
  /** In the range of messages a share link was made for (outlined). */
  inRange?: boolean;
  /** Highlighted quotes in the text (docs/specs/08-researcher-ux.md "Highlights board"). */
  marks?: QuoteMark[];
  /** Drawn along the card's edge: the highlight margin mark. */
  margin?: ReactNode;
}

/** The text with its highlighted quotes marked, as text. */
function Marked({ text, marks }: { text: string; marks: QuoteMark[] }) {
  return (
    <>
      {markParts(text, marks).map((part, i) =>
        part.color ? (
          <mark key={i} className={`hl-mark tag-${part.color}`}>
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

export const MessageCard = memo(function MessageCard({ message, highlighted, compact, permalink, onAnchor, actions, note, inRange, marks, margin }: MessageCardProps) {
  const [expanded, setExpanded] = useState(false);
  const author = parseAuthor(message.author);
  const rewrites = message.rewrites ?? [];
  const long = message.content.length > CLAMP;
  const content = long && !expanded ? `${message.content.slice(0, CLAMP)}…` : message.content;
  const label = `Message ${message.seq} by ${author.label}${rewrites.length ? ", rewritten by the auditor for some recipients" : ""}`;
  return (
    <article className={`msg msg-${author.tone}${rewrites.length ? " msg-rewritten" : ""}${highlighted ? " msg-highlight" : ""}${inRange ? " msg-in-range" : ""}${compact ? " msg-compact" : ""}`} aria-label={inRange ? `${label} (in the shared range)` : label}>
      <header className="msg-head">
        <a
          className="msg-seq mono"
          href={`#msg-${message.seq}`}
          onClick={(e) => {
            if (onAnchor) {
              e.preventDefault();
              onAnchor(message.seq);
            }
          }}
          title="Link to this message"
        >
          #{message.seq}
        </a>
        <AuthorChip author={message.author} />
        <Addressing message={message} />
        {message.revision !== null ? (
          <span className="rev mono small" title={`revision ${message.revision}`}>
            r{message.revision}
          </span>
        ) : null}
        {permalink ? <CopyButton text={permalink} label="Copy link" className="msg-copy" icon /> : null}
        {actions}
      </header>
      {margin}
      {note ? <p className="msg-note small">{note}</p> : null}
      {content ? <div className="msg-content">{marks?.length ? <Marked text={content} marks={marks} /> : content}</div> : null}
      {long ? (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          {expanded ? "Show less" : `Show all (${message.content.length.toLocaleString()} chars)`}
        </button>
      ) : null}
      {message.tool_calls.length ? (
        <ul className="tool-calls">
          {message.tool_calls.map((call, i) => (
            <li key={call.id ?? i}>
              <span className="mono small">
                <span className="tool-fn">{String(call.function ?? "tool")}</span>
                {call.id ? <span className="muted"> · {call.id}</span> : null}
              </span>
              <pre className="code">{pretty(call.arguments ?? {})}</pre>
            </li>
          ))}
        </ul>
      ) : null}
      {rewrites.length ? <Rewrites rewrites={rewrites} /> : null}
    </article>
  );
});
