// How a model's tool calls read in the transcript (docs/specs/18 §2.2 "Anatomy of a message row", item 7): in
// Orbit a model speaks by calling `channel_post`, so that call's message is shown as text; other calls show their
// arguments in full when they are the message, else their first lines. Pure.
import type { ToolCall } from "../api";
import { pretty } from "./format";

/** Lines of arguments a call shows on a message that has text of its own, before "Show all". */
export const ARG_LINES = 3;

/** A `channel_post` call's message, when it is a string; else null. */
export function callText(call: Pick<ToolCall, "function" | "arguments">): string | null {
  if (call.function !== "channel_post") return null;
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const message = (args as Record<string, unknown>)["message"];
  return typeof message === "string" ? message : null;
}

/** The call's arguments, pretty-printed, one line each. A `channel_post` whose message is shown as text leaves
 * that message out (its other arguments fold under "Show arguments"). */
export function argLines(call: Pick<ToolCall, "function" | "arguments">): string[] {
  let args = call.arguments ?? {};
  if (callText(call) !== null) {
    const { message: _shown, ...rest } = args as Record<string, unknown>;
    if (!Object.keys(rest).length) return [];
    args = rest;
  }
  const text = pretty(args);
  return text ? text.split("\n") : [];
}

/** What a call's arguments show: on a message with no text of its own, every line; on one with text, the first
 * three, and how many lines are left for "Show all". */
export function foldArgs(lines: readonly string[], hasText: boolean): { shown: string[]; hidden: number } {
  if (!hasText || lines.length <= ARG_LINES) return { shown: [...lines], hidden: 0 };
  return { shown: lines.slice(0, ARG_LINES), hidden: lines.length - ARG_LINES };
}
