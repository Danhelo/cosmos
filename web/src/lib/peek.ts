// The evidence peek (RULINGS seventh round): a small card on hover intent or keyboard focus over a checked number
// or a reference chip, showing what the page already holds. This file is the pure part: where the card goes and
// when it opens and closes. The kit hook (components/ui/Peek.tsx) runs it.

/** Hover intent: the card opens this long after the pointer comes to rest on a trigger. */
export const PEEK_OPEN_MS = 400;
/** Within this long of a card closing (or while one is open), the next opens at once. */
export const PEEK_WARM_MS = 300;
/** The grace after the pointer leaves, so it can cross the gap into the card. */
export const PEEK_CLOSE_MS = 150;
/** The gap between the trigger's line and the card. */
export const PEEK_GAP = 4;
/** The card keeps this far from the window's edges (overlay.css `.peek` writes twice this, `var(--s-24)`, in its max-width). */
export const PEEK_GUTTER = 12;
/** The card's tallest; overlay.css `.peek` has the same as its `--peek-max-h` fallback. Its width is the CSS's
 * alone: placement reads the card's measured width. */
export const PEEK_MAX_H = 320;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The line box of a (possibly wrapped) trigger to anchor to: the one under the pointer, else the first. */
export function anchorBox(rects: readonly Box[], pointerY: number | null): Box | null {
  if (!rects.length) return null;
  if (pointerY !== null) {
    const under = rects.find((r) => r.top <= pointerY && pointerY <= r.bottom);
    if (under) return under;
  }
  return rects[0]!;
}

export interface PeekPlace {
  left: number;
  top: number;
  maxHeight: number;
  side: "below" | "above";
}

/**
 * Where the card goes: below its anchor with the gap, else above; when neither side holds it, the side with
 * more room, its height capped to that room. Its left edge lines up with the anchor's, moved as far as it takes
 * to keep the gutter on both sides (the left gutter wins when the card is wider than the room allows).
 *
 * A card whose content is still loading gives `grows`, the tallest it may become: the side is chosen for that
 * height, so the card need not change sides when the content lands. A card placed again while open gives `keep`,
 * the side it stands on, and stays there while it fits: its edge at the anchor holds still and only its far
 * edge moves. `card.height` is the card's own height, not one a room has capped.
 */
export function placePeek(anchor: Box, card: { width: number; height: number; grows?: number }, room: { width: number; height: number }, keep?: PeekPlace["side"]): PeekPlace {
  const left = Math.max(PEEK_GUTTER, Math.min(anchor.left, room.width - PEEK_GUTTER - card.width));
  const space = { below: room.height - anchor.bottom - PEEK_GAP - PEEK_GUTTER, above: anchor.top - PEEK_GAP - PEEK_GUTTER };
  const need = Math.max(card.height, card.grows ?? 0);
  const side: PeekPlace["side"] =
    keep && card.height <= space[keep] ? keep : need <= space.below ? "below" : need <= space.above ? "above" : space.below >= space.above ? "below" : "above";
  const maxHeight = Math.min(PEEK_MAX_H, Math.max(0, space[side]));
  const top = side === "below" ? anchor.bottom + PEEK_GAP : anchor.top - PEEK_GAP - Math.min(card.height, maxHeight);
  return { left, top, maxHeight, side };
}

/** closed; opening (hover intent armed); open; closing (the grace after the pointer left). */
export type PeekPhase = "closed" | "opening" | "open" | "closing";

export interface PeekState {
  phase: PeekPhase;
  overTrigger: boolean;
  overCard: boolean;
  /** The trigger has keyboard focus (it opened, or would open, on it). */
  focused: boolean;
  /** Closed by Escape or a press: it stays closed until the pointer leaves or focus moves away and back. */
  dismissed: boolean;
}

export const PEEK_CLOSED: PeekState = { phase: "closed", overTrigger: false, overCard: false, focused: false, dismissed: false };

/** `away` is everything that ends a card from outside: a scroll, a resize, another card opening. */
export type PeekEvent =
  | { type: "enter-trigger"; warm: boolean }
  | { type: "leave-trigger" | "enter-card" | "leave-card" | "focus-visible" | "blur" | "escape" | "press" | "timer" | "away" };

export interface PeekStep {
  state: PeekState;
  /** A timer to arm (ms), replacing any running one. With null, a running timer keeps going while the phase is
   * still `opening` or `closing`, and is cleared otherwise. */
  wait: number | null;
}

const shown = (s: PeekState) => s.phase === "open" || s.phase === "closing";

/** What one event does: the next state and the timer it arms. */
export function peekStep(state: PeekState, event: PeekEvent): PeekStep {
  const to = (patch: Partial<PeekState>, wait: number | null = null): PeekStep => ({ state: { ...state, ...patch }, wait });
  // with the pointer gone and no focus, a shown card starts its grace; otherwise it stays
  const held = (s: PeekState) => s.overTrigger || s.overCard || s.focused;
  switch (event.type) {
    case "enter-trigger":
      if (state.dismissed) return to({ overTrigger: true });
      if (shown(state)) return to({ overTrigger: true, phase: "open" });
      if (state.phase === "opening") return to({ overTrigger: true });
      return event.warm ? to({ overTrigger: true, phase: "open" }) : to({ overTrigger: true, phase: "opening" }, PEEK_OPEN_MS);
    case "leave-trigger": {
      const next = { ...state, overTrigger: false, dismissed: false };
      if (state.phase === "opening") return { state: { ...next, phase: "closed" }, wait: null };
      if (shown(state) && !held(next)) return { state: { ...next, phase: "closing" }, wait: PEEK_CLOSE_MS };
      return { state: next, wait: null };
    }
    case "enter-card":
      return shown(state) ? to({ overCard: true, phase: "open" }) : to({ overCard: false });
    case "leave-card": {
      const next = { ...state, overCard: false };
      if (shown(state) && !held(next)) return { state: { ...next, phase: "closing" }, wait: PEEK_CLOSE_MS };
      return { state: next, wait: null };
    }
    case "focus-visible":
      return to({ focused: true, dismissed: false, phase: "open" });
    case "blur": {
      const next = { ...state, focused: false, dismissed: false };
      if (shown(state) && !state.overCard && !state.overTrigger) return { state: { ...next, phase: "closed", overCard: false }, wait: null };
      return { state: next, wait: null };
    }
    case "escape":
    case "press":
      return to({ phase: "closed", overCard: false, dismissed: true });
    case "timer":
      if (state.phase === "opening") return to({ phase: "open" });
      if (state.phase === "closing") return to({ phase: "closed", overCard: false });
      return to({});
    case "away":
      return to({ phase: "closed", overCard: false });
  }
}

/** Whether the next card opens at once: one is open now, or one closed a moment ago. */
export function peekWarm(anyOpen: boolean, lastClosedAt: number, now: number): boolean {
  return anyOpen || now - lastClosedAt < PEEK_WARM_MS;
}
