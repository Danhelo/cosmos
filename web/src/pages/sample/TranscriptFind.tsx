// Find in the transcript: a box that searches every loaded message of the view (the list is virtualised, so the
// browser's own find sees only the rows on screen), counts the matches, steps through them and marks them.
// Ctrl+F (⌘F) opens it while the transcript has focus, and the toolbar's search button does too; Ctrl+F inside the
// box hands over to the browser's own find. The matched words are painted with the CSS Custom Highlight API where
// the browser has it; the current match's row is outlined everywhere.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Message } from "../../api";
import { Button, Icon } from "../../components/ui";
import type { TranscriptItem } from "../../lib/revisions";
import { findMatches, firstMatchFrom, matchLabel, occurrences, stepMatch } from "../../lib/transcriptFind";

export interface TranscriptFind {
  open: boolean;
  query: string;
  /** The matches' positions in the transcript's items. */
  matches: number[];
  /** Which match is current (an index into `matches`), or -1. */
  current: number;
  /** The current match's item position and a counter that moves on every step, for the list to scroll to. */
  target: { index: number; tick: number } | null;
  /** The current match's item key (its row is outlined). */
  currentKey: string | null;
  inputRef: RefObject<HTMLInputElement>;
  show: () => void;
  close: () => void;
  setQuery: (query: string) => void;
  step: (delta: 1 | -1) => void;
}

/** Whether a key press is the find chord: Ctrl+F, or ⌘F on a Mac, with nothing else held. */
export function isFindChord(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
}

/**
 * The find box's state over `items`. `root` is the transcript: Ctrl+F opens the box while focus is in it, or on
 * nothing in particular (the page's body or `main`); `from` is the item the reader is at, where a new query
 * starts. A new view (`viewKey`) keeps the query and starts again from the top.
 */
export function useTranscriptFind(items: readonly TranscriptItem[], root: RefObject<HTMLElement>, from: number, viewKey: string): TranscriptFind {
  const [open, setOpen] = useState(false);
  const [query, setQueryState] = useState("");
  const [current, setCurrent] = useState(-1);
  const [tick, setTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const texts = useMemo(() => new WeakMap<Message, string>(), []);
  const matches = useMemo(() => (open ? findMatches(items, query, texts) : []), [open, items, query, texts]);
  const fromRef = useRef(from);
  fromRef.current = from;

  useEffect(() => {
    setCurrent(-1);
  }, [viewKey]);
  // a query typed (or the list grown, a long transcript's rest arriving) keeps a current match in range
  useEffect(() => {
    setCurrent((c) => (c >= matches.length ? matches.length - 1 : c));
  }, [matches.length]);

  const [asked, setAsked] = useState(0);
  const show = useCallback(() => {
    setOpen(true);
    setAsked((n) => n + 1);
  }, []);
  // focus in the box once it is drawn, before the next key arrives; what is there is selected, as the browser's
  // find does
  useLayoutEffect(() => {
    if (!asked) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [asked]);
  const close = useCallback(() => {
    setOpen(false);
    setCurrent(-1);
  }, []);
  const setQuery = useCallback(
    (next: string) => {
      setQueryState(next);
      const found = findMatches(items, next, texts);
      const at = firstMatchFrom(found, Math.max(0, fromRef.current));
      setCurrent(at);
      if (at >= 0) setTick((t) => t + 1);
    },
    [items, texts],
  );
  const step = useCallback(
    (delta: 1 | -1) => {
      setCurrent((c) => stepMatch(matches.length, c, delta));
      setTick((t) => t + 1);
    },
    [matches.length],
  );

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isFindChord(e) || e.defaultPrevented) return;
      const active = document.activeElement;
      // the second Ctrl+F, from inside the box: the browser's own find
      if (active && active === inputRef.current) return;
      const inTranscript = !active || active === document.body || active.id === "main" || Boolean(root.current?.contains(active));
      if (!inTranscript) return;
      e.preventDefault();
      show();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [root, show]);

  const index = current >= 0 ? matches[current] : undefined;
  const item = index === undefined ? undefined : items[index];
  return {
    open,
    query,
    matches,
    current,
    target: index === undefined ? null : { index, tick },
    currentKey: item?.key ?? null,
    inputRef,
    show,
    close,
    setQuery,
    step,
  };
}

/** The find box: the query, "3 of 12", previous and next, and close. Enter goes to the next match, Shift+Enter to
 * the previous, Escape closes it and gives focus back to the transcript. */
export function FindBar({ find, onClosed }: { find: TranscriptFind; onClosed?: () => void }) {
  const label = matchLabel(find.query, find.matches.length, find.current);
  const none = find.matches.length === 0;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!none) find.step(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      // before the range, the side panel or reading mode hear it
      e.preventDefault();
      e.stopPropagation();
      find.close();
      onClosed?.();
    }
  };
  return (
    <div className="transcript-find" role="search" aria-label="Find in this transcript">
      <Icon name="search" size={14} className="transcript-find-icon" aria-hidden="true" />
      <input
        ref={find.inputRef}
        type="search"
        className="transcript-find-input"
        aria-label="Find in this transcript"
        placeholder="Find in this transcript"
        value={find.query}
        onChange={(e) => find.setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck={false}
      />
      <span className="transcript-find-count num" role="status" aria-live="polite">
        {label}
      </span>
      <Button size="sm" variant="ghost" icon="arrow-up" iconOnly aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={none} onClick={() => find.step(-1)} />
      <Button size="sm" variant="ghost" icon="arrow-down" iconOnly aria-label="Next match" title="Next match (Enter)" disabled={none} onClick={() => find.step(1)} />
      <Button
        size="sm"
        variant="ghost"
        icon="x"
        iconOnly
        aria-label="Close find"
        title="Close (Esc)"
        onClick={() => {
          find.close();
          onClosed?.();
        }}
      />
    </div>
  );
}

const ALL = "transcript-find";
const CURRENT = "transcript-find-current";

/** Whether this browser can paint text ranges without changing the DOM (the CSS Custom Highlight API). */
function highlightsSupported(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

/**
 * Paints the query's occurrences in the rows the list has drawn (`.vlist` under `root`), and those of the current
 * match's row (`currentKey`) in the current colour; again whenever the list draws other rows. Nothing where the
 * browser lacks the Custom Highlight API: the row outline still shows where the match is.
 */
export function useFindHighlights(root: RefObject<HTMLElement>, query: string, currentKey: string | null, enabled: boolean): void {
  const needle = enabled ? query.trim().toLowerCase() : "";
  useEffect(() => {
    const el = root.current;
    if (!needle || !el || !highlightsSupported()) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const all: Range[] = [];
      const now: Range[] = [];
      for (const list of el.querySelectorAll<HTMLElement>(".vlist")) {
        const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          const spots = occurrences(text, needle);
          if (!spots.length) continue;
          const row = node.parentElement?.closest<HTMLElement>(".vrow");
          const isCurrent = currentKey !== null && row?.dataset.key === currentKey;
          for (const [start, end] of spots) {
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, end);
            (isCurrent ? now : all).push(range);
          }
        }
      }
      CSS.highlights.set(ALL, new Highlight(...all));
      CSS.highlights.set(CURRENT, new Highlight(...now));
    };
    paint();
    const observer = new MutationObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(paint);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      CSS.highlights.delete(ALL);
      CSS.highlights.delete(CURRENT);
    };
  }, [root, needle, currentKey]);
}
