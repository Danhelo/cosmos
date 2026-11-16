import { describe, expect, it } from "vitest";
import { argLines, callText, foldArgs } from "./toolCalls";

describe("callText", () => {
  it("is a channel_post's string message", () => {
    expect(callText({ function: "channel_post", arguments: { channel: "town", message: "Ship it." } })).toBe("Ship it.");
    expect(callText({ function: "channel_post", arguments: { message: "" } })).toBe("");
  });

  it("is null for a message that is not a string, or no arguments", () => {
    expect(callText({ function: "channel_post", arguments: { message: { text: "hi" } } })).toBeNull();
    expect(callText({ function: "channel_post", arguments: { message: 3 } })).toBeNull();
    expect(callText({ function: "channel_post" })).toBeNull();
    expect(callText({ function: "channel_post", arguments: ["hi"] })).toBeNull();
  });

  it("is null for another function", () => {
    expect(callText({ function: "bash", arguments: { message: "ls" } })).toBeNull();
  });
});

describe("argLines", () => {
  it("leaves the shown message out of a channel_post", () => {
    expect(argLines({ function: "channel_post", arguments: { channel: "town", message: "hi" } })).toEqual(["{", '  "channel": "town"', "}"]);
    expect(argLines({ function: "channel_post", arguments: { message: "hi" } })).toEqual([]);
  });

  it("prints every argument of another call", () => {
    expect(argLines({ function: "bash", arguments: { cmd: "ls" } })).toEqual(["{", '  "cmd": "ls"', "}"]);
    expect(argLines({ function: "noop" })).toEqual(["{}"]);
  });
});

describe("foldArgs", () => {
  const lines = ["{", '  "a": 1,', '  "b": 2,', '  "c": 3', "}"];

  it("shows three lines and counts the rest on a message with text", () => {
    expect(foldArgs(lines, true)).toEqual({ shown: lines.slice(0, 3), hidden: 2 });
    expect(foldArgs(lines.slice(0, 3), true)).toEqual({ shown: lines.slice(0, 3), hidden: 0 });
  });

  it("shows every line on a message without text", () => {
    expect(foldArgs(lines, false)).toEqual({ shown: lines, hidden: 0 });
  });
});
