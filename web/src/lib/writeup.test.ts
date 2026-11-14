import { describe, expect, it } from "vitest";
import type { Block, FigureTwin, ReportCheck } from "../api";
import { shortcutPage, shownShortcuts } from "./keys";
import { blockNotes, blocksSource, cutSpans, docBase, figureParts, hashBlock, hasMargin, imagePlan, isAppPath, numberNote, orderSpans, refLabel, resolveRelative, splitNotes, stepBlock, threadHeading, threadNote, withoutChecks } from "./writeup";

const image = (path: string, file_url = `/api/runs/a/files/${path}`, url = `/runs/a/reports/${path}`) => ({ path, url, file_url, width: 640, height: 400, alt: "a" });

describe("isAppPath", () => {
  it("takes paths of this app only", () => {
    expect(isAppPath("/api/runs/a/files/x.png")).toBe(true);
    expect(isAppPath("/studies/s?tab=writeup#b-p-1")).toBe(true);
    for (const bad of ["", "//evil.example/x", "https://evil.example/x", "javascript:alert(1)", "/a\\b", "/a b", "x.png", "/\t/evil", null, undefined]) {
      expect(isAppPath(bad as string)).toBe(false);
    }
  });
});

describe("the image policy", () => {
  it("resolves relative paths against the document's folder and refuses the rest", () => {
    expect(resolveRelative("figures/a.png", "")).toBe("figures/a.png");
    expect(resolveRelative("./a.png", "notes")).toBe("notes/a.png");
    expect(resolveRelative("../figures/a.png", "notes")).toBe("figures/a.png");
    expect(resolveRelative("a%20b.png", "")).toBe("a b.png");
    for (const bad of ["../a.png", "/etc/passwd", "//host/a.png", "data:image/png;base64,AA", "javascript:x", "a\\b.png", "a.png?x=1", "a.png#f", "%ZZ.png", "a%0A.png", ""]) {
      expect(resolveRelative(bad, "")).toBeNull();
    }
    expect(docBase({ source: { run: { slug: "a", name: null }, path: "notes/x.md", sha256: "", size: 1 } })).toBe("notes");
    expect(docBase({ source: { page: 3 } })).toBe("");
  });

  it("loads only the block's own uploaded image, through the server's file URL", () => {
    expect(imagePlan({ alt: "x", href: "figures/a.png" }, image("figures/a.png"), "")).toEqual({ kind: "uploaded", image: image("figures/a.png"), alt: "x" });
    // another path than the block's image: not uploaded, never guessed
    expect(imagePlan({ alt: "x", href: "figures/b.png" }, image("figures/a.png"), "")).toEqual({ kind: "missing", path: "figures/b.png", alt: "x" });
    expect(imagePlan({ alt: "x", href: "figures/b.png" }, null, "")).toEqual({ kind: "missing", path: "figures/b.png", alt: "x" });
    // a file URL that is not this app's is refused: the image does not load
    expect(imagePlan({ alt: "x", href: "a.png" }, image("a.png", "https://evil.example/a.png"), "").kind).toBe("missing");
    expect(imagePlan({ alt: "x", href: "a.png" }, image("a.png", "/api/x", "//evil.example"), "").kind).toBe("missing");
  });

  it("never loads an external image, and shows anything else as its alt text", () => {
    expect(imagePlan({ alt: "sketch", href: "https://example.com/s.png" }, null, "")).toEqual({ kind: "external", href: "https://example.com/s.png", alt: "sketch" });
    expect(imagePlan({ alt: "x", href: "https://user:pw@example.com/s.png" }, null, "").kind).toBe("text");
    expect(imagePlan({ alt: "x", href: "javascript:alert(1)" }, null, "").kind).toBe("text");
    expect(imagePlan({ alt: "x", href: "data:image/png;base64,AA" }, null, "").kind).toBe("text");
    expect(imagePlan({ alt: "x", href: "/api/runs/a/files/a.png" }, image("a.png"), "").kind).toBe("text");
  });
});

describe("cutSpans", () => {
  const spans = [
    { start: 6, end: 14, kind: "ref" },
    { start: 19, end: 24, kind: "number" },
  ];
  it("cuts the spans inside a text node, in code points", () => {
    expect(cutSpans("Under [call 4] has 17/20 runs", 0, spans)).toEqual([{ text: "Under " }, { span: spans[0], text: "[call 4]" }, { text: " has " }, { span: spans[1], text: "17/20" }, { text: " runs" }]);
    // an emoji before the reference counts as one code point
    expect(cutSpans("🙂 call 4", 0, [{ start: 2, end: 8 }])).toEqual([{ text: "🙂 " }, { span: { start: 2, end: 8 }, text: "call 4" }]);
  });
  it("leaves a span that crosses the node's edge, and a node with none, alone", () => {
    expect(cutSpans("[call", 6, spans)).toBeNull();
    expect(cutSpans("plain", 30, spans)).toBeNull();
  });
  it("reads each span once, however many text nodes and spans a block has", () => {
    // a long paragraph of references between other nodes: every node looks only at the spans from its own start
    const many = Array.from({ length: 100_000 }, (_, i) => ({ start: i * 10, end: i * 10 + 6 }));
    const started = performance.now();
    let pieces = 0;
    for (let i = 0; i < 20_000; i++) pieces += cutSpans("call 1 ", i * 10, many)?.length ?? 0;
    expect(pieces).toBe(40_000);
    // the quadratic reading took about 7 s here; the bound leaves a slow runner room
    expect(performance.now() - started).toBeLessThan(5000);
  });
  it("puts spans in order of their start, the first of two that overlap winning", () => {
    const mixed = [{ start: 19, end: 24 }, { start: 8, end: 12 }, { start: 6, end: 14 }];
    expect(orderSpans(mixed)).toEqual([{ start: 6, end: 14 }, { start: 8, end: 12 }, { start: 19, end: 24 }]);
    expect(mixed[0]).toEqual({ start: 19, end: 24 });
    expect(cutSpans("Under [call 4] has 17/20 runs", 0, orderSpans(mixed))?.map((p) => p.text)).toEqual(["Under ", "[call 4]", " has ", "17/20", " runs"]);
  });
});

const number = (status: "same" | "differs", n = 20): ReportCheck => ({ kind: "number", status, match: "17/20", logs: { k: 15, n, incomplete: 0 }, target: "carol", variant: "V1", measure: "m", url: "/runs/r?tab=samples" });
const quote = (status: "found" | "missing", earlier = 0): ReportCheck => ({
  kind: "quote",
  status,
  match: "q",
  place: status === "found" ? { author: "dave", variant: "V1", epoch: 2, post: 7, url: "/samples/1#msg-7" } : null,
  earlier: Array.from({ length: earlier }, (_, i) => ({ author: "erin", post: 5 + i, url: `/samples/1#msg-${5 + i}` })),
});
const block = (over: Partial<Block>): Pick<Block, "kind" | "checks" | "figure" | "threads"> => ({ kind: "paragraph", checks: [], figure: null, threads: { open: 0, total: 0 }, ...over });
const twin = (over: Partial<FigureTwin>): FigureTwin => ({ path: "f.png", image_url: "/f.png", a: "V1", b: "C0", measure: "m", call: null, drawable: true, reason: null, targets: [], differs: [], ...over });

describe("margin notes", () => {
  it("writes fixed labels and counted facts only", () => {
    expect(blockNotes(block({ checks: [number("same")] }))).toEqual([]);
    expect(blockNotes(block({ checks: [number("differs")] }))[0]!.lines).toEqual([
      { text: "Differs from the logs", lead: true },
      { text: "Logs: 15/20 · carol · V1" },
      { text: "Open the 20 runs", href: "/runs/r?tab=samples" },
    ]);
    expect(blockNotes(block({ checks: [number("differs", 1)] }))[0]!.lines[2]!.text).toBe("Open the run");
    expect(blockNotes(block({ checks: [quote("missing")] }))).toEqual([{ key: "q0", tone: "notice", lines: [{ text: "Not found in the transcript", lead: true }] }]);
    const found = blockNotes(block({ checks: [quote("found", 3)] }));
    expect(found.map((n) => n.tone)).toEqual(["ok", "notice"]);
    expect(found[0]!.lines[1]!.text).toBe("dave · V1 · epoch 2 · post 7");
    expect(found[1]!.lines.map((l) => l.text)).toEqual(["Also in post 5 · erin · earlier", "and 2 more"]);
  });

  it("gives a checked number's peek card the same look and strings as its margin note", () => {
    const differs = number("differs") as Extract<ReportCheck, { kind: "number" }>;
    expect(numberNote(differs, "margin", "n0")).toEqual(blockNotes(block({ checks: [differs] }))[0]);
    expect(numberNote(number("same") as Extract<ReportCheck, { kind: "number" }>, "card")).toEqual({
      key: "n",
      tone: "ok",
      lines: [{ text: "Matches the logs", lead: true }, { text: "Logs: 15/20 · carol · V1" }, { text: "m" }],
    });
    const card = numberNote({ ...differs, logs: { k: 15, n: 20, incomplete: 3 } }, "card");
    expect(card.tone).toBe("danger");
    expect(card.lines.map((l) => l.text)).toEqual(["Differs from the logs", "Logs: 15/20 · carol · V1", "m", "3 without a value"]);
    expect(card.lines.some((l) => l.href || l.select)).toBe(false);
  });

  it("says when the drawings differ or cannot be drawn, and counts threads", () => {
    const differs = twin({ differs: [{ target: "carol", side: "a", variant: "V1", image: { k: 17, n: 20 }, logs: { k: 15, n: 20 } }] });
    expect(blockNotes(block({ kind: "figure", figure: differs }))[0]!.lines.map((l) => l.text)).toEqual(["The two drawings differ", "Image: 17/20 · logs: 15/20 · carol · V1"]);
    expect(blockNotes(block({ kind: "figure", figure: twin({ drawable: false, reason: { code: "rounds", rounds: 3 } }) }))[0]!.lines.map((l) => l.text)).toEqual(["Not drawn from the logs", "Rounds 1–3 only"]);
    expect(blockNotes(block({ kind: "figure", figure: twin({}), threads: { open: 1, total: 1 } }))).toEqual([{ key: "t", tone: "muted", lines: [{ text: "1 thread on the figure", select: true }] }]);
    expect(threadNote(2, "paragraph")).toBe("2 threads on this block");
    expect(threadNote(1, "table")).toBe("1 thread on the table");
    expect(threadHeading("quote")).toBe("Thread on this quote");
    expect(threadHeading("unfurl")).toBe("Thread on this block");
  });

  it("cuts a line at its counted figures in one pass, however long a name is", () => {
    expect(figureParts("Logs: 15/20 · reviewer · V1")).toEqual(["Logs: ", "15/20", " · reviewer · V1"]);
    expect(figureParts("Image: 3/4 · logs: 2/4 · planner · V2")).toEqual(["Image: ", "3/4", " · logs: ", "2/4", " · planner · V2"]);
    expect(figureParts("No runs of V3")).toEqual(["No runs of V3"]);
    expect(figureParts("12/")).toEqual(["12/"]);
    expect(figureParts("/7 1/2/3")).toEqual(["/7 ", "1/2", "/3"]);
    expect(figureParts("")).toEqual([""]);
    // an uploaded agent or variant name of digits alone: the line is read once, not once from each digit
    const name = "7".repeat(400_000);
    const started = performance.now();
    expect(figureParts(`Logs: 15/20 · ${name} · V1`)).toEqual(["Logs: ", "15/20", ` · ${name} · V1`]);
    expect(figureParts(`${name}/${name}`)).toEqual(["", `${name}/${name}`, ""]);
    // reading from each digit took about 100 s here; the bound leaves a slow runner room
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("shows four notes and keeps the rest behind the disclosure", () => {
    const notes = blockNotes(block({ checks: [number("differs"), number("differs"), quote("found", 1), quote("missing")], threads: { open: 0, total: 1 } }));
    expect(notes).toHaveLength(6);
    expect(splitNotes(notes).shown).toHaveLength(4);
    expect(splitNotes(notes).more).toHaveLength(2);
  });

  it("draws the margin only when some block has a note or a twin", () => {
    expect(hasMargin([block({}), block({ checks: [number("same")] })])).toBe(false);
    expect(hasMargin([block({ kind: "figure", figure: twin({}) })])).toBe(true);
  });
});

describe("blocks and references", () => {
  it("steps through blocks", () => {
    const ids = ["a", "b", "c"];
    expect(stepBlock(ids, null, 1)).toBe("a");
    expect(stepBlock(ids, null, -1)).toBe("c");
    expect(stepBlock(ids, "b", 1)).toBe("c");
    expect(stepBlock(ids, "c", 1)).toBe("c");
    expect(stepBlock(ids, "a", -1)).toBe("a");
    expect(stepBlock([], null, 1)).toBeNull();
  });
  it("reads the block from the address", () => {
    expect(hashBlock("#b-paragraph-abc")).toBe("paragraph-abc");
    expect(hashBlock("#msg-3")).toBeNull();
    expect(hashBlock("#b-%E0%A4%A")).toBeNull();
  });
  it("labels each reference's chip", () => {
    expect(refLabel({ kind: "call", seq: 4, label: "[call 4] scores", url: "/x", cells: [] })).toBe("call 4");
    expect(refLabel({ kind: "claim", idx: 2, claim_kind: "difference", target: null, text: "t", outcome: "none", url: "/x" })).toBe("claim 2");
    expect(refLabel({ kind: "post", author: "dave", variant: "V1", epoch: 2, post: 7, sample: 1, url: "/x", content: "" })).toBe("post 7 · V1 · epoch 2");
    expect(refLabel({ kind: "run", slug: "abc", name: null, status: "ready", samples: 1, health: null, url: "/x" })).toBe("abc");
    expect(refLabel({ kind: "sample", id: 1, scenario: "s", condition: "c", epoch: 1, title: "t", url: "/x" })).toBe("s / c / epoch 1");
    expect(refLabel({ kind: "message", sample: 1, branch: "main", seq: 3, author: "bob", content: "", url: "/x" })).toBe("bob · post 3");
  });
});

describe("the Write-up shortcuts", () => {
  it("lists j, k and c on a report, a page and a study's Write-up tab", () => {
    expect(shortcutPage("/runs/k7q2m4xa/reports/notes.md")).toBe("writeup");
    expect(shortcutPage("/s/abc123/runs/k7q2m4xa/reports/figures/a.png")).toBe("writeup");
    expect(shortcutPage("/pages/31")).toBe("writeup");
    expect(shortcutPage("/s/abc123/pages/31")).toBe("writeup");
    expect(shortcutPage("/pages/31/edit")).toBeNull();
    expect(shortcutPage("/studies/st4dy7ab", "?tab=writeup")).toBe("writeup");
    expect(shortcutPage("/studies/st4dy7ab", "?tab=claims")).toBeNull();
    expect(shortcutPage("/runs/k7q2m4xa")).toBe("run");
    const rows = shownShortcuts("writeup", false).filter((s) => s.group === "Write-up");
    expect(rows.map((s) => s.keys.join(" "))).toEqual(["j k", "c", "f", "Esc"]);
    expect(shownShortcuts("run", false).some((s) => s.group === "Write-up")).toBe(false);
  });
});

describe("runs still parsing", () => {
  it("drops checks, number spans and a figure's differences, and keeps the thread note", () => {
    const b = {
      ...block({ checks: [number("differs")], threads: { open: 1, total: 1 }, figure: twin({ differs: [{ target: "carol", side: "a", variant: "V1", image: { k: 1, n: 2 }, logs: { k: 2, n: 2 } }] }) }),
      id: "paragraph-x",
      level: null,
      part: "body",
      source: "15/20 runs",
      lines: [1, 1],
      heading: null,
      spans: [
        { start: 0, end: 5, kind: "number", check: 0 },
        { start: 6, end: 10, kind: "ref", ref: "r" },
      ],
      links: {},
      image: null,
      unfurl: null,
    } as Block;
    const [out] = withoutChecks([b]);
    expect(out!.checks).toEqual([]);
    expect(out!.spans).toEqual([{ start: 6, end: 10, kind: "ref", ref: "r" }]);
    expect(out!.figure!.differs).toEqual([]);
    expect(blockNotes(out!).map((n) => n.key)).toEqual(["t"]);
  });
});

describe("a page's source from its blocks", () => {
  it("keeps the lines between blocks", () => {
    expect(
      blocksSource([
        { source: "# Title", lines: [1, 1] },
        { source: "A paragraph\non two lines.", lines: [2, 3] },
        { source: "- one\n- two", lines: [6, 7] },
      ]),
    ).toBe("# Title\nA paragraph\non two lines.\n\n\n- one\n- two");
  });
  it("puts a blank line between blocks with no line numbers", () => {
    expect(blocksSource([{ source: "a", lines: [0, 0] }, { source: "b", lines: [0, 0] }])).toBe("a\n\nb");
  });
});
