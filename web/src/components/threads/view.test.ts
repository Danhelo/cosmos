import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Composer, type ComposerDestination } from "./Composer";
import { setDraft } from "./store";
import { opensFolded } from "./ThreadView";

const target = { target_type: "sample", target_id: "101" };
const here = [{ target_type: "sample" as const, target_id: "101" }];
const elsewhere = [{ target_type: "run" as const, target_id: "k7" }];

describe("a thread opened resolved", () => {
  it("opens as its one line", () => {
    expect(opensFolded(target, here, true, false)).toBe(true);
    expect(opensFolded(target, here, false, false)).toBe(false);
  });

  it("never folds on a share link", () => {
    expect(opensFolded(target, here, true, true)).toBe(false);
  });

  it("waits for its own comments, not the last thread's", () => {
    expect(opensFolded(target, elsewhere, true, false)).toBeUndefined();
    expect(opensFolded(target, [], true, false)).toBeUndefined();
  });
});

describe("a destination that takes nothing for now", () => {
  const destination = (disabled?: string): ComposerDestination => ({ kind: "ask", label: "Ask about this run", placeholder: "Type a question", mentions: false, disabled, send: () => Promise.resolve() });
  const send = (html: string) => html.match(/<button[^>]*aria-label="Send"[^>]*>/)?.[0] ?? "";

  it("disables the send button with the reason as its title", () => {
    setDraft("test:waiting", "Why does branch-2 fail?");
    const html = renderToStaticMarkup(createElement(Composer, { destination: destination("Wait for the answer, or stop it"), draftKey: "test:waiting" }));
    expect(send(html)).toContain("disabled");
    expect(send(html)).toContain('title="Wait for the answer, or stop it"');
  });

  it("sends otherwise", () => {
    setDraft("test:ready", "Why does branch-2 fail?");
    const html = renderToStaticMarkup(createElement(Composer, { destination: destination(), draftKey: "test:ready" }));
    expect(send(html)).not.toContain("disabled");
    expect(send(html)).not.toContain("title=");
  });
});
