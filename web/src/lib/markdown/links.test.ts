import { describe, expect, it } from "vitest";
import { citation, hostOf, safeHref } from "./links";

const ORIGIN = "https://cosmos.test";

describe("safeHref", () => {
  it("accepts http(s) URLs, in-app paths and fragments", () => {
    const ok: [string, string, "app" | "external"][] = [
      ["https://example.org", "https://example.org/", "external"],
      ["http://example.org/a?b=c#d", "http://example.org/a?b=c#d", "external"],
      ["HTTPS://Example.org/A", "https://example.org/A", "external"],
      ["/runs/abc", "/runs/abc", "app"],
      ["/samples/12?branch=branch-1#msg-16", "/samples/12?branch=branch-1#msg-16", "app"],
      ["#msg-3", "#msg-3", "app"],
      // an absolute URL on the app's origin becomes an in-app path
      ["https://cosmos.test/runs/abc?tab=files#x", "/runs/abc?tab=files#x", "app"],
      // a backslash after the path is part of the query
      ["/search?q=a\\b", "/search?q=a\\b", "app"],
    ];
    for (const [raw, href, scope] of ok) expect(safeHref(raw, ORIGIN), raw).toEqual({ href, scope });
  });

  it("refuses every other scheme, protocol-relative URLs, backslashes, user info and relative paths", () => {
    const refused = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java%09script:alert(1)",
      "&#106;avascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox",
      "file:///etc/passwd",
      "blob:https://cosmos.test/x",
      "mailto:a@example.org",
      "ftp://example.org",
      "//evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "https:\\\\evil.example",
      "https://user:pw@host.example",
      "https://user@host.example",
      "http:evil.example",
      "relative/path",
      "runs/abc",
      "./x",
      "",
      `https://example.org/${"a".repeat(2000)}`,
      "https://exa\u0000mple.org",
      "https://example.org/‮",
    ];
    for (const raw of refused) expect(safeHref(raw, ORIGIN), JSON.stringify(raw)).toBeNull();
  });

  it("refuses a URL on the app's origin whose path alone would be protocol-relative", () => {
    // "//evil.example" as an in-app path is another host's address
    const refused = [
      "https://cosmos.test//evil.example",
      "https://cosmos.test//evil.example/login?next=1#x",
      "https://cosmos.test/.//evil.example",
      "https://cosmos.test/a/..//evil.example",
      "https://cosmos.test/%2e//evil.example",
      "https://cosmos.test/%2E%2e/%2e//evil.example",
      "HTTPS://COSMOS.TEST:443//evil.example",
      "https://cosmos.test///evil.example",
    ];
    for (const raw of refused) expect(safeHref(raw, ORIGIN), raw).toBeNull();
    // the same path on another origin is that origin's own
    expect(safeHref("https://example.org//a", ORIGIN)).toEqual({ href: "https://example.org//a", scope: "external" });
    expect(safeHref("https://cosmos.test/a//b", ORIGIN)).toEqual({ href: "/a//b", scope: "app" });
  });

  it("names an external link's host", () => {
    expect(hostOf("https://example.org:8080/a")).toBe("example.org:8080");
    expect(hostOf("nonsense")).toBe("");
  });
});

describe("citation", () => {
  it("recognises every form with its label and title", () => {
    const cases: [string, object][] = [
      ["/samples/12?branch=branch-1#msg-16", { kind: "message", label: "#16", title: "message #16 on branch-1 of sample 12", sample: 12, branch: "branch-1", seq: 16 }],
      ["/samples/12#msg-16", { kind: "message", label: "#16", title: "message #16 of sample 12", branch: null }],
      ["/samples/12#msg-0", { kind: "message", label: "#0", title: "message #0 of sample 12", seq: 0 }],
      ["/samples/12#msg-0-3", { kind: "range", label: "#0–3", title: "messages #0–3 of sample 12", seq: 0, to: 3 }],
      ["/samples/12?branch=branch-1#msg-12-18", { kind: "range", label: "#12–18", title: "messages #12–18 on branch-1 of sample 12", seq: 12, to: 18 }],
      ["/samples/12?branch=branch-1&rev=11", { kind: "moment", label: "r11", title: "r11 on branch-1 of sample 12", rev: "11" }],
      ["/samples/12?branch=branch-1", { kind: "branch", label: "branch-1", title: "branch-1 of sample 12" }],
      ["/samples/12", { kind: "sample", label: "sample 12", title: "sample 12", sample: 12 }],
      ["/runs/k7q2m4xa", { kind: "run", label: "k7q2m4xa", title: "run k7q2m4xa", slug: "k7q2m4xa" }],
      ["/studies/st4dy7ab", { kind: "study", label: "st4dy7ab", title: "study st4dy7ab" }],
      ["/studies/st4dy7ab?tab=claims#claim-3", { kind: "claim", label: "claim 3", title: "claim 3 of study st4dy7ab", claim: 3 }],
      ["/studies/st4dy7ab?tab=claims&claim=4", { kind: "claim", label: "claim 4", claim: 4 }],
    ];
    for (const [path, expected] of cases) expect(citation(path), path).toMatchObject({ href: path, ...expected });
  });

  it("keeps the kind query and the agent view parameter in the href", () => {
    const path = "/samples/12?branch=branch-1&kind=channel&view=agent:coder#msg-4";
    expect(citation(path)).toMatchObject({ kind: "message", href: path, seq: 4 });
  });

  it("leaves other paths as plain links", () => {
    for (const path of [
      "/samples/abc",
      "/samples/0",
      "/samples/12#msg-x",
      "/samples/12#msg-18-12",
      "/samples/12#msg-00",
      "/samples/12#msg-3-0",
      "/samples/12#notes",
      "/samples/12?rev=x",
      "/runs/abc/files",
      "/runs/abc#x",
      "/studies/abc#claim-0",
      "/p/proj",
      "/samples/12/extra",
      "https://cosmos.test/runs/abc",
      "//runs/abc",
      "#msg-3",
    ]) {
      expect(citation(path), path).toBeNull();
    }
  });
});
