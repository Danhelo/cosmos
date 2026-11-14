import { describe, expect, it } from "vitest";
import { printable, printSource } from "./print";

const member = (pathname: string, search = "") => printSource({ origin: "https://cosmos.test", pathname, search, shared: false });

describe("printSource", () => {
  it("names the document's address without where the reader was", () => {
    expect(member("/studies/st4dy7ab", "?panel=threads&tab=writeup&thread=12&comment=3&ask=4&v=2")).toBe("cosmos · https://cosmos.test/studies/st4dy7ab?tab=writeup&v=2");
    expect(member("/runs/k7q2m4xa/reports/notes.md")).toBe("cosmos · https://cosmos.test/runs/k7q2m4xa/reports/notes.md");
    // kept parameters stay as written; an encoded dropped name is dropped too
    expect(member("/search", "?q=a%20b/c&%70anel=x")).toBe("cosmos · https://cosmos.test/search?q=a%20b/c");
  });

  it("leaves no trailing ? when only dropped parameters were there", () => {
    expect(member("/pages/7", "?panel=details&thread=2")).toBe("cosmos · https://cosmos.test/pages/7");
    expect(member("/pages/7", "?")).toBe("cosmos · https://cosmos.test/pages/7");
  });

  it("never prints a share link's address", () => {
    const line = printSource({ origin: "https://cosmos.test", pathname: "/s/tok_FAKE0123456789/runs/k7q2m4xa/reports/notes.md", search: "?tab=writeup", shared: true });
    expect(line).toBe("cosmos · shared link");
    expect(line).not.toContain("/s/");
  });
});

describe("printable", () => {
  it("offers Print on a Markdown report and an image, never while veiled or on an uploaded page", () => {
    expect(printable({ kind: "markdown" })).toBe(true);
    expect(printable({ kind: "image" })).toBe(true);
    expect(printable({ kind: "html" })).toBe(false);
    expect(printable({ kind: "markdown", veiled: true })).toBe(false);
    expect(printable({ veiled: true })).toBe(false);
    expect(printable(null)).toBe(false);
    expect(printable(undefined)).toBe(false);
  });
});
