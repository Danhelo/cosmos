import type { DiffRow, DiffStatus, Message } from "../api";
import { effectiveStatus, STATUS_LABEL } from "../lib/diff";
import { MessageCard } from "./MessageCard";
import { ScopedLink, useInScope } from "./ScopedLink";
import { buttonClass } from "./ui";

/** Where a side's "open" link goes: the message in its own transcript (none outside a share link's scope). */
export type OpenLink = (message: Message) => { href: string; title: string };

/** A message author's agent hue on one side (lib/authors.ts `authorHues` of that side's roster). */
export type HueOf = (author: string) => number | null;

const MARK: Record<DiffStatus, string> = { same: "=", changed: "≠", left_only: "‹", right_only: "›" };

function Side({ message, side, open, hue }: { message: Message | null; side: "A" | "B"; open: OpenLink; hue?: HueOf }) {
  const inScope = useInScope();
  const link = message ? open(message) : null;
  return (
    <div className={`diff-cell diff-${side.toLowerCase()}`}>
      <span className="diff-side-label">{side}</span>
      {message && link ? (
        <MessageCard
          message={message}
          compact
          hue={hue?.(message.author)}
          actions={
            inScope(link.href) ? (
              <ScopedLink className={`${buttonClass({ variant: "ghost", size: "sm" })} msg-open`} to={link.href} title={link.title}>
                open
              </ScopedLink>
            ) : null
          }
        />
      ) : (
        <div className="diff-blank">no message</div>
      )}
    </div>
  );
}

/** One aligned row of two transcripts (the branch diff and the compare page): A, the status gutter, B. */
export function DiffRowView({ row, openA, openB, hueA, hueB }: { row: DiffRow; openA: OpenLink; openB: OpenLink; hueA?: HueOf; hueB?: HueOf }) {
  const status = effectiveStatus(row);
  return (
    <div className={`diff-row diff-${status}`}>
      {/* narrow screens hide the gutter; this carries the row status there instead */}
      <div className="diff-row-status small">
        <span aria-hidden="true">{MARK[status]}</span> {STATUS_LABEL[status]}
      </div>
      <Side message={row.left} side="A" open={openA} hue={hueA} />
      <div className="diff-gutter" title={STATUS_LABEL[status]}>
        <span className="sr-only">{STATUS_LABEL[status]}</span>
        <span aria-hidden="true">{MARK[status]}</span>
      </div>
      <Side message={row.right} side="B" open={openB} hue={hueB} />
    </div>
  );
}
