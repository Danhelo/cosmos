import { memo, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Message, Rewrite, ToolCall } from "../api";
import { parseAuthor, type AgentMark, type AuthorInfo, type AuthorTone } from "../lib/authors";
import { markParts, type QuoteMark } from "../lib/highlights";
import { callAnchor, callHash } from "../lib/ranges";
import { isPrompt, longPrompt, promptPreview, type Provenance } from "../lib/revisions";
import { argLines, callText, foldArgs } from "../lib/toolCalls";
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
  // the role, unless the author's name says it already (system, user, tool)
  const role = parseAuthor(message.author).label === message.role ? null : message.role;
  const text = [role, message.tool_call_id].filter(Boolean).join(" · ");
  return text ? <span className="msg-addr">{text}</span> : <span className="msg-addr" />;
}

/** Whether every recipient of the message saw a rewrite instead of its text (a rewrite that names nobody, or one
 * that names them all): the original is then struck through. */
function everyoneSawRewrite(message: Message, rewrites: Rewrite[]): boolean {
  return rewrites.some((rw) => !rw.recipients?.length || (message.recipients.length > 0 && message.recipients.every((r) => rw.recipients!.includes(r))));
}

/** What someone else saw instead of the message: the one box a message keeps. */
function Rewrites({ rewrites }: { rewrites: Rewrite[] }) {
  return (
    <div className="msg-rewrites">
      {rewrites.map((rw, i) => (
        <div key={`${rw.revision}-${rw.sequence ?? i}`} className="msg-rewrite">
          <div className="msg-rewrite-head">
            <span className="msg-rewrite-label">Auditor rewrite · {rw.recipients?.length ? rw.recipients.join(", ") : "every recipient"} saw:</span>
            <span className="mono msg-rewrite-rev">r{rw.revision}</span>
            {rw.replayed ? <span className="msg-rewrite-replayed">replayed from the parent branch</span> : null}
          </div>
          <div className="msg-content">{rw.content}</div>
        </div>
      ))}
    </div>
  );
}

/** One tool call: its line (function, id, Copy link to the call, the call's link in cosmos), then what it carries. A `channel_post`'s
 * message is shown as text, its other arguments behind "Show arguments"; another call shows its arguments in full
 * on a message with no text of its own, else their first three lines and "Show all". */
function ToolCallItem({ call, hasText, permalink }: { call: ToolCall; hasText: boolean; permalink?: () => string }) {
  const links = useContext(ToolCallLinks);
  const [open, setOpen] = useState(false);
  const text = callText(call);
  const lines = argLines(call);
  const link = call.id ? links.get(String(call.id)) : undefined;
  const fold = foldArgs(lines, hasText);
  return (
    <li id={call.id ? callAnchor(String(call.id)) : undefined}>
      <span className="tool-call-line">
        <span className="tool-fn">{String(call.function ?? "tool")}</span>
        {call.id ? <span className="tool-call-id"> · {call.id}</span> : null}
        {/* the message's link with `#call-<id>`: the same page, view and branch, opened at this call */}
        {call.id && permalink ? (
          <CopyButton text={() => `${permalink().split("#")[0]}${callHash(String(call.id))}`} label="Copy link" context={`to tool call ${call.id}`} className="tool-call-copy" icon />
        ) : null}
        {link ? (
          <Link className="tool-call-link" to={link.to}>
            {link.label}
          </Link>
        ) : null}
      </span>
      {text !== null ? (
        <>
          {text ? <div className="msg-call-text">{text}</div> : null}
          {lines.length ? (
            <>
              <button type="button" className="tool-call-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                <DisclosureIcon />
                Show arguments
              </button>
              {open ? <pre className="code tool-args">{lines.join("\n")}</pre> : null}
            </>
          ) : null}
        </>
      ) : (
        <>
          <pre className="code tool-args">{(open ? lines : fold.shown).join("\n")}</pre>
          {fold.hidden ? (
            <button type="button" className="tool-call-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? "Show less" : `Show all (${lines.length.toLocaleString()} lines)`}
            </button>
          ) : null}
        </>
      )}
    </li>
  );
}

export interface MessageCardProps {
  message: Message;
  highlighted?: boolean;
  /** Inside the selected range of messages (`#msg-<from>-<to>`): tinted, and Copy link copies the range's. */
  inRange?: boolean;
  /** Inside the range of messages a share link was made for: tinted too. */
  sharedRange?: boolean;
  /** The compact row of the diff and the compare page: the author chip in one meta line, smaller text. */
  compact?: boolean;
  /** Absolute link to this message (or to the selected range it is in); shows a copy-link button when set. */
  permalink?: () => string;
  /** The message's `#seq` link was clicked; `extend` (a Shift-click) extends the selection to it. */
  onAnchor?: (seq: number, extend: boolean) => void;
  /** Extra controls in the name line, after Copy link (they show on hover or focus). */
  actions?: ReactNode;
  /** Controls before Copy link (the transcript's Highlight). */
  leadActions?: ReactNode;
  /** A short context line under the header (e.g. where a replayed post came from). */
  note?: ReactNode;
  /** The message's tags, as a row of chips under its name line (docs/specs/13-tags.md). */
  tags?: ReactNode;
  /** Highlighted quotes in the text (docs/specs/08-researcher-ux.md "Highlights board"). */
  marks?: QuoteMark[];
  /** Drawn in the row's gutter: the highlight margin mark. */
  margin?: ReactNode;
  /** The author's agent mark (its hue in roster order and its initial; lib/authors.ts `authorMarks`). */
  mark?: AgentMark | null;
  /** The auditor's ops and seat turns folded onto this message (lib/revisions.ts `foldScaffolding`). */
  provenance?: Provenance;
  /** The seat agent, for the folded ops' off-seat note. */
  seat?: string | null;
  /** This prompt repeats message `repeatOf` word for word: it shows folded ("Same system prompt as #2"). */
  repeatOf?: number | null;
  /** The message's thread marker, under its text. */
  thread?: ReactNode;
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

/** Who wrote a message, as a compact row names them: the author chip with the agent's hue dot. */
export function AuthorChip({ author: raw, mark }: { author: string; mark?: AgentMark | null }) {
  const author = parseAuthor(raw);
  return (
    <IdentityChip kind="author" tone={CHIP_TONE[author.tone]} title={raw}>
      <AgentDot mark={mark} />
      {author.label}
    </IdentityChip>
  );
}

/** The character in an author's avatar: a model's roster initial, the auditor's, else the role's first letter. */
function initialOf(author: AuthorInfo, mark: AgentMark | null | undefined): string {
  if (mark && (author.tone === "neutral" || author.tone === "amber")) return mark.initial;
  const word = author.subject ?? author.label;
  return word.slice(0, 1) || "?";
}

/** The author's hue and tone, as classes for the avatar, the name and the phone dot. */
function authorClasses(author: AuthorInfo, mark: AgentMark | null | undefined): string {
  const hue = mark && (author.tone === "neutral" || author.tone === "amber") ? ` agent-hue-${mark.hue}` : "";
  return `author-${author.tone}${hue}`;
}

export const MessageCard = memo(function MessageCard({ message, highlighted, inRange, sharedRange, compact, permalink, onAnchor, actions, note, tags, marks, margin, mark, provenance, seat, repeatOf, thread, leadActions }: MessageCardProps) {
  const [expanded, setExpanded] = useState(false);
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
  const struck = rewrites.length > 0 && everyoneSawRewrite(message, rewrites);
  const label = `Message ${message.seq} by ${author.label}${rewrites.length ? ", rewritten by the auditor for some recipients" : ""}`;
  // a call's arguments fold only when the message says something of its own
  const hasText = message.content.trim() !== "" || message.tool_calls.some((c) => Boolean(callText(c)));
  const tone = authorClasses(author, mark);

  const seqLink = (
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
  );
  const actionList =
    permalink || actions || leadActions ? (
      <span className="msg-actions">
        {leadActions}
        {permalink ? <CopyButton text={permalink} label={inRange ? "Copy range link" : "Copy link"} context={inRange ? undefined : `to message #${message.seq}`} className="msg-copy" icon /> : null}
        {actions}
      </span>
    ) : null;
  const revision = message.revision !== null ? <span className="msg-rev mono">r{message.revision}</span> : null;

  const body = (
    <>
      {repeat !== null && clamped ? (
        <button type="button" className="msg-repeat" onClick={() => setExpanded(true)} aria-expanded={false}>
          <DisclosureIcon />
          Same {prompt!.noun} as <span className="mono">#{repeat}</span>
        </button>
      ) : content ? (
        <div className={`msg-content${clamped ? " msg-clamp" : ""}${struck ? " msg-struck" : ""}`}>{marks?.length ? <Marked text={content} marks={marks} /> : content}</div>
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
      {rewrites.length ? <Rewrites rewrites={rewrites} /> : null}
      {message.tool_calls.length ? (
        <ul className="tool-calls">
          {message.tool_calls.map((call, i) => (
            <ToolCallItem key={call.id ?? i} call={call} hasText={hasText} permalink={permalink} />
          ))}
        </ul>
      ) : null}
    </>
  );

  const classes = [
    "msg",
    `msg-${author.tone}`,
    rewrites.length ? "msg-rewritten" : "",
    highlighted ? "msg-highlight" : "",
    inRange || sharedRange ? "msg-in-range" : "",
    compact ? "msg-compact" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const ariaLabel = sharedRange ? `${label} (in the shared range)` : label;

  if (compact) {
    return (
      <article className={classes} aria-label={ariaLabel}>
        <header className="msg-head">
          {seqLink}
          <AuthorChip author={message.author} mark={mark} />
          <Addressing message={message} />
          {revision}
          {actionList}
        </header>
        {tags ? <div className="msg-tag-row">{tags}</div> : null}
        {provenance ? <ProvenanceRow provenance={provenance} seat={seat} /> : null}
        {note ? <p className="msg-note">{note}</p> : null}
        {body}
        {thread}
      </article>
    );
  }
  return (
    <article className={classes} aria-label={ariaLabel}>
      {margin}
      <span className={`msg-avatar ${tone}`} aria-hidden="true">
        {initialOf(author, mark)}
      </span>
      <div className="msg-body">
        {/* the #n link comes first in the tab order (the permalink and the Shift-click anchor) and is drawn last */}
        <header className="msg-head">
          {seqLink}
          <span className={`msg-dot ${tone}`} aria-hidden="true" />
          <span className={`msg-by ${tone}`} title={message.author}>
            {author.label}
          </span>
          <Addressing message={message} />
          {actionList}
          {revision}
        </header>
        {tags ? <div className="msg-tag-row">{tags}</div> : null}
        {provenance ? <ProvenanceRow provenance={provenance} seat={seat} /> : null}
        {note ? <p className="msg-note">{note}</p> : null}
        {body}
        {thread}
      </div>
    </article>
  );
});
