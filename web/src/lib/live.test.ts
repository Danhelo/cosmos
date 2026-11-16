import { describe, expect, it } from "vitest";
import { createLiveSlots } from "./live";

describe("createLiveSlots (the one live slot)", () => {
  it("lets one holder hold it at a time, the first registered among equals", () => {
    const slots = createLiveSlots();
    const a = slots.register("star");
    const b = slots.register("star");
    slots.setActive(b, true);
    slots.setActive(a, true);
    expect(slots.holder()).toBe(a);
  });

  it("lets a satellite take the slot from a star", () => {
    const slots = createLiveSlots();
    const star = slots.register("star");
    slots.setActive(star, true);
    expect(slots.holder()).toBe(star);
    const satellite = slots.register("satellite");
    slots.setActive(satellite, true);
    expect(slots.holder()).toBe(satellite);
    slots.setActive(satellite, false);
    expect(slots.holder()).toBe(star);
  });

  it("hands the slot to the next registrant when the holder unregisters or turns inactive", () => {
    const slots = createLiveSlots();
    const a = slots.register("satellite");
    const b = slots.register("satellite");
    const c = slots.register("satellite");
    for (const id of [a, b, c]) slots.setActive(id, true);
    slots.unregister(a);
    expect(slots.holder()).toBe(b);
    slots.setActive(b, false);
    expect(slots.holder()).toBe(c);
  });

  it("lets a star alone hold it", () => {
    const slots = createLiveSlots();
    const star = slots.register("star");
    slots.setActive(star, true);
    expect(slots.holder()).toBe(star);
  });

  it("never gives it to an inactive entry", () => {
    const slots = createLiveSlots();
    slots.register("satellite");
    slots.register("star");
    expect(slots.holder()).toBeNull();
    const star = slots.register("star");
    slots.setActive(star, true);
    slots.setActive(star, false);
    expect(slots.holder()).toBeNull();
  });

  it("tells listeners once per handover, after the new holder has it", () => {
    const slots = createLiveSlots();
    const seen: (number | null)[] = [];
    const stop = slots.subscribe(() => seen.push(slots.holder()));
    const star = slots.register("star");
    slots.setActive(star, true);
    const satellite = slots.register("satellite");
    slots.setActive(satellite, true);
    // a second active star changes nothing, so nobody is told
    const other = slots.register("star");
    slots.setActive(other, true);
    slots.unregister(satellite);
    expect(seen).toEqual([star, satellite, star]);
    stop();
    slots.unregister(star);
    expect(seen).toHaveLength(3);
  });
});
