// A citation chip as threads, agents' answers and trace steps draw it, with the evidence peek on a message
// (RULINGS seventh round): hover or focus the chip and the message shows as a card, who wrote it in the
// transcript's own words (an auditor-written message says so), its place, and its text; a click still opens it.
import { useContext, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { MessageAt } from "../api";
import { ReaderContext, useReader, useShare } from "../hooks";
import { parseAuthor, type AuthorTone } from "../lib/authors";
import type { Citation } from "../lib/markdown/links";
import { cachedMessage, keptMessage, placeKind, type MessagePlace, type MessageSource } from "../lib/messagePeek";
import { defaultBranch } from "../lib/tree";
import { CitationChip, IdentityChip, PeekLoad, type AuthorTone as ChipTone } from "./ui";

const CHIP_TONE: Record<AuthorTone, ChipTone> = { neutral: "agent", amber: "as", violet: "auditor", muted: "harness" };

/** `CitationChip`, with a message's evidence peek where it may show one. */
export function CiteChip({ citation, label, onCitation }: { citation: Citation; label?: string; onCitation?: (c: Citation) => boolean }) {
  const peek = useMessagePeek(citation, label ?? citation.label, onCitation);
  return <CitationChip citation={citation} label={label} onCitation={onCitation} peek={peek} />;
}

/** The sample page a path opens (`/samples/<id>`, or a share link's), if any. */
function pageSample(pathname: string): number | null {
  const m = pathname.match(/\/samples\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * The peek of a message citation, or undefined: none for other citations, in a blind frame (a judge audit's
 * item, the blind review's run frame), or where a click jumps to the message in the page itself (the sample's
 * own transcript, whose message is already there to read).
 */
function useMessagePeek(c: Citation, place: string, onCitation?: (c: Citation) => boolean): (() => ReactNode) | undefined {
  const reader = useReader();
  const share = useShare();
  const frame = useContext(ReaderContext);
  const { pathname } = useLocation();
  if (c.kind !== "message" || c.sample === undefined || c.seq === undefined || frame) return undefined;
  if (onCitation && pageSample(pathname) === c.sample) return undefined;
  const at: MessagePlace = { sample: c.sample, branch: c.branch ?? null, seq: c.seq, kind: placeKind(c.href) };
  const source: MessageSource<MessageAt> = {
    key: share?.token ?? "",
    message: (sample, branch, seq, kind, signal) => reader.message(sample, branch, seq, kind, signal),
    defaultBranch: (sample, signal) => reader.sample(sample, signal).then((d) => defaultBranch(d.branches) ?? "branch-0"),
  };
  return () => {
    const kept = keptMessage(source, at);
    return (
      <div className="peek-message">
        {kept ? (
          <MessagePeekCard message={kept} place={place} />
        ) : (
          <PeekLoad load={(signal) => cachedMessage(source, at, signal)} failed={<span className="peek-message-failed">Message not available</span>}>
            {(m) => <MessagePeekCard message={m} place={place} />}
          </PeekLoad>
        )}
      </div>
    );
  };
}

/** The card: the author as the transcript names them, the place, then the text as the transcript shows it (plain
 * text), cut at six lines; a text the server cut ends in an ellipsis. A post the auditor rewrote for some of its
 * recipients says so in the transcript's own words, since what they saw is not this text. */
export function MessagePeekCard({ message, place }: { message: MessageAt; place: string }) {
  const author = parseAuthor(message.author);
  const calls = message.tool_calls.map((call) => call.function).filter(Boolean);
  const text = message.content.trim() ? message.content : calls.join(", ");
  return (
    <>
      <span className="peek-message-head">
        <IdentityChip kind="author" tone={CHIP_TONE[author.tone]}>
          {author.label}
        </IdentityChip>
        {message.rewrites?.length ? (
          <IdentityChip kind="author" tone="as">
            Auditor rewrite
          </IdentityChip>
        ) : null}
        <span className="peek-message-place mono">{place}</span>
      </span>
      {text ? (
        <span className={message.content.trim() ? "peek-message-text" : "peek-message-text mono"}>
          {text}
          {message.truncated ? "…" : null}
        </span>
      ) : null}
    </>
  );
}
