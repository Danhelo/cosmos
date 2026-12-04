// The evidence peek (RULINGS seventh round): hover a trigger, or focus it from the keyboard, and a small card
// shows what is behind it, without leaving the page; a click still opens it. One card at a time, nothing
// focusable in it, closed by Escape, a scroll, a resize or leaving it (WCAG 1.4.13: dismissible, hoverable,
// persistent). None on touch: a tap opens the evidence. lib/peek.ts holds the placement and the steps.
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { anchorBox, PEEK_CLOSED, peekStep, peekWarm, placePeek, type PeekEvent, type PeekPhase, type PeekState } from "../../lib/peek";
import { restoringFocus } from "../../lib/scrollMemory";

interface Slot {
  close: () => void;
  /** Open on keyboard focus: a pointer passing over another trigger does not take its place at once. */
  focused: () => boolean;
}
/** The one open card (one at a time), and when the last one the pointer held closed (the warm window). */
let openSlot: Slot | null = null;
let lastClosedAt = Number.NEGATIVE_INFINITY;

/** Spread onto the trigger: a link that opens the evidence on click. */
export interface PeekTriggerProps {
  onPointerEnter: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
  "aria-describedby"?: string;
}

const shownPhase = (p: PeekPhase) => p === "open" || p === "closing";

function setVar(el: HTMLElement, name: string, value: string) {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/**
 * A card on hover intent (400ms; at once within 300ms of another) or keyboard focus over the trigger the props
 * are spread on. `card` runs only while the card is open, so a page of many triggers renders no card content;
 * it may return `<PeekLoad>` for content that must be fetched. Render `layer` beside the trigger: it is null
 * while closed, and portalled to the body while open. The trigger keeps its own name; the card is its
 * description (role tooltip, aria-describedby) and must hold nothing focusable, and the trigger should carry no
 * native title, so there are never two tooltips.
 */
export function usePeek(card: () => ReactNode): { trigger: PeekTriggerProps; layer: ReactNode } {
  const id = useId();
  const [phase, setPhase] = useState<PeekPhase>("closed");
  const state = useRef<PeekState>(PEEK_CLOSED);
  const timer = useRef<number | undefined>(undefined);
  const triggerEl = useRef<HTMLElement | null>(null);
  const pointerY = useRef<number | null>(null);
  const cardEl = useRef<HTMLDivElement>(null);
  const place = useRef<() => boolean>(() => false);
  /** The side the open card stands on, kept while it is placed again (null while closed). */
  const side = useRef<"below" | "above" | null>(null);
  const self = useRef<Slot>({ close: () => {}, focused: () => false }).current;

  const send = (event: PeekEvent) => {
    const prev = state.current;
    const { state: next, wait } = peekStep(prev, event);
    state.current = next;
    if (wait !== null || (next.phase !== "opening" && next.phase !== "closing")) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (wait !== null) timer.current = window.setTimeout(() => send({ type: "timer" }), wait);
    const was = shownPhase(prev.phase);
    const is = shownPhase(next.phase);
    if (is && !was) {
      const other = openSlot;
      openSlot = self;
      if (other && other !== self) other.close();
    }
    if (was && !is) {
      // the warm window is for a pointer moving along triggers, not for a card that keyboard focus held
      if (!prev.focused) lastClosedAt = performance.now();
      if (openSlot === self) openSlot = null;
    }
    setPhase(next.phase);
  };
  self.close = () => send({ type: "away" });
  self.focused = () => state.current.focused;

  const shown = shownPhase(phase);

  // placed before paint, from the trigger's line and the card's size; again when the card's size or the layout
  // around the trigger changes (content that loads, a column that moves). A scroll closes a card opened by the pointer; one on a focused trigger is placed again
  // (the browser scrolls a focused trigger into view), and closes once its trigger has left the window.
  useLayoutEffect(() => {
    const el = cardEl.current;
    const trigger = triggerEl.current;
    if (!shown) side.current = null;
    if (!shown || !el || !trigger) return;
    place.current = () => {
      const rects = Array.from(trigger.getClientRects(), (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
      const anchor = anchorBox(rects, pointerY.current);
      if (!anchor) return false;
      const room = { width: document.documentElement.clientWidth, height: window.innerHeight };
      if (anchor.bottom < 0 || anchor.top > room.height) return false;
      // the card's own height: without the cap of the room it was last placed in (its CSS then falls back to the
      // card's tallest), or a card that has grown past that room would still measure as fitting it
      el.style.removeProperty("--peek-max-h");
      const height = el.offsetHeight;
      // while its content loads (PeekLoad) the side is chosen for the tallest the content's box may become, its
      // max-height, so the card stands on one side from the first paint to the landed content
      const loading = el.querySelector<HTMLElement>(".peek-loading")?.parentElement;
      const tallest = loading && loading !== el ? Number.parseFloat(getComputedStyle(loading).maxHeight) : Number.NaN;
      const grows = loading && Number.isFinite(tallest) ? height - loading.offsetHeight + tallest : undefined;
      const p = placePeek(anchor, { width: el.offsetWidth, height, grows }, room, side.current ?? undefined);
      side.current = p.side;
      setVar(el, "--peek-x", `${Math.round(p.left)}px`);
      setVar(el, "--peek-y", `${Math.round(p.top)}px`);
      setVar(el, "--peek-max-h", `${Math.floor(p.maxHeight)}px`);
      return true;
    };
    place.current();
    if (typeof ResizeObserver === "undefined") return;
    // the layout the trigger sits in, too: reading mode, the side panel or a column drag moves the trigger
    // without a scroll, and the card follows it, or closes once it cannot be placed
    const ro = new ResizeObserver(() => {
      if (!place.current()) send({ type: "away" });
    });
    ro.observe(el);
    const main = trigger.closest<HTMLElement>("#main");
    if (main) ro.observe(main);
    if (trigger.parentElement) ro.observe(trigger.parentElement);
    return () => ro.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- send is a stable dispatch through refs; placement follows the card being shown
  }, [shown]);

  // while open only: an outside scroll or a resize closes it, and so does focus moving elsewhere (a dialog or
  // the palette opening over it); Escape closes it first, before the side panel, a selected range or reading
  // mode hear it (each of them skips an Escape already handled)
  useEffect(() => {
    if (!shown) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && cardEl.current?.contains(e.target)) return;
      if (state.current.focused && document.activeElement === triggerEl.current && place.current()) return;
      send({ type: "away" });
    };
    const onFocusIn = (e: Event) => {
      if (e.target === triggerEl.current || (e.target instanceof Node && cardEl.current?.contains(e.target))) return;
      send({ type: "away" });
    };
    const onResize = () => send({ type: "away" });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      send({ type: "escape" });
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey, true);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- send is a stable dispatch through refs; the listeners live while the card shows
  }, [shown]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (openSlot === self) {
        openSlot = null;
        lastClosedAt = performance.now();
      }
    },
    [self],
  );

  const trigger: PeekTriggerProps = {
    onPointerEnter: (e) => {
      if (e.pointerType === "touch") return;
      triggerEl.current = e.currentTarget;
      pointerY.current = e.clientY;
      const other = openSlot !== null && openSlot !== self ? openSlot : null;
      send({ type: "enter-trigger", warm: peekWarm(other !== null && !other.focused(), lastClosedAt, performance.now()) });
    },
    onPointerLeave: (e) => {
      if (e.pointerType === "touch") return;
      send({ type: "leave-trigger" });
    },
    onPointerDown: () => {
      if (state.current.phase !== "closed" || state.current.overTrigger) send({ type: "press" });
    },
    onFocus: (e) => {
      let visible = false;
      try {
        visible = e.currentTarget.matches(":focus-visible");
      } catch {
        visible = false;
      }
      // the focus ScrollMemory gives back on Back, Forward or reload is not the person's: no card opens on it
      if (!visible || restoringFocus()) return;
      triggerEl.current = e.currentTarget;
      pointerY.current = null;
      send({ type: "focus-visible" });
    },
    onBlur: () => {
      if (state.current.focused || state.current.phase !== "closed") send({ type: "blur" });
    },
    "aria-describedby": shown ? id : undefined,
  };

  const layer = shown
    ? createPortal(
        <div ref={cardEl} id={id} role="tooltip" className="peek" onPointerEnter={() => send({ type: "enter-card" })} onPointerLeave={() => send({ type: "leave-card" })}>
          {card()}
        </div>,
        // a modal dialog is in the top layer: a card of something inside it is drawn there, or it would sit behind
        triggerEl.current?.closest<HTMLElement>("dialog[open]") ?? document.body,
      )
    : null;
  return { trigger, layer };
}

/**
 * A card's content that must be fetched: still shapes of a set size while it loads, then `children(value)`, or
 * `failed` when the load fails (the card is placed again if what lands has another size). The load starts when the card opens
 * and is aborted when it closes; `load` is read once, so a new function on each render does not reload. Cache
 * across openings in the caller.
 */
export function PeekLoad<T>({ load, children, failed }: { load: (signal: AbortSignal) => Promise<T>; children: (value: T) => ReactNode; failed: ReactNode }) {
  const first = useRef(load);
  const [got, setGot] = useState<{ ok: true; value: T } | { ok: false } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    first.current(abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setGot({ ok: true, value });
      },
      () => {
        if (!abort.signal.aborted) setGot({ ok: false });
      },
    );
    return () => abort.abort();
  }, []);
  if (!got) {
    return (
      <div className="peek-loading" role="status">
        <span className="sr-only">Loading…</span>
        <div className="skeleton skeleton-w0" />
        <div className="skeleton skeleton-w3" />
        <div className="skeleton skeleton-w2" />
      </div>
    );
  }
  return <>{got.ok ? children(got.value) : failed}</>;
}
