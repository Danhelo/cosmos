import { memo, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Message, Rewrite } from "../api";
import { parseAuthor, type AgentMark, type AuthorTone } from "../lib/authors";
import { pretty } from "../lib/format";
import { markParts, type QuoteMark } from "../lib/highlights";
import { isPrompt, longPrompt, promptPreview, type Provenance } from "../lib/revisions";
import { AgentDot } from "./AgentDot";
import { CopyButton } from "./CopyButton";
import { ProvenanceRow } from "./EventCards";
import { ToolCallLinks } from "./toolCallLinks";
import { Button, DisclosureIcon, IdentityChip, type AuthorTone as ChipTone } from "./ui";

const CLAMP = 1600;

/** What a prompt is called in "Show prompt" and "Same system prompt as #2". */
function promptName(role: string): { noun: string; show: string } {
  if (role === "tool") return { noun: "tool result", show: "Show result" };
  return { noun: `${role} prompt`, show: "Show prompt" };
}

const CHIP_TONE: Record<AuthorTone, ChipTone> = { neutral: "agent", amber: "as", violet: "auditor", muted: "harness" };

function Addressing({ message }: { message: Message }) {
  if (message.kind === "channel") {
    const to = message.recipients.length ? message.recipients.join(", ") : null;
    const text = `${message.channel ? `#${message.channel}` : ""}${to ? ` → ${to}` : ""}`;
    return (
      <span className="msg-addr" title={text}>
        {text}
      </span>
    );
  }
  // the role, unless the author chip says it already (system, user, tool)
  const role = parseAuthor(message.author).label === message.role ? null : message.role;
  const text = [role, message.tool_call_id].filter(Boolean).join(" · ");
  return text ? <span className="msg-addr">{text}</span> : <span className="msg-addr" />;
}

function Rewrites({ rewrites }: { rewrites: Rewrite[] }) {
  return (
    <div className="msg-rewrites">
      {rewrites.map((rw, i) => (
        <div key={`${rw.revision}-${rw.sequence ?? i}`} className="msg-rewrite">
          <div className="msg-rewrite-head small">
            <IdentityChip kind="author" tone="as">
              auditor rewrite
            </IdentityChip>
            <span>
              {rw.recipients?.length ? (
                <>
                  <strong>{rw.recipients.join(", ")}</strong> saw this instead
                </>
              ) : (
                "every recipient saw this instead"
              )}
            </span>
            <IdentityChip kind="rev" revision={rw.revision} className="mono" />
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
  /** Inside the selected range of messages (`#msg-<from>-<to>`): outlined, and Copy link copies the range's. */
  inRange?: boolean;
  /** Inside the range of messages a share link was made for: outlined too. */
  sharedRange?: boolean;
  compact?: boolean;
  /** Absolute link to this message (or to the selected range it is in); shows a copy-link button when set. */
  permalink?: () => string;
  /** The message's `#seq` link was clicked; `extend` (a Shift-click) extends the selection to it. */
  onAnchor?: (seq: number, extend: boolean) => void;
  /** Extra controls shown at the end of the header. */
  actions?: ReactNode;
  /** A short context line under the header (e.g. where a replayed post came from). */
  note?: ReactNode;
  /** The message's tags, as a row of chips under its header (docs/specs/13-tags.md). */
  tags?: ReactNode;
  /** Highlighted quotes in the text (docs/specs/08-researcher-ux.md "Highlights board"). */
  marks?: QuoteMark[];
  /** Drawn along the card's edge: the highlight margin mark. */
  margin?: ReactNode;
  /** The author's agent mark (its hue in roster order and its initial; lib/authors.ts `authorMarks`): a dot in
   * the author chip. */
  mark?: AgentMark | null;
  /** The auditor's ops and seat turns folded onto this message (lib/revisions.ts `foldScaffolding`). */
  provenance?: Provenance;
  /** The seat agent, for the folded ops' off-seat note. */
  seat?: string | null;
  /** This prompt repeats message `repeatOf` word for word: it shows folded ("Same system prompt as #2"). */
  repeatOf?: number | null;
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

/** Who wrote a message, as its card names them: the author chip with the agent's hue dot. */
export function AuthorChip({ author: raw, mark }: { author: string; mark?: AgentMark | null }) {
  const author = parseAuthor(raw);
  return (
    <IdentityChip kind="author" tone={CHIP_TONE[author.tone]} title={raw}>
      <AgentDot mark={mark} />
      {author.label}
    </IdentityChip>
  );
}

export const MessageCard = memo(function MessageCard({ message, highlighted, inRange, sharedRange, compact, permalink, onAnchor, actions, note, tags, marks, margin, mark, provenance, seat, repeatOf }: MessageCardProps) {
  const [expanded, setExpanded] = useState(false);
  const links = useContext(ToolCallLinks);
  const author = parseAuthor(message.author);
  const rewrites = message.rewrites ?? [];
  // A system, user or tool message of the model chat folds to two lines of text ("Show prompt"; blank lines
  // aside); one that repeats an earlier prompt folds to a line naming it. A message with highlighted quotes
  // never folds: a jump from Notes or the board must land on its quote, not on a fold that hides it.
  const marked = Boolean(marks?.length);
  const prompt = isPrompt(message) && longPrompt(message.content) && !marked ? promptName(message.role) : null;
  const repeat = prompt && repeatOf !== null && repeatOf !== undefined ? repeatOf : null;
  const clamped = prompt !== null && !expanded;
  const long = !prompt && !marked && message.content.length > CLAMP;
  const content = clamped ? promptPreview(message.content) : long && !expanded ? `${message.content.slice(0, CLAMP)}…` : message.content;
  const label = `Message ${message.seq} by ${author.label}${rewrites.length ? ", rewritten by the auditor for some recipients" : ""}`;
  return (
    <article className={`msg msg-${author.tone}${rewrites.length ? " msg-rewritten" : ""}${highlighted ? " msg-highlight" : ""}${inRange || sharedRange ? " msg-in-range" : ""}${compact ? " msg-compact" : ""}`} aria-label={sharedRange ? `${label} (in the shared range)` : label}>
      <header className="msg-head">
        <a
          className="msg-seq mono"
          href={`#msg-${message.seq}`}
          onClick={(e) => {
            if (onAnchor && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              onAnchor(message.seq, e.shiftKey);
            }
          }}
          title={onAnchor ? "Link to this message; Shift-click another message's link to select the messages between" : "Link to this message"}
        >
          #{message.seq}
        </a>
        <AuthorChip author={message.author} mark={mark} />
        <Addressing message={message} />
        {message.revision !== null ? <IdentityChip kind="rev" revision={message.revision} className="mono msg-rev" /> : null}
        {permalink || actions ? (
          <span className="msg-actions">
            {permalink ? <CopyButton text={permalink} label={inRange ? "Copy range link" : "Copy link"} context={inRange ? undefined : `to message #${message.seq}`} className="msg-copy" icon /> : null}
            {actions}
          </span>
        ) : null}
      </header>
      {tags ? <div className="msg-tag-row">{tags}</div> : null}
      {margin}
      {provenance ? <ProvenanceRow provenance={provenance} seat={seat} /> : null}
      {note ? <p className="msg-note small">{note}</p> : null}
      {repeat !== null && clamped ? (
        <button type="button" className="msg-repeat small" onClick={() => setExpanded(true)} aria-expanded={false}>
          <DisclosureIcon />
          Same {prompt!.noun} as <span className="mono">#{repeat}</span>
        </button>
      ) : content ? (
        <div className={`msg-content${clamped ? " msg-clamp" : ""}`}>{marks?.length ? <Marked text={content} marks={marks} /> : content}</div>
      ) : null}
      {prompt && repeat === null ? (
        <Button variant="ghost" size="sm" className="msg-more" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          {expanded ? "Show less" : prompt.show}
        </Button>
      ) : prompt && expanded ? (
        <Button variant="ghost" size="sm" className="msg-more" onClick={() => setExpanded(false)} aria-expanded>
          Show less
        </Button>
      ) : long ? (
        <Button variant="ghost" size="sm" className="msg-more" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          {expanded ? "Show less" : `Show all (${message.content.length.toLocaleString()} chars)`}
        </Button>
      ) : null}
      {message.tool_calls.length ? (
        <ul className="tool-calls">
          {message.tool_calls.map((call, i) => (
            <li key={call.id ?? i}>
              <span className="mono small">
                <span className="tool-fn">{String(call.function ?? "tool")}</span>
                {call.id ? <span className="muted"> · {call.id}</span> : null}
              </span>
              {call.id && links.has(String(call.id)) ? (
                <Link className="tool-call-link small" to={links.get(String(call.id))!.to}>
                  {links.get(String(call.id))!.label}
                </Link>
              ) : null}
              <pre className="code">{pretty(call.arguments ?? {})}</pre>
            </li>
          ))}
        </ul>
      ) : null}
      {rewrites.length ? <Rewrites rewrites={rewrites} /> : null}
    </article>
  );
});
