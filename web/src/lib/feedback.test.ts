import { describe, expect, it } from "vitest";
import {
  ErrorRing,
  base64Bytes,
  collectContext,
  contextParts,
  cut,
  errorLine,
  firstFrame,
  headline,
  installErrorCapture,
  pageContext,
  pageLink,
  recordApiError,
  recordError,
  splitHeadline,
  withoutParts,
} from "./feedback";

const AT = new Date("2026-10-29T12:00:00Z");

describe("error ring buffer", () => {
  it("keeps the newest five, oldest first", () => {
    const ring = new ErrorRing();
    for (let i = 0; i < 8; i += 1) ring.push({ kind: "error", message: `boom ${i}` }, AT);
    expect(ring.list().map((e) => e.message)).toEqual(["boom 3", "boom 4", "boom 5", "boom 6", "boom 7"]);
    expect(ring.list()[0]!.at).toBe("2026-10-29T12:00:00.000Z");
    ring.clear();
    expect(ring.list()).toEqual([]);
  });

  it("cuts messages and frames to 300 characters", () => {
    const ring = new ErrorRing();
    ring.push({ kind: "error", message: "m".repeat(1000), frame: "f".repeat(301) });
    ring.push({ kind: "error", message: "m".repeat(300) });
    const [long, exact] = ring.list();
    expect(long!.message).toHaveLength(300);
    expect(long!.message!.endsWith("…")).toBe(true);
    expect(long!.frame).toHaveLength(300);
    expect(exact!.message).toBe("m".repeat(300));
  });

  it("hands out copies", () => {
    const ring = new ErrorRing(2);
    ring.push({ kind: "error", message: "a" });
    ring.list()[0]!.message = "changed";
    expect(ring.list()[0]!.message).toBe("a");
  });

  it("records errors, rejections and failed API calls", () => {
    const ring = new ErrorRing();
    const error = new TypeError("x is undefined");
    error.stack = "TypeError: x is undefined\n    at render (https://cosmos.test/assets/index.js:1:200)\n    at commit (https://cosmos.test/assets/index.js:2:30)";
    recordError("error", error, ring);
    recordError("rejection", { reason: "nope" }, ring);
    recordError("rejection", "plain text", ring);
    recordApiError("GET", "/api/samples/12", Object.assign(new Error("sample not found"), { status: 404 }), ring);
    recordApiError("POST", "/api/feedback", new TypeError("Failed to fetch"), ring);
    const [js, object, text, api, network] = ring.list();
    expect(js).toMatchObject({ kind: "error", message: "TypeError: x is undefined", frame: "render (https://cosmos.test/assets/index.js:1:200)" });
    expect(object).toMatchObject({ kind: "rejection", message: '{"reason":"nope"}' });
    expect(text!.message).toBe("plain text");
    expect(api).toMatchObject({ kind: "api", method: "GET", path: "/api/samples/12", status: 404, message: "sample not found" });
    expect(network!.status).toBeNull();
    expect(errorLine(api!)).toBe("GET /api/samples/12 → 404");
    expect(errorLine(network!)).toBe("POST /api/feedback → no answer");
  });

  it("keeps a share link's path without its token", () => {
    const ring = new ErrorRing();
    const failed = Object.assign(new Error("not found"), { status: 404 });
    recordApiError("GET", "/api/shared/s3cr3t-T0k3n/samples/12?branch=branch-0", failed, ring);
    recordApiError("GET", "/api/shared/s3cr3t-T0k3n", failed, ring);
    recordApiError("GET", "/api/shared/s3cr3t-T0k3n?x=1", failed, ring);
    expect(ring.list().map((e) => e.path)).toEqual(["/api/shared/…/samples/12?branch=branch-0", "/api/shared/…", "/api/shared/…?x=1"]);
    expect(JSON.stringify(ring.list())).not.toContain("s3cr3t");
  });

  it("listens to window errors and rejections until unsubscribed", () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const target = {
      addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    } as unknown as Window;
    const ring = new ErrorRing();
    const stop = installErrorCapture(target, ring);
    listeners.get("error")!({ error: new RangeError("too deep"), message: "too deep" });
    listeners.get("error")!({ error: null, message: "" }); // an <img> that failed to load
    listeners.get("unhandledrejection")!({ reason: new Error("lost") });
    expect(ring.list().map((e) => [e.kind, e.message])).toEqual([
      ["error", "RangeError: too deep"],
      ["rejection", "Error: lost"],
    ]);
    stop();
    expect(listeners.size).toBe(0);
  });
});

describe("stack frames", () => {
  it("takes the first frame of V8 and Firefox stacks", () => {
    expect(firstFrame("Error: boom\n    at a (https://x/app.js:1:2)\n    at b (https://x/app.js:3:4)")).toBe("a (https://x/app.js:1:2)");
    expect(firstFrame("a@https://x/app.js:1:2\nb@https://x/app.js:3:4")).toBe("a@https://x/app.js:1:2");
    expect(firstFrame("@https://x/app.js:10:5")).toBe("@https://x/app.js:10:5");
    expect(firstFrame("Error: no frames here")).toBeUndefined();
    expect(firstFrame(undefined)).toBeUndefined();
    expect(firstFrame(`    at ${"x".repeat(400)}`)).toHaveLength(300);
  });

  it("cuts with an ellipsis", () => {
    expect(cut("abc", 3)).toBe("abc");
    expect(cut("abcd", 3)).toBe("ab…");
  });
});

describe("page context", () => {
  it("reads a sample page: sample, branch, tab, message and the run the page knows", () => {
    const location = { pathname: "/samples/101", search: "?branch=branch-1&tab=diff", hash: "#msg-12" };
    expect(pageContext(location, "ma-auto-evals", { run: "k7q2m4xa" })).toEqual({
      path: "/samples/101",
      query: "?branch=branch-1&tab=diff",
      hash: "#msg-12",
      project: "ma-auto-evals",
      run: "k7q2m4xa",
      sample: 101,
      branch: "branch-1",
      tab: "diff",
      message: 12,
    });
  });

  it("keeps a range link's messages", () => {
    const location = { pathname: "/samples/5", search: "?branch=branch-0", hash: "#msg-12-18" };
    const context = pageContext(location, "p1");
    expect(context).toMatchObject({ hash: "#msg-12-18", sample: 5, message: 12, message_to: 18 });
    expect(pageContext({ ...location, hash: "#msg-18-12" }, "p1")).toMatchObject({ message: 12, message_to: 18 });
    expect(pageContext({ ...location, hash: "#msg-7-7" }, "p1").message_to).toBeUndefined();
    expect(contextParts(context).find((part) => part.key === "where")?.value).toContain("messages #12–18");
    expect(pageLink(context)).toBe("/samples/5?branch=branch-0#msg-12-18");
  });

  it("keeps only message anchors and names the project of /p/ pages", () => {
    expect(pageContext({ pathname: "/p/red-team/interventions", search: "", hash: "#top" }, "other")).toEqual({
      path: "/p/red-team/interventions",
      project: "red-team",
    });
    expect(pageContext({ pathname: "/runs/abc12345", search: "?", hash: "" }, "red-team")).toEqual({
      path: "/runs/abc12345",
      project: "red-team",
      run: "abc12345",
    });
    // Pages outside a project do not claim the last project opened.
    expect(pageContext({ pathname: "/settings/tokens", search: "", hash: "" }, "red-team")).toEqual({ path: "/settings/tokens" });
    expect(pageContext({ pathname: "/samples/7", search: "", hash: "" }).tab).toBe("transcript");
    // A sample page names its own project, whatever the last one opened was.
    expect(pageContext({ pathname: "/samples/7", search: "", hash: "" }, "red-team", { run: "r1", project: "ma-auto-evals" })).toMatchObject({
      project: "ma-auto-evals",
      run: "r1",
    });
  });

  it("adds the environment, keeping the last five errors", () => {
    const errors = Array.from({ length: 7 }, (_, i) => ({ kind: "error" as const, message: `e${i}` }));
    const context = collectContext(
      { path: "/" },
      { appVersion: "9e98af1", serverVersion: "0.1.0", userAgent: "UA", viewport: { width: 390, height: 844 }, pixelRatio: 2.625, theme: "dark", errors },
    );
    expect(context).toMatchObject({ app_version: "9e98af1", server_version: "0.1.0", user_agent: "UA", viewport: { width: 390, height: 844 }, pixel_ratio: 2.63, theme: "dark" });
    expect(context.errors!.map((e) => e.message)).toEqual(["e2", "e3", "e4", "e5", "e6"]);
    expect(collectContext({ path: "/" }, { errors: [] })).toEqual({ path: "/" });
  });
});

describe("preview and removal", () => {
  const context = collectContext(pageContext({ pathname: "/samples/5", search: "?branch=branch-0", hash: "#msg-2" }, "p1", { run: "r1" }), {
    appVersion: "abc",
    serverVersion: "0.1.0",
    userAgent: "Mozilla/5.0",
    viewport: { width: 1280, height: 800 },
    pixelRatio: 1,
    theme: "light",
    errors: [
      { kind: "error", message: "TypeError: x", frame: "f (a.js:1:1)" },
      { kind: "api", method: "GET", path: "/api/runs", status: 500 },
    ],
  });

  it("lists every part that will be sent", () => {
    expect(contextParts(context).map((p) => [p.key, p.label, p.value])).toEqual([
      ["page", "Page", "/samples/5?branch=branch-0#msg-2"],
      ["where", "Looking at", "project p1 · run r1 · sample 5 · branch-0 · message #2 · transcript tab"],
      ["versions", "Versions", "app abc · server 0.1.0"],
      ["browser", "Browser", "Mozilla/5.0"],
      ["screen", "Screen", "1280×800 @1x · light theme"],
      ["error:0", "Error", "TypeError: x"],
      ["error:1", "Failed request", "GET /api/runs → 500"],
    ]);
    expect(contextParts(context)[5]!.title).toBe("TypeError: x\n  at f (a.js:1:1)");
  });

  it("removes parts and single errors", () => {
    const kept = withoutParts(context, new Set(["browser", "where", "error:0"]));
    expect(kept.user_agent).toBeUndefined();
    expect(kept.sample).toBeUndefined();
    expect(kept.run).toBeUndefined();
    expect(kept.path).toBe("/samples/5");
    expect(kept.errors).toEqual([{ kind: "api", method: "GET", path: "/api/runs", status: 500 }]);
    expect(contextParts(kept).map((p) => p.key)).toEqual(["page", "versions", "screen", "error:0"]);
    const bare = withoutParts(context, new Set(["page", "where", "versions", "browser", "screen", "error:0", "error:1"]));
    expect(bare).toEqual({});
    expect(withoutParts(context, new Set())).toEqual(context);
  });

  it("names a report by its first line and links back to its page", () => {
    expect(headline("\n  Diff tab is blank  \nmore")).toBe("Diff tab is blank");
    expect(headline("x".repeat(100))).toHaveLength(80);
    expect(headline("   ")).toBe("");
    expect(splitHeadline("Diff tab is blank\n\nOn sample 5.\nAlways.")).toEqual({ title: "Diff tab is blank", rest: "On sample 5.\nAlways." });
    expect(splitHeadline("Only one line")).toEqual({ title: "Only one line", rest: "" });
    const long = `${"word ".repeat(30)}end`;
    expect(splitHeadline(long)).toEqual({ title: `${long.slice(0, 79)}…`, rest: long });
    expect(pageLink({ path: "/samples/5", query: "?tab=diff", hash: "#msg-3" })).toBe("/samples/5?tab=diff#msg-3");
    expect(pageLink({ path: "/runs/a", hash: "#elsewhere" })).toBe("/runs/a");
    expect(pageLink({ path: "/p/default/search", query: "?q=x" })).toBe("/p/default/search?q=x");
    for (const path of ["//evil.example/x", "/\\evil.example/login", "/\t/evil.example", "/a\\b", "/a b", "https://evil.example/"]) {
      expect(pageLink({ path }), path).toBeUndefined();
    }
    expect(pageLink({})).toBeUndefined();
  });

  it("measures a base64 screenshot", () => {
    expect(base64Bytes("data:image/png;base64,AAAA")).toBe(3);
    expect(base64Bytes("AAA=")).toBe(2);
    expect(base64Bytes("AA==")).toBe(1);
  });
});
