import { describe, expect, it } from "vitest";
import { navigatedAway, scriptsLabel } from "./FrameReport";

describe("the HTML frame view", () => {
  it("says in plain words what the project lets an uploaded page do", () => {
    expect(scriptsLabel(true)).toBe("Interactive: its scripts run, with no network access");
    expect(scriptsLabel(false)).toBe("Static: scripts are off in this project");
  });
  it("takes a second load of the frame as the page leaving it", () => {
    expect(navigatedAway(0)).toBe(false);
    expect(navigatedAway(1)).toBe(false);
    expect(navigatedAway(2)).toBe(true);
  });
});
