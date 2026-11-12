import { describe, expect, it } from "vitest";
import { createOpenSky } from "./sky";

describe("createOpenSky (who holds the stars open)", () => {
  it("opens the sky on the first holder and closes it after the last release", () => {
    const root = { dataset: {} as DOMStringMap };
    const sky = createOpenSky(() => root);
    const a = sky.open();
    expect(root.dataset.sky).toBe("open");
    const b = sky.open();
    a();
    expect(root.dataset.sky).toBe("open");
    b();
    expect(root.dataset.sky).toBeUndefined();
    expect(sky.holders()).toBe(0);
  });

  it("counts a release once, so a repeated release does not close another holder's sky", () => {
    const root = { dataset: {} as DOMStringMap };
    const sky = createOpenSky(() => root);
    const a = sky.open();
    sky.open();
    a();
    a();
    expect(root.dataset.sky).toBe("open");
    expect(sky.holders()).toBe(1);
  });

  it("does nothing without a root", () => {
    const sky = createOpenSky(() => undefined);
    const release = sky.open();
    release();
    expect(sky.holders()).toBe(0);
  });
});
