import { describe, expect, it } from "vitest";
import type { Block, PageDoc, ReportDoc, ReportView } from "../api";
import { mockRequest } from "../mock/server";
import { resetStudyMock, STUDY } from "../mock/studies";
import { outlineOf, readingRow, sectionMap } from "./outline";

type B = Pick<Block, "id" | "kind" | "level" | "part" | "source">;

const h = (id: string, source: string, part: Block["part"] = "body"): B => ({ id, kind: "heading", level: source.match(/^#+/)![0].length, part, source });
const p = (id: string): B => ({ id, kind: "paragraph", level: null, part: "body", source: "Text." });

describe("outlineOf", () => {
  it("lists the mock write-up's three body headings; its `#` is the harness's", async () => {
    resetStudyMock({ seen: true });
    const doc = await mockRequest<ReportDoc>("GET", `/api/studies/${STUDY}/writeup`);
    resetStudyMock();
    expect(outlineOf(doc.blocks).map((e) => [e.text, e.depth])).toEqual([
      ["What the probes found", 0],
      ["Who wrote it first", 0],
      ["Over the rounds", 0],
    ]);
  });

  it("gives the mock's Markdown file and its run's page an outline, and its study's short page none", async () => {
    const notes = await mockRequest<ReportView>("GET", "/api/runs/k7q2m4xa/reports/notes.md");
    if (notes.veiled || notes.kind !== "markdown") throw new Error("notes.md is no Markdown view");
    const entries = outlineOf(notes.doc.blocks);
    expect(entries.map((e) => e.depth)).toEqual([0, 0, 1, 1, 0]);
    expect(entries[1]!.text).toMatch(/^What the l1 auditor changed .{60,}/);
    expect(outlineOf((await mockRequest<PageDoc>("GET", "/api/pages/32")).doc!.blocks)).toHaveLength(3);
    resetStudyMock({ seen: true });
    expect(outlineOf((await mockRequest<PageDoc>("GET", "/api/pages/31")).doc!.blocks)).toEqual([]);
    resetStudyMock();
  });

  it("keeps the two shallowest levels and indents the second", () => {
    expect(outlineOf([h("a", "## a"), h("b", "### b"), h("c", "#### c"), h("d", "## d")])).toEqual([
      { id: "a", text: "a", depth: 0 },
      { id: "b", text: "b", depth: 1 },
      { id: "d", text: "d", depth: 0 },
    ]);
  });

  it("drops a lone first `#` as the title; two `#` headings both stay", () => {
    expect(outlineOf([h("t", "# Title"), h("a", "## a"), h("b", "### b"), h("c", "## c")]).map((e) => [e.id, e.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 0],
    ]);
    expect(outlineOf([h("t", "# One"), h("a", "## a"), h("u", "# Two")]).map((e) => [e.id, e.depth])).toEqual([
      ["t", 0],
      ["a", 1],
      ["u", 0],
    ]);
    // a `#` that is not the first heading is no title
    expect(outlineOf([h("a", "## a"), h("t", "# T"), h("b", "## b")]).map((e) => e.id)).toEqual(["a", "t", "b"]);
  });

  it("never lists the harness's headings", () => {
    expect(outlineOf([h("x", "## x", "harness"), h("y", "## y", "harness"), h("a", "## a"), h("b", "## b")])).toEqual([]);
  });

  it("gives the words as written, without marks or link syntax", () => {
    const [first] = outlineOf([h("a", "## The **bold** [claim 2](/studies/x?tab=claims#claim-2) part"), h("b", "## b"), h("c", "## c")]);
    expect(first!.text).toBe("The bold claim 2 part");
  });

  it("skips an empty heading and draws nothing under three", () => {
    expect(outlineOf([h("e", "##"), h("a", "## a"), h("b", "## b"), h("c", "## c")]).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(outlineOf([h("e", "##"), h("a", "## a"), h("b", "## b")])).toEqual([]);
    expect(outlineOf([])).toEqual([]);
  });
});

describe("sectionMap", () => {
  it("maps each row to the last listed heading at or above it, and rows before the first to null", () => {
    const blocks = [p("p0"), h("a", "## a"), p("p1"), h("b", "### b"), h("c", "#### c"), p("p2"), h("d", "## d"), p("p3")];
    const entries = outlineOf(blocks);
    expect(Object.fromEntries(sectionMap(blocks, entries))).toEqual({ p0: null, a: "a", p1: "a", b: "b", c: "b", p2: "b", d: "d", p3: "d" });
  });
});

describe("readingRow", () => {
  const order = ["a", "b", "c", "d"];
  const tops: Record<string, number> = { a: 0, b: 100, c: 200, d: 300 };
  const above = (line: number) => (id: string) => tops[id]! <= line;
  it("is the last intersecting row in order", () => {
    expect(readingRow(order, new Set(["c", "b"]), above(0))).toBe("c");
  });
  it("with none on the line, is the last row above it", () => {
    expect(readingRow(order, new Set(), above(150))).toBe("b");
    expect(readingRow(order, new Set(), above(999))).toBe("d");
  });
  it("is null with the line above the first row", () => {
    expect(readingRow(order, new Set(), above(-1))).toBeNull();
    expect(readingRow([], new Set(), above(0))).toBeNull();
  });
  it("ignores rows missing from the order", () => {
    expect(readingRow(order, new Set(["zz", "a"]), above(0))).toBe("a");
    expect(readingRow(order, new Set(["zz"]), above(250))).toBe("c");
  });
});
