import { describe, expect, it } from "vitest";
import { createRouteLoads } from "./loading";

/** A route-load store on a fake clock: `advance` runs the timers due, `frame` ends the current frame. */
function fake() {
  let time = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let frames: (() => void)[] = [];
  let ids = 0;
  const loads = createRouteLoads({
    now: () => time,
    setTimer: (fn, ms) => {
      ids += 1;
      timers.push({ at: time + ms, fn, id: ids });
      return ids;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
    nextFrame: (fn) => void frames.push(fn),
  });
  const frame = () => {
    const due = frames;
    frames = [];
    for (const fn of due) fn();
  };
  const advance = (to: number) => {
    for (;;) {
      const next = timers.filter((t) => t.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      time = next.at;
      next.fn();
    }
    time = to;
  };
  const changes: [number, boolean][] = [];
  loads.subscribe(() => changes.push([time, loads.loading()]));
  return { loads, frame, advance, changes };
}

describe("route loads", () => {
  it("shows nothing for a load under 300 ms", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const end = loads.begin();
    advance(250);
    end();
    frame();
    advance(2000);
    expect(changes).toEqual([]);
  });

  it("turns at 300 ms and keeps turning for at least 600 ms", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const end = loads.begin();
    advance(299);
    expect(loads.loading()).toBe(false);
    advance(400);
    end();
    frame();
    expect(loads.loading()).toBe(true);
    advance(2000);
    expect(changes).toEqual([
      [300, true],
      [900, false],
    ]);
  });

  it("clears at the end of a long load", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const end = loads.begin();
    advance(2000);
    end();
    frame();
    expect(changes).toEqual([
      [300, true],
      [2000, false],
    ]);
  });

  it("does not count a load that begins after the route settled", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    frame();
    const end = loads.begin();
    advance(1000);
    end();
    frame();
    expect(changes).toEqual([]);
  });

  it("keeps a gate's placeholder and the page's, in the same frame, one load", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const gate = loads.begin();
    advance(200);
    gate();
    const page = loads.begin();
    frame();
    advance(400);
    expect(loads.loading()).toBe(true);
    page();
    frame();
    advance(2000);
    expect(changes).toEqual([
      [300, true],
      [900, false],
    ]);
  });

  it("joins overlapping loads into one", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const one = loads.begin();
    advance(100);
    const two = loads.begin();
    advance(500);
    one();
    frame();
    expect(loads.loading()).toBe(true);
    advance(1200);
    two();
    frame();
    expect(changes).toEqual([
      [300, true],
      [1200, false],
    ]);
  });

  it("does not take a search or hash change for a navigation", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    frame();
    loads.navigate("/runs/a");
    const end = loads.begin();
    advance(1000);
    end();
    frame();
    expect(changes).toEqual([]);
    loads.navigate("/runs/b");
    const next = loads.begin();
    advance(1400);
    next();
    frame();
    advance(3000);
    expect(changes).toEqual([
      [1300, true],
      [1900, false],
    ]);
  });

  it("does not reopen loading for a load that ended while its window is still open", () => {
    const { loads, frame, advance, changes } = fake();
    loads.navigate("/runs/a");
    const end = loads.begin();
    advance(250);
    end();
    end();
    advance(400);
    frame();
    advance(2000);
    expect(changes).toEqual([]);
    expect(loads.loading()).toBe(false);
  });

  it("is idle once a frame ends with no placeholder, and not while one shows", () => {
    const { loads, frame, changes } = fake();
    expect(loads.idle()).toBe(true);
    loads.navigate("/runs/a");
    expect(loads.idle()).toBe(false);
    const end = loads.begin();
    frame();
    expect(loads.idle()).toBe(false);
    end();
    expect(loads.idle()).toBe(false);
    frame();
    expect(loads.idle()).toBe(true);
    loads.navigate("/runs/b");
    frame();
    expect(loads.idle()).toBe(true);
    // a placeholder after the window closed does not turn the star, but the page is not idle while it shows
    const late = loads.begin();
    expect(loads.idle()).toBe(false);
    late();
    late();
    expect(loads.idle()).toBe(true);
    expect(changes).toEqual([]);
  });
});
