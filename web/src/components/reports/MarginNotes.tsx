// A block's margin (docs/specs/16 §2.3 "Margin notes"): cosmos's checks against the logs as fixed labels and
// counted facts, and the block's thread count. They are simply there: no motion, nothing to hover. At most four
// show; the rest open in place behind `{n} more checks`.
import { blockNotes, figureParts, splitNotes, type Note } from "../../lib/writeup";
import type { Block } from "../../api";
import { ScopedLink, useInScope } from "../ScopedLink";
import { cx } from "../ui";

/** A line's text with its counted figures (`15/20`) set in mono. */
export function Figures({ text }: { text: string }) {
  const parts = figureParts(text);
  if (parts.length === 1) return <>{text}</>;
  return <>{parts.map((part, i) => (i % 2 ? <span key={i} className="mono">{part}</span> : part))}</>;
}

/** One note: the margin's, and a checked number's peek card (no links in it there, and no `onSelect`). */
export function MarginNote({ note, onSelect }: { note: Note; onSelect?: () => void }) {
  const inScope = useInScope();
  return (
    <div className={cx("margin-note", `margin-note-${note.tone}`, note.key === "t" && "margin-note-thread")}>
      {note.lines.map((line, i) => {
        const cls = line.lead ? "margin-note-lead" : "margin-note-line";
        if (line.select && onSelect) {
          return (
            <button key={i} type="button" className={cx("margin-note-link", cls)} onClick={onSelect}>
              {line.text}
            </button>
          );
        }
        if (line.href && inScope(line.href)) {
          return (
            <ScopedLink key={i} to={line.href} className={cx("margin-note-link", cls)}>
              {line.text}
            </ScopedLink>
          );
        }
        return (
          <span key={i} className={cls}>
            <Figures text={line.text} />
          </span>
        );
      })}
    </div>
  );
}

/** The notes of one block; nothing when it has none. `onSelect` selects the block (its thread line). */
export function MarginNotes({ block, onSelect }: { block: Block; onSelect: () => void }) {
  const { shown, more } = splitNotes(blockNotes(block));
  if (!shown.length) return null;
  return (
    <div className="margin-notes">
      {shown.map((n) => (
        <MarginNote key={n.key} note={n} onSelect={onSelect} />
      ))}
      {more.length ? (
        <details className="margin-notes-more" data-print-open="">
          <summary>
            {more.length} more {more.length === 1 ? "check" : "checks"}
          </summary>
          {more.map((n) => (
            <MarginNote key={n.key} note={n} onSelect={onSelect} />
          ))}
        </details>
      ) : null}
    </div>
  );
}
