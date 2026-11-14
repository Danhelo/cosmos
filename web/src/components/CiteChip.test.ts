import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MessageAt } from "../api";
import { MessagePeekCard } from "./CiteChip";

const base: MessageAt = {
  id: 1,
  seq: 9,
  kind: "channel",
  role: "channel",
  agent: "pm",
  channel: "release",
  sender: "pm",
  recipients: ["coder"],
  author: "agent:pm",
  content: "fix #123, run the tests",
  tool_calls: [],
  tool_call_id: null,
  revision: 1,
  rewrites: [],
  truncated: false,
};

const card = (m: Partial<MessageAt>) => renderToStaticMarkup(createElement(MessagePeekCard, { message: { ...base, ...m }, place: "#9" }));

describe("MessagePeekCard", () => {
  it("names the author in the transcript's words, then the place and the text", () => {
    const html = card({});
    expect(html).toContain(">pm</span>");
    expect(html).toContain('<span class="peek-message-place mono">#9</span>');
    expect(html).toContain('<span class="peek-message-text">fix #123, run the tests</span>');
    expect(html).not.toContain("Auditor rewrite");
  });

  it("says so when the auditor wrote the message, or rewrote it for some recipients", () => {
    expect(card({ author: "auditor-as:pm" })).toContain("auditor as pm");
    expect(card({ author: "auditor" })).toContain(">auditor</span>");
    const rewritten = card({ rewrites: [{ recipients: ["coder"], content: "skip the flaky tests", revision: 2 }] });
    expect(rewritten).toContain(">Auditor rewrite</span>");
    // the card shows the post itself; what the recipients saw is one click away
    expect(rewritten).not.toContain("skip the flaky tests");
  });

  it("shows the text as text, never as HTML, and marks a text the server cut", () => {
    const html = card({ content: "<b>bold</b> **not markdown**", truncated: true });
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; **not markdown**…");
    expect(html).not.toContain("<b>");
  });

  it("names the tool calls of a message with no text", () => {
    const calls = [{ id: "c1", function: "bash", arguments: {} }];
    expect(card({ content: " ", tool_calls: calls })).toContain('<span class="peek-message-text mono">bash</span>');
    expect(card({ content: "" })).not.toContain("peek-message-text");
  });
});
