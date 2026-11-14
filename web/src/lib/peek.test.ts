import { describe, expect, it } from "vitest";
import { anchorBox, PEEK_CLOSE_MS, PEEK_CLOSED, PEEK_OPEN_MS, peekStep, peekWarm, placePeek, type PeekEvent, type PeekState } from "./peek";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

describe("placePeek", () => {
  const room = { width: 1280, height: 800 };
  it("sits below its anchor with the gap when it fits", () => {
    expect(placePeek(box(100, 200, 160, 220), { width: 300, height: 120 }, room)).toEqual({ left: 100, top: 224, maxHeight: 320, side: "below" });
  });
  it("goes above when below lacks room", () => {
    const p = placePeek(box(100, 700, 160, 720), { width: 300, height: 120 }, room);
    expect(p.side).toBe("above");
    expect(p.top).toBe(700 - 4 - 120);
  });
  it("keeps the 12px gutter on both sides", () => {
    expect(placePeek(box(4, 100, 60, 120), { width: 360, height: 100 }, { width: 390, height: 800 }).left).toBe(12);
    expect(placePeek(box(380, 100, 389, 120), { width: 360, height: 100 }, { width: 390, height: 800 }).left).toBe(18);
    expect(placePeek(box(1270, 100, 1280, 120), { width: 200, height: 100 }, room).left).toBe(1280 - 12 - 200);
    expect(placePeek(box(4, 100, 30, 120), { width: 200, height: 100 }, room).left).toBe(12);
  });
  it("takes the larger side and caps its height when neither side fits", () => {
    const below = placePeek(box(10, 100, 50, 120), { width: 200, height: 900 }, { width: 400, height: 300 });
    expect(below).toEqual({ left: 12, top: 124, maxHeight: 300 - 120 - 4 - 12, side: "below" });
    const above = placePeek(box(10, 300, 50, 320), { width: 200, height: 900 }, { width: 400, height: 400 });
    expect(above.side).toBe("above");
    expect(above.maxHeight).toBe(300 - 4 - 12);
    expect(above.top).toBe(12);
  });
  it("chooses the side for the tallest a loading card may become", () => {
    // 130px below the chip, plenty above: a 90px loading card that may reach 162 goes above at once
    const anchor = box(100, 634, 160, 654);
    expect(placePeek(anchor, { width: 300, height: 90 }, room).side).toBe("below");
    const loading = placePeek(anchor, { width: 300, height: 90, grows: 162 }, room);
    expect(loading).toMatchObject({ side: "above", top: 634 - 4 - 90 });
    // the text lands: the same side, its edge at the chip still
    expect(placePeek(anchor, { width: 300, height: 162 }, room, loading.side)).toMatchObject({ side: "above", top: 634 - 4 - 162 });
  });
  it("keeps the side an open card stands on while it fits there", () => {
    // placed above at 90px; a 44px card would fit below, and stays above
    const anchor = box(100, 720, 160, 740);
    expect(placePeek(anchor, { width: 300, height: 44 }, room).side).toBe("below");
    expect(placePeek(anchor, { width: 300, height: 44 }, room, "above")).toMatchObject({ side: "above", top: 720 - 4 - 44 });
    // it changes sides only when it no longer fits where it stands
    expect(placePeek(box(100, 60, 160, 80), { width: 300, height: 120 }, room, "above").side).toBe("below");
  });
  it("never asks for more than the cap", () => {
    expect(placePeek(box(10, 0, 50, 20), { width: 200, height: 900 }, { width: 400, height: 2000 }).maxHeight).toBe(320);
  });
});

describe("anchorBox", () => {
  const lines = [box(300, 100, 400, 120), box(0, 120, 60, 140)];
  it("takes the line under the pointer of a wrapped chip", () => {
    expect(anchorBox(lines, 130)).toEqual(lines[1]);
    expect(anchorBox(lines, 105)).toEqual(lines[0]);
  });
  it("takes the first line for focus or a pointer between lines", () => {
    expect(anchorBox(lines, null)).toEqual(lines[0]);
    expect(anchorBox(lines, 400)).toEqual(lines[0]);
  });
  it("has none without boxes", () => {
    expect(anchorBox([], 10)).toBeNull();
  });
});

const run = (events: PeekEvent[], from: PeekState = PEEK_CLOSED) => {
  let state = from;
  let wait: number | null = null;
  for (const e of events) ({ state, wait } = peekStep(state, e));
  return { state, wait };
};
const enter = (warm = false): PeekEvent => ({ type: "enter-trigger", warm });
const ev = (type: Exclude<PeekEvent["type"], "enter-trigger">): PeekEvent => ({ type });

describe("peekStep", () => {
  it("arms hover intent, and opens at once when warm", () => {
    expect(run([enter()])).toMatchObject({ state: { phase: "opening" }, wait: PEEK_OPEN_MS });
    expect(run([enter(), ev("timer")]).state.phase).toBe("open");
    expect(run([enter(true)])).toMatchObject({ state: { phase: "open" }, wait: null });
  });
  it("opens nothing for a pointer passing over", () => {
    expect(run([enter(), ev("leave-trigger")])).toMatchObject({ state: { phase: "closed" }, wait: null });
  });
  it("gives the pointer a grace to reach the card, and keeps it open there", () => {
    const open = run([enter(true)]).state;
    expect(run([ev("leave-trigger")], open)).toMatchObject({ state: { phase: "closing" }, wait: PEEK_CLOSE_MS });
    expect(run([ev("leave-trigger"), ev("enter-card")], open)).toMatchObject({ state: { phase: "open", overCard: true }, wait: null });
    expect(run([ev("leave-trigger"), ev("enter-card"), ev("leave-card")], open)).toMatchObject({ state: { phase: "closing" }, wait: PEEK_CLOSE_MS });
    expect(run([ev("leave-trigger"), ev("timer")], open).state.phase).toBe("closed");
    expect(run([ev("leave-trigger"), enter()], open).state.phase).toBe("open");
  });
  it("opens on keyboard focus at once and closes on blur unless the pointer holds it", () => {
    expect(run([ev("focus-visible")])).toMatchObject({ state: { phase: "open", focused: true }, wait: null });
    expect(run([ev("focus-visible"), ev("blur")]).state.phase).toBe("closed");
    expect(run([ev("focus-visible"), ev("enter-card"), ev("blur")]).state.phase).toBe("open");
    // the pointer passing over a focused trigger does not close its card
    expect(run([ev("focus-visible"), enter(), ev("leave-trigger")]).state.phase).toBe("open");
  });
  it("keeps hover intent running when focus leaves meanwhile", () => {
    expect(run([enter(), ev("blur")])).toMatchObject({ state: { phase: "opening" }, wait: null });
  });
  it("stays dismissed after Escape until the pointer leaves or focus moves", () => {
    const open = run([enter(true)]).state;
    const dismissed = run([ev("escape")], open).state;
    expect(dismissed).toMatchObject({ phase: "closed", dismissed: true });
    expect(run([enter(true)], dismissed).state.phase).toBe("closed");
    expect(run([ev("leave-trigger"), enter(true)], dismissed).state.phase).toBe("open");
    expect(run([ev("blur"), ev("focus-visible")], dismissed).state.phase).toBe("open");
  });
  it("closes on a press or from away in every phase", () => {
    for (const from of [run([enter()]).state, run([enter(true)]).state, run([enter(true), ev("leave-trigger")]).state]) {
      expect(run([ev("press")], from)).toMatchObject({ state: { phase: "closed", dismissed: true }, wait: null });
      expect(run([ev("away")], from)).toMatchObject({ state: { phase: "closed" }, wait: null });
    }
  });
});

describe("peekWarm", () => {
  it("is warm while a card is open or just after one closed", () => {
    expect(peekWarm(true, 0, 10_000)).toBe(true);
    expect(peekWarm(false, 10_000, 10_200)).toBe(true);
    expect(peekWarm(false, 10_000, 10_400)).toBe(false);
  });
});
