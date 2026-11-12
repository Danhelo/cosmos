import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { api } from "../../api";
import { Composer, type ComposerDestination } from "./Composer";
import { setDraft, sharedComments } from "./store";
import { listProject } from "./ThreadList";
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

describe("the composer's foot", () => {
  const destination: ComposerDestination = { kind: "thread", label: "Reply in this thread", placeholder: "Reply, or @ an agent", mentions: true, send: () => Promise.resolve() };
  const foot = (html: string) => html.match(/<div class="composer-foot">.*<\/div><\/form>$/)?.[0] ?? "";

  it("keeps its row while a draft is there, so a press on Send never moves Send, and shows the hint only with focus", () => {
    setDraft("test:foot", "Looks like branch-2");
    const html = renderToStaticMarkup(createElement(Composer, { destination, draftKey: "test:foot" }));
    expect(foot(html)).toContain('class="composer-hint is-idle"');
    expect(foot(html)).toContain("Markdown · ");
    expect(html).not.toContain("aria-describedby");
  });

  it("is not there in an empty composer at rest", () => {
    const html = renderToStaticMarkup(createElement(Composer, { destination, draftKey: "test:empty" }));
    expect(html).not.toContain("composer-foot");
  });
});

describe("the project stream a thread list follows", () => {
  it("is the project scope's own", () => {
    expect(listProject({ project: "ma-auto-evals" }, "other", [{ project: "third" }])).toBe("ma-auto-evals");
  });

  it("is the project the page is known by, else a row's", () => {
    expect(listProject({ run: "k7q2m4xa" }, "ma-auto-evals", [{ project: "third" }])).toBe("ma-auto-evals");
    expect(listProject({ sample: 101 }, undefined, [{ project: "ma-auto-evals" }])).toBe("ma-auto-evals");
    expect(listProject({ study: "st4dy7ab" }, null, [{ project: "ma-auto-evals" }])).toBe("ma-auto-evals");
  });

  it("is none while nothing names it", () => {
    expect(listProject({ run: "k7q2m4xa" }, undefined, [])).toBeNull();
  });
});

describe("a share link's comments", () => {
  it("are asked once for the markers and the list, again on Try again, and not kept when the ask fails", async () => {
    const answer = { items: [], threads: [] };
    const ask = vi.spyOn(api, "sharedComments").mockResolvedValue(answer);
    try {
      const [a, b] = [sharedComments("tok-1", { sample: 101 }), sharedComments("tok-1", { sample: 101 })];
      expect(await a).toBe(await b);
      expect(ask).toHaveBeenCalledTimes(1);
      sharedComments("tok-1", { run: "k7" });
      expect(ask).toHaveBeenCalledTimes(2);
      await sharedComments("tok-1", { sample: 101 }, true);
      expect(ask).toHaveBeenCalledTimes(3);
      ask.mockRejectedValueOnce(new Error("down"));
      await expect(sharedComments("tok-2", { sample: 101 })).rejects.toThrow("down");
      await sharedComments("tok-2", { sample: 101 });
      expect(ask).toHaveBeenCalledTimes(5);
      // an older ask that fails after Try again does not drop the newer answer
      let fail!: (e: Error) => void;
      ask.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
      const old = sharedComments("tok-3", { sample: 101 });
      const fresh = sharedComments("tok-3", { sample: 101 }, true);
      fail(new Error("down"));
      await expect(old).rejects.toThrow("down");
      expect(sharedComments("tok-3", { sample: 101 })).toBe(fresh);
      expect(ask).toHaveBeenCalledTimes(7);
    } finally {
      ask.mockRestore();
    }
  });
});
