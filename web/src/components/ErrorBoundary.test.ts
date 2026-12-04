// @vitest-environment jsdom
import { act, createElement as h, useState } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_KEY } from "../lib/crash";
import { clientErrors } from "../lib/feedback";
import { flush, mount } from "../test/dom";
import { AppBoundary, ErrorBoundary, PartBoundary, pageReload, REPORT_URL, RouteBoundary } from "./ErrorBoundary";

function Boom({ error = new Error("bad shape in a card") }: { error?: Error }): never {
  throw error;
}

function button(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent === text);
  if (!found) throw new Error(`no button "${text}" in ${container.innerHTML}`);
  return found;
}

const click = (el: HTMLElement) => act(async () => el.click());

// React's development build rethrows a caught render error as a window error event too; jsdom would print it
const quiet = (event: ErrorEvent) => event.preventDefault();

describe("error boundaries", () => {
  let reloads = 0;
  beforeEach(() => {
    reloads = 0;
    pageReload.run = () => void reloads++;
    sessionStorage.clear();
    // React reports every caught error on the console; the tests check the notices instead
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    window.addEventListener("error", quiet);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.removeEventListener("error", quiet);
  });

  it("shows the fallback in place of a child that throws, and renders it again on reset", async () => {
    let fail = true;
    function Flaky() {
      if (fail) throw new Error("once");
      return h("p", null, "fine");
    }
    const m = await mount(h(ErrorBoundary, { fallback: (e: Error, reset: () => void) => h("button", { onClick: reset }, e.message) }, h(Flaky)));
    expect(m.container.textContent).toBe("once");
    fail = false;
    await click(button(m.container, "once"));
    expect(m.container.textContent).toBe("fine");
    await m.unmount();
  });

  it("records a caught error for the feedback report", async () => {
    const m = await mount(h(ErrorBoundary, { fallback: () => null }, h(Boom, { error: new Error("into the ring") })));
    expect(clientErrors.list().some((e) => e.message?.includes("into the ring"))).toBe(true);
    await m.unmount();
  });

  it("tries the children again when the reset key changes", async () => {
    function Host() {
      const [key, setKey] = useState(0);
      return h("div", null, h("button", { onClick: () => setKey(1) }, "next"), h(ErrorBoundary, { resetKey: key, fallback: () => h("p", null, "crashed") }, key === 0 ? h(Boom) : h("p", null, "recovered")));
    }
    const m = await mount(h(Host));
    expect(m.container.textContent).toContain("crashed");
    await click(button(m.container, "next"));
    expect(m.container.textContent).toContain("recovered");
    await m.unmount();
  });

  it("gives the whole app a notice with the message, Reload and a report link, never the stack", async () => {
    const error = new Error("bad shape in a card");
    error.stack = "Error: bad shape in a card\n    at Card (Card.tsx:10:5)";
    const m = await mount(h(AppBoundary, null, h(Boom, { error })));
    const notice = m.container.querySelector("[data-error-boundary=app]")!;
    expect(notice.querySelector("h1")?.textContent).toBe("Something went wrong");
    expect(notice.textContent).toContain("bad shape in a card");
    expect(notice.textContent).not.toContain("Card.tsx");
    const report = notice.querySelector("a")!;
    expect(report.getAttribute("href")).toBe(REPORT_URL);
    expect(report.getAttribute("rel")).toContain("noreferrer");
    await click(button(m.container, "Reload"));
    expect(reloads).toBe(1);
    await m.unmount();
  });

  it("keeps a page's crash inside the page, with Try again and feedback, and clears it on navigation", async () => {
    const feedback = vi.fn();
    const tree = h(
      MemoryRouter,
      { initialEntries: ["/runs/a"] },
      h(Link, { to: "/inbox" }, "Inbox"),
      h(RouteBoundary, { onFeedback: feedback }, h(Pages)),
    );
    const m = await mount(tree);
    const notice = m.container.querySelector("[data-error-boundary=page]")!;
    expect(notice.querySelector("h1")?.textContent).toBe("This page hit an error");
    expect(m.container.querySelector("a")?.textContent).toBe("Inbox");
    await click(button(m.container, "Send feedback"));
    expect(feedback).toHaveBeenCalledOnce();
    await click(m.container.querySelector("a")!);
    expect(m.container.querySelector("[data-error-boundary]")).toBeNull();
    expect(m.container.textContent).toContain("inbox page");
    await m.unmount();
  });

  it("reloads once for a chunk a deploy removed, then shows the new-version notice", async () => {
    const chunk = new TypeError("Failed to fetch dynamically imported module: /assets/RunPage-old.js");
    const first = await mount(h(AppBoundary, null, h(Boom, { error: chunk })));
    await flush();
    expect(reloads).toBe(1);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).not.toBeNull();
    expect(first.container.querySelector("[data-error-boundary=chunk] h1")?.textContent).toBe("A new version of cosmos is available");
    await first.unmount();
    // the page came back with the same failure (the chunk is gone from the new build too): no second reload
    const second = await mount(h(AppBoundary, null, h(Boom, { error: chunk })));
    await flush();
    expect(reloads).toBe(1);
    expect(second.container.querySelector("[data-error-boundary=chunk]")).not.toBeNull();
    await second.unmount();
  });

  it("shows a part's failure in its place, and Try again renders it again", async () => {
    let fail = true;
    function Tab() {
      if (fail) throw new Error("tab broke");
      return h("p", null, "tab");
    }
    const m = await mount(h("section", null, h("h1", null, "Sample"), h(PartBoundary, { label: "This tab" }, h(Tab))));
    expect(m.container.querySelector("h1")?.textContent).toBe("Sample");
    expect(m.container.querySelector("[data-error-boundary=part]")?.textContent).toContain("This tab could not be shown.");
    fail = false;
    await click(button(m.container, "Try again"));
    expect(m.container.textContent).toContain("tab");
    expect(m.container.querySelector("[data-error-boundary]")).toBeNull();
    await m.unmount();
  });
});

/** A page at /runs/a that crashes, and an inbox that does not. */
function Pages() {
  return h(Routes, null, h(Route, { path: "/runs/a", element: h(Boom) }), h(Route, { path: "/inbox", element: h("p", null, "inbox page") }));
}
