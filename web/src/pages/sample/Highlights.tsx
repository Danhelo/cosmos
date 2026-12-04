// Highlights on the transcript (docs/specs/08-researcher-ux.md "Highlights board"): the floating Highlight
// button over a text selection (also opened by the `h` key, which dispatches `cosmos:highlight`), each
// message's highlight button and its margin mark in the row's gutter, and the list of the branch's highlights
// (Highlights here under the Threads tab's list, docs/specs/18 §2.2; the rail's Notes elsewhere).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import type { Highlight, MessageKind, ProjectTag } from "../../api";
import { HighlightCard, HighlighterIcon, type HighlightDraft } from "../../components/Highlights";
import type { AgentMark } from "../../lib/authors";
import { DisclosureIcon, Skeleton } from "../../components/ui";
import { plural } from "../../lib/format";
import { floatTop, inView, marginColors, selectionDraft, type SelectionDraft } from "../../lib/highlights";
import { HIGHLIGHT_EVENT, type HighlightRequest } from "../../lib/keys";
import { projectPath } from "../../lib/projects";

function elementOf(node: Node | null): Element | null {
  return node instanceof Element ? node : (node?.parentElement ?? null);
}

/** The seq of the transcript message a DOM node is in. */
function seqOf(node: Node | null): number | null {
  const row = elementOf(node)?.closest<HTMLElement>('.vrow[id^="msg-"]');
  const seq = row ? Number(row.id.slice(4)) : NaN;
  return Number.isInteger(seq) ? seq : null;
}

/** A message's own text element (not a rewrite's) that contains the node. */
function mainContent(node: Node | null): Element | null {
  const content = elementOf(node)?.closest(".msg-content");
  return content && content.parentElement?.classList.contains("msg") ? content : null;
}

/** The current selection inside `root` as a highlight draft, with the rectangle to place the button at. */
export function readSelection(root: Element | null, contentOf: (seq: number) => string | undefined): { draft: SelectionDraft; rect: DOMRect } | null {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const from = seqOf(range.startContainer);
  const to = seqOf(range.endContainer);
  if (from === null || to === null) return null;
  let offset: number | null = null;
  const content = mainContent(range.startContainer);
  if (content) {
    const before = document.createRange();
    before.selectNodeContents(content);
    before.setEnd(range.startContainer, range.startOffset);
    offset = before.toString().length;
  }
  const draft = selectionDraft(from, to, range.toString(), from === to ? contentOf(from) : undefined, offset);
  if (!draft) return null;
  const rects = range.getClientRects();
  const rect = rects.length ? rects[0]! : range.getBoundingClientRect();
  return { draft, rect };
}

const BUTTON_W = 112;

/**
 * The floating "Highlight" button over a selection in the transcript. It follows the selection, keeps it
 * when pressed, and opens the dialog; the `h` key does the same through `cosmos:highlight`, and without a
 * selection hands the message(s) it names to `onRequest`.
 */
export function SelectionHighlighter({ root, contentOf, onHighlight, onRequest }: { root: RefObject<HTMLElement>; contentOf: (seq: number) => string | undefined; onHighlight: (draft: SelectionDraft) => void; onRequest?: (request: HighlightRequest) => void }) {
  const [shown, setShown] = useState<{ draft: SelectionDraft; top: number; left: number } | null>(null);
  const frame = useRef(0);
  const read = useCallback(() => readSelection(root.current, contentOf), [root, contentOf]);
  useEffect(() => {
    const update = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const found = read();
        if (!found) {
          setShown(null);
          return;
        }
        const { rect } = found;
        const touch = window.matchMedia("(pointer: coarse)").matches;
        const view = window.visualViewport;
        const screenBottom = view ? view.offsetTop + view.height : window.innerHeight;
        const dock = document.querySelector(".rail-dock")?.getBoundingClientRect();
        const top = floatTop(rect, touch, screenBottom, dock && dock.height ? dock.top : null);
        const left = Math.min(Math.max(8, rect.left + Math.min(rect.width, 240) / 2 - BUTTON_W / 2), window.innerWidth - BUTTON_W - 8);
        setShown({ draft: found.draft, top, left });
      });
    };
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [read]);
  useEffect(() => {
    const onKeyEvent = (event: Event) => {
      const found = read();
      if (found) return onHighlight(found.draft);
      const request = (event as CustomEvent<HighlightRequest | null>).detail;
      if (request && onRequest) onRequest(request);
    };
    window.addEventListener(HIGHLIGHT_EVENT, onKeyEvent);
    return () => window.removeEventListener(HIGHLIGHT_EVENT, onKeyEvent);
  }, [read, onHighlight, onRequest]);
  if (!shown) return null;
  return (
    <button
      type="button"
      className="btn btn-small hl-float"
      style={{ top: shown.top, left: shown.left }}
      onMouseDown={(e) => e.preventDefault()} // keep the selection
      onClick={() => {
        onHighlight(shown.draft);
        setShown(null);
      }}
      title="Save the selected text as a highlight (h)"
    >
      <HighlighterIcon />
      Highlight
      <kbd className="hide-sm">h</kbd>
    </button>
  );
}

/** A message's highlight button: highlight it (or the text selected in it), and how many highlights it has. */
export function MessageHighlightButton({ seq, count, onHighlight }: { seq: number; count: number; onHighlight: (seq: number) => void }) {
  return (
    <button
      type="button"
      className={`btn btn-ghost btn-small msg-hl${count ? " has-highlights" : ""}`}
      onMouseDown={(e) => e.preventDefault()} // a selection in the message stays, and becomes the quote
      onClick={(e) => {
        onHighlight(seq);
        // the mousedown kept focus where it was: take it, so the dialog gives it back here
        e.currentTarget.focus({ preventScroll: true });
      }}
      aria-label={count ? `${plural(count, "highlight")} on message #${seq}; highlight it again` : `Highlight message #${seq}`}
      title={count ? `${plural(count, "highlight")} here. Select text first to quote just that.` : "Highlight this message (select text first to quote just that)"}
    >
      <HighlighterIcon />
      {count ? <span>{count}</span> : null}
    </button>
  );
}

/** The stripe along a highlighted message's edge: a stack of its highlights' tag colours, as the text marks them. */
export function HighlightMargin({ items, seq, vocabulary }: { items: Highlight[]; seq: number; vocabulary?: readonly ProjectTag[] }) {
  const colors = marginColors(items, seq, vocabulary);
  if (!colors.length) return null;
  const tags = [...new Set(items.flatMap((h) => h.tags))];
  return (
    <span className="hl-margin" title={`${plural(items.length, "highlight")}${tags.length ? `: ${tags.join(", ")}` : ""}`} aria-hidden="true">
      {colors.map((color) => (
        <span key={color} className={`hl-margin-seg tag-${color}`} />
      ))}
    </span>
  );
}

export interface HighlightsBlockProps {
  project: string | undefined;
  items: Highlight[] | undefined;
  error?: Error;
  branchKey: string;
  kind: MessageKind;
  agent: string | null;
  vocabulary?: readonly ProjectTag[];
  onJump: (h: Highlight) => void;
  onEdit: (h: Highlight) => void;
  onChanged: () => void;
  /** Who wrote a highlight's first message, for the chip on its quote. */
  quoteBy?: (h: Highlight) => { author: string; mark?: AgentMark | null } | undefined;
  /** Under a heading of its own (Highlights here): the list without the block's disclosure. */
  bare?: boolean;
}

/** The highlights on this view of the transcript, and how many are elsewhere: a disclosure of its own, or `bare`
 * under the Highlights here heading. */
export function HighlightsBlock({ project, items, error, branchKey, kind, agent, vocabulary, onJump, onEdit, onChanged, quoteBy, bare = false }: HighlightsBlockProps) {
  const here = (items ?? []).filter((h) => inView(h, branchKey, kind, agent)).sort((a, b) => a.seq_from - b.seq_from || a.id - b.id);
  const elsewhere = (items ?? []).length - here.length;
  const ref = useRef<HTMLDetailsElement>(null);
  // a new highlight opens the block again
  const count = here.length;
  const seen = useRef(count);
  useLayoutEffect(() => {
    if (count > seen.current && ref.current) ref.current.open = true;
    seen.current = count;
  }, [count]);
  const list = (
    <>
      {error ? <p className="error-text small">{error.message}</p> : null}
      {items && !here.length ? (
        <p className="muted small hl-empty">
          Select text in a message and press <strong>Highlight</strong> (or <kbd>h</kbd>) to keep it, with tags and a note, on the project&apos;s board.
        </p>
      ) : null}
      {here.length ? (
        <ol className="hl-side-list">
          {here.map((h) => (
            <li key={h.id}>
              <HighlightCard item={h} vocabulary={vocabulary} compact onOpen={onJump} onEdit={onEdit} onChanged={onChanged} quoteBy={quoteBy?.(h)} />
            </li>
          ))}
        </ol>
      ) : null}
      {/* the foot comes with the list: drawn alone first, it moved down under the list when the list came */}
      {items || error ? <p className="small hl-block-foot">
        {elsewhere ? <span className="muted">{plural(elsewhere, "more highlight")} on other branches or views of this sample. </span> : null}
        {project ? <Link to={projectPath(project, `/highlights`)}>Open the board</Link> : null}
      </p> : <Skeleton variant="rows" rows={1} label="Loading the highlights" />}
    </>
  );
  if (bare) return <div className="hl-block hl-block-bare">{list}</div>;
  return (
    <details ref={ref} open className="side-block hl-block">
      <summary>
        <DisclosureIcon />
        Highlights{items ? ` (${here.length})` : ""}
      </summary>
      {list}
    </details>
  );
}

/** A draft for the dialog from a selection or a whole message. */
export function toDialogDraft(sampleId: number, branchKey: string, place: string, draft: SelectionDraft | { seqFrom: number; seqTo: number; quote: string; start: number | null; end: number | null }): HighlightDraft {
  return {
    sample_id: sampleId,
    branch_key: branchKey,
    seq_from: draft.seqFrom,
    seq_to: draft.seqTo,
    quote: draft.quote,
    quote_start: draft.start,
    quote_end: draft.end,
    place,
  };
}
