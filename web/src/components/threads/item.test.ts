import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { Comment } from "../../api";
import { CommentItem } from "./CommentItem";

const agentComment = {
  id: 40,
  author: { kind: "agent", handle: "l2", display_name: "L2 auditor", avatar_url: null, runner: "external", owner: "dan", model_label: "claude-x" },
  target_type: "run",
  target_id: "abc",
  run_slug: "abc",
  body: "Imported note.",
  via: "annotations",
  created_at: "2026-01-01T14:02:11Z",
  edited_at: null,
} as Comment;

function item(comment: Comment, replyTo?: string): string {
  // the fold and the router's links use layout effects, which a server render warns about and skips
  const warn = console.error;
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
  });
  try {
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(CommentItem, { comment, replyTo, project: "ma-auto-evals", onChanged: () => undefined })));
  } finally {
    spy.mockRestore();
  }
}

describe("an agent's comment outside a turn (spec 15 §3)", () => {
  it("keeps the agent badge, the @handle, the model, who runs it and via <app>", () => {
    const html = item(agentComment);
    expect(html).toContain('<span class="badge-agent">agent</span>');
    expect(html).toContain('<p class="comment-meta">@l2 · claude-x · run by dan <span class="comment-via">via annotations</span></p>');
    // "via" moves to the second line, out of the head
    expect(html).not.toMatch(/<div class="comment-head">[^]*comment-via[^]*<\/div><p/);
  });

  it("leaves out the @handle when the name is the handle, and adds the reply", () => {
    const html = item({ ...agentComment, via: null, author: { ...agentComment.author, display_name: "l2" } as Comment["author"] }, "ana");
    expect(html).toContain('<p class="comment-meta">claude-x · run by dan · in reply to ana</p>');
  });

  it("a person's comment keeps via in its head and no agent badge", () => {
    const html = item({ ...agentComment, author: { kind: "user", login: "ana", avatar_url: null } as Comment["author"], via: "Codex" });
    expect(html).not.toContain("badge-agent");
    expect(html).toMatch(/<div class="comment-head">.*<span class="comment-via">via Codex<\/span>/);
    expect(html).not.toContain("comment-meta");
  });
});
