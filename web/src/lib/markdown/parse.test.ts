import { describe, expect, it } from "vitest";
import type { MentionRef } from "../../api";
import { parseMarkdown } from "./parse";
import { toPlainText } from "./plain";
import type { Block, Inline } from "./types";

const ORIGIN = "https://cosmos.test";
const blocks = (text: string, mentions?: MentionRef[]) => parseMarkdown(text, { origin: ORIGIN, mentions }).children;
const one = (text: string) => blocks(text)[0]!;
const inl = (text: string) => {
  const b = one(text);
  if (b.type !== "paragraph") throw new Error(`not a paragraph: ${b.type}`);
  return b.children;
};
const t = (value: string, offset: number): Inline => ({ type: "text", value, offset });
const types = (list: Block[]) => list.map((b) => b.type);

/** Every text node with its offset, in order, through the whole tree. */
function texts(list: Block[]): { value: string; offset: number }[] {
  const out: { value: string; offset: number }[] = [];
  const walk = (nodes: Inline[]) => {
    for (const n of nodes) {
      if (n.type === "text") out.push({ value: n.value, offset: n.offset });
      else if ("children" in n) walk(n.children);
    }
  };
  const visit = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type === "paragraph" || b.type === "heading") walk(b.children);
      else if (b.type === "quote") visit(b.children);
      else if (b.type === "list") b.items.forEach(visit);
      else if (b.type === "table") [b.head, ...b.rows].forEach((row) => row.forEach(walk));
    }
  };
  visit(list);
  return out;
}

describe("blocks", () => {
  it("reads paragraphs, and every newline inside one is a line break", () => {
    expect(blocks("one\ntwo\n\nthree")).toEqual([
      { type: "paragraph", children: [t("one", 0), { type: "break" }, t("two", 4)] },
      { type: "paragraph", children: [t("three", 9)] },
    ]);
    expect(blocks("a\r\nb")).toEqual([{ type: "paragraph", children: [t("a", 0), { type: "break" }, t("b", 3)] }]);
    expect(blocks("  \n\n")).toEqual([]);
  });

  it("reads ATX headings with an optional closing run", () => {
    expect(one("# Title")).toEqual({ type: "heading", level: 1, children: [t("Title", 2)] });
    expect(one("### Deep ##")).toEqual({ type: "heading", level: 3, children: [t("Deep", 4)] });
    expect(one("###### Six")).toMatchObject({ level: 6 });
    expect(one("   ## Indented")).toMatchObject({ type: "heading", level: 2 });
    expect(one("# C#")).toEqual({ type: "heading", level: 1, children: [t("C#", 2)] });
    // not headings: seven hashes, no space, four spaces of indent
    expect(types(blocks("####### seven"))).toEqual(["paragraph"]);
    expect(types(blocks("#tag"))).toEqual(["paragraph"]);
    expect(types(blocks("    # indented"))).toEqual(["paragraph"]);
  });

  it("reads thematic breaks, and a --- under text is a rule, not a setext heading", () => {
    for (const hr of ["***", "---", "___", " - - -", "*  *  *  *"]) expect(types(blocks(hr)), hr).toEqual(["hr"]);
    expect(types(blocks("Title\n---"))).toEqual(["paragraph", "hr"]);
    expect(types(blocks("Title\n==="))).toEqual(["paragraph"]);
    expect(types(blocks("--"))).toEqual(["paragraph"]);
  });

  it("reads fenced code with its info word as a label", () => {
    expect(one("```py extra\nprint(1)\n  x\n```")).toEqual({ type: "code", info: "py", text: "print(1)\n  x" });
    expect(one("~~~~\na\n~~~\n~~~~")).toEqual({ type: "code", info: "", text: "a\n~~~" });
    // an open fence runs to the end
    expect(one("```\na\n\nb")).toEqual({ type: "code", info: "", text: "a\n\nb" });
    // the fence's indent comes off the content
    expect(one("  ```\n  a\n    b\n  ```")).toEqual({ type: "code", info: "", text: "a\n  b" });
    // an info word outside [A-Za-z0-9+#._-] or over 20 characters is no label
    expect(one("```<script>\nx\n```")).toMatchObject({ info: "" });
    expect(one(`\`\`\`${"a".repeat(21)}\nx\n\`\`\``)).toMatchObject({ info: "" });
    expect(one("```c++\nx\n```")).toMatchObject({ info: "c++" });
    // a backtick fence's info has no backtick
    expect(types(blocks("``` a`b\nx"))).toEqual(["paragraph"]);
    // markdown inside a fence is text
    expect(one("```\n# not a heading\n*x*\n```")).toMatchObject({ text: "# not a heading\n*x*" });
  });

  it("reads block quotes with lazy continuation lines", () => {
    expect(one("> a\nb\n> c")).toEqual({ type: "quote", children: [{ type: "paragraph", children: [t("a", 2), { type: "break" }, t("b", 4), { type: "break" }, t("c", 8)] }] });
    expect(one(">no space")).toEqual({ type: "quote", children: [{ type: "paragraph", children: [t("no space", 1)] }] });
    expect(blocks("> a\n\nb").map((b) => b.type)).toEqual(["quote", "paragraph"]);
    expect(one("> # h\n> - x")).toMatchObject({ type: "quote", children: [{ type: "heading" }, { type: "list" }] });
    expect(one("> > nested")).toMatchObject({ type: "quote", children: [{ type: "quote" }] });
  });

  it("reads lists: bullets, ordered lists with their start, nesting and items of several blocks", () => {
    expect(one("- a\n- b")).toEqual({
      type: "list",
      ordered: false,
      start: 1,
      items: [[{ type: "paragraph", children: [t("a", 2)] }], [{ type: "paragraph", children: [t("b", 6)] }]],
    });
    expect(one("3. c\n4. d")).toMatchObject({ type: "list", ordered: true, start: 3, items: [[{}], [{}]] });
    expect(one("1) x\n2) y")).toMatchObject({ ordered: true, items: [[{}], [{}]] });
    expect(one("- a\n  - b\n    - c")).toMatchObject({ items: [[{ type: "paragraph" }, { type: "list", items: [[{ type: "paragraph" }, { type: "list" }]] }]] });
    expect(one("- a\n\n  more\n- b")).toMatchObject({ items: [[{ type: "paragraph" }, { type: "paragraph" }], [{ type: "paragraph" }]] });
    // a lazy line continues the item's paragraph
    expect(one("- a\nb")).toMatchObject({ items: [[{ type: "paragraph", children: [t("a", 2), { type: "break" }, t("b", 4)] }]] });
    // a change of bullet starts a new list
    expect(types(blocks("- a\n* b"))).toEqual(["list", "list"]);
    expect(types(blocks("- a\n\nb"))).toEqual(["list", "paragraph"]);
    // not markers: no space, ten digits
    expect(types(blocks("-a"))).toEqual(["paragraph"]);
    expect(types(blocks("1234567890. x"))).toEqual(["paragraph"]);
    // an ordered list interrupts a paragraph only from 1; a bullet always
    expect(types(blocks("a\n2. b"))).toEqual(["paragraph"]);
    expect(types(blocks("a\n1. b"))).toEqual(["paragraph", "list"]);
    expect(types(blocks("a\n- b"))).toEqual(["paragraph", "list"]);
    expect(one("-\n  a")).toMatchObject({ type: "list", items: [[{ type: "paragraph" }]] });
  });

  it("nests lists 4 deep and quotes 3 deep; deeper markers are text", () => {
    const list = Array.from({ length: 6 }, (_, i) => `${"  ".repeat(i)}- l${i}`).join("\n");
    let depth = 0;
    let b: Block | undefined = one(list);
    while (b?.type === "list") {
      depth++;
      b = b.items[0]!.find((x) => x.type === "list");
    }
    expect(depth).toBe(4);
    expect(toPlainText(parseMarkdown(list))).toContain("- l4");
    let quotes = 0;
    let q: Block | undefined = one(">>>>> deep");
    while (q?.type === "quote") {
      quotes++;
      q = q.children[0];
    }
    expect(quotes).toBe(3);
    expect(q).toEqual({ type: "paragraph", children: [t(">> deep", 3)] });
  });

  it("reads GFM tables with alignment, short and long rows", () => {
    expect(one("| a | b | c |\n|:--|--:|:-:|\n| 1 | 2 |\n| 3 | 4 | 5 | 6 |")).toEqual({
      type: "table",
      align: ["left", "right", "center"],
      head: [[t("a", 2)], [t("b", 6)], [t("c", 10)]],
      rows: [
        [[t("1", 30)], [t("2", 34)], []],
        [[t("3", 40)], [t("4", 44)], [t("5", 48)]],
      ],
    });
    expect(one("a | b\n--- | ---\nc | d")).toMatchObject({ type: "table", align: [null, null], rows: [[[t("c", 16)], [t("d", 20)]]] });
    // an escaped pipe stays in its cell
    expect(one("| a \\| b |\n|---|")).toMatchObject({ type: "table", head: [[t("a ", 2), t("| b", 5)]] });
    // the delimiter row must have the header's cell count
    expect(types(blocks("| a | b |\n|---|"))).toEqual(["paragraph"]);
    // a table ends at a blank line
    expect(types(blocks("| a |\n|---|\n| 1 |\n\nafter"))).toEqual(["table", "paragraph"]);
    // a table interrupts a paragraph
    expect(types(blocks("text\n| a |\n|---|"))).toEqual(["paragraph", "table"]);
  });

  it("limits tables to 30 columns and 500 rows", () => {
    const header = (n: number) => `|${Array.from({ length: n }, (_, i) => ` c${i} `).join("|")}|\n|${"---|".repeat(n)}`;
    expect(one(header(30))).toMatchObject({ type: "table" });
    expect(types(blocks(header(31)))).toEqual(["paragraph"]);
    const rows = `${header(1)}\n${Array.from({ length: 502 }, (_, i) => `| ${i} |`).join("\n")}`;
    const list = blocks(rows);
    expect(list[0]).toMatchObject({ type: "table" });
    expect((list[0] as Extract<Block, { type: "table" }>).rows).toHaveLength(500);
    expect(list.slice(1).map((b) => b.type)).toEqual(["paragraph"]);
  });

  it("renders as text what it does not support", () => {
    // raw HTML, entities, indented code, reference links, footnotes, task boxes, math
    expect(inl("<b>x</b>")).toEqual([t("<b>x</b>", 0)]);
    expect(inl("&amp; &copy;")).toEqual([t("&amp; &copy;", 0)]);
    expect(one("    code")).toEqual({ type: "paragraph", children: [t("code", 4)] });
    expect(types(blocks("[a]: /x\n\n[a]"))).toEqual(["paragraph", "paragraph"]);
    expect(inl("[a][b] [c]")).toEqual([t("[a][b] [c]", 0)]);
    expect(inl("x[^1]")).toEqual([t("x[^1]", 0)]);
    expect(one("- [ ] task")).toMatchObject({ items: [[{ type: "paragraph", children: [t("[ ] task", 2)] }]] });
    expect(inl("$x^2$")).toEqual([t("$x^2$", 0)]);
    expect(blocks("<div>\nhi\n</div>")).toEqual([{ type: "paragraph", children: [t("<div>", 0), { type: "break" }, t("hi", 6), { type: "break" }, t("</div>", 9)] }]);
  });
});

describe("inlines", () => {
  it("reads emphasis by CommonMark's flanking rules", () => {
    expect(inl("*a* _b_ **c** __d__")).toEqual([
      { type: "em", children: [t("a", 1)] },
      t(" ", 3),
      { type: "em", children: [t("b", 5)] },
      t(" ", 7),
      { type: "strong", children: [t("c", 10)] },
      t(" ", 13),
      { type: "strong", children: [t("d", 16)] },
    ]);
    expect(inl("***x***")).toEqual([{ type: "em", children: [{ type: "strong", children: [t("x", 3)] }] }]);
    expect(inl("snake_case_name")).toEqual([t("snake_case_name", 0)]);
    expect(inl("a * b * c")).toEqual([t("a * b * c", 0)]);
    expect(inl("*a **b** c*")).toEqual([{ type: "em", children: [t("a ", 1), { type: "strong", children: [t("b", 5)] }, t(" c", 8)] }]);
    expect(inl("**a*")).toEqual([t("*", 0), { type: "em", children: [t("a", 2)] }]);
    // the rule of three
    expect(inl("*a**b*")).toEqual([{ type: "em", children: [t("a**b", 1)] }]);
    expect(inl("*unclosed")).toEqual([t("*unclosed", 0)]);
  });

  it("reads strikethrough with two tildes only", () => {
    expect(inl("~~gone~~")).toEqual([{ type: "del", children: [t("gone", 2)] }]);
    expect(inl("~one~ ~~~three~~~")).toEqual([t("~one~ ~~~three~~~", 0)]);
  });

  it("reads code spans by matching backtick runs", () => {
    expect(inl("a `b` c")).toEqual([t("a ", 0), { type: "code", value: "b" }, t(" c", 5)]);
    expect(inl("``a ` b``")).toEqual([{ type: "code", value: "a ` b" }]);
    expect(inl("` `` `")).toEqual([{ type: "code", value: "``" }]);
    expect(inl("`*not em*` `<b>`")).toEqual([{ type: "code", value: "*not em*" }, t(" ", 10), { type: "code", value: "<b>" }]);
    expect(inl("``unclosed`")).toEqual([t("``unclosed`", 0)]);
    expect(inl("`a\nb`")).toEqual([{ type: "code", value: "a b" }]);
  });

  it("reads backslash escapes of ASCII punctuation only", () => {
    // an escaped character joins the text after it, which follows it in the source
    expect(inl("\\*a\\*")).toEqual([t("*a", 1), t("*", 4)]);
    expect(inl("\\a \\\\")).toEqual([t("\\a ", 0), t("\\", 4)]);
  });

  it("reads links, autolinks and bare URLs", () => {
    expect(inl("[run](/runs/abc)")).toEqual([{ type: "link", href: "/runs/abc", scope: "app", citation: null, children: [t("run", 1)] }]);
    expect(inl('[e](https://example.org/a "Title")')).toEqual([{ type: "link", href: "https://example.org/a", scope: "external", citation: null, children: [t("e", 1)] }]);
    expect(inl("[e](<https://example.org/a b>)")).toEqual([t("e", 1)]);
    expect(inl("[p](/a_(b))")).toMatchObject([{ type: "link", href: "/a_(b)" }]);
    expect(inl("<https://example.org>")).toEqual([{ type: "link", href: "https://example.org/", scope: "external", citation: null, children: [t("https://example.org", 1)] }]);
    expect(inl("see https://example.org/x.")).toEqual([t("see ", 0), { type: "link", href: "https://example.org/x", scope: "external", citation: null, children: [t("https://example.org/x", 4)] }, t(".", 25)]);
    expect(inl("(https://example.org/a_(b))")).toMatchObject([t("(", 0), { type: "link", href: "https://example.org/a_(b)" }, t(")", 26)]);
    expect(inl("x https://example.org/a), y")).toMatchObject([t("x ", 0), { type: "link", href: "https://example.org/a" }, t("), y", 23)]);
    expect(inl("nohttps://x")).toEqual([t("nohttps://x", 0)]);
    // an absolute URL on the app's origin is an in-app link
    expect(inl("[r](https://cosmos.test/runs/abc)")).toMatchObject([{ href: "/runs/abc", scope: "app" }]);
    // links do not nest
    expect(inl("[[a](/b)](/c)")).toEqual([t("[", 0), { type: "link", href: "/b", scope: "app", citation: null, children: [t("a", 2)] }, t("](/c)", 8)]);
    // emphasis inside link text; link text without a destination is text
    expect(inl("[*a*](/b)")).toMatchObject([{ type: "link", children: [{ type: "em" }] }]);
    expect(inl("[a] (/b)")).toEqual([t("[a] (/b)", 0)]);
    // a "[" that never closes does not stop the URLs after it; a URL in link text is the link's text
    expect(inl("a [ b https://example.org c")).toMatchObject([t("a [ b ", 0), { type: "link", href: "https://example.org/" }, t(" c", 25)]);
    expect(inl("[see https://example.org/x](https://example.org/y) z")).toEqual([
      { type: "link", href: "https://example.org/y", scope: "external", citation: null, children: [t("see https://example.org/x", 1)] },
      t(" z", 50),
    ]);
    expect(inl("[**https://example.org**](/b)")).toMatchObject([{ type: "link", href: "/b", children: [{ type: "strong", children: [t("https://example.org", 3)] }] }]);
  });

  it("makes chips of in-app links whose text is the URL or the chip's label", () => {
    const [bare] = inl("/samples/12?branch=branch-1#msg-16");
    expect(bare).toEqual(t("/samples/12?branch=branch-1#msg-16", 0));
    expect(inl("https://cosmos.test/samples/12?branch=branch-1#msg-16")[0]).toMatchObject({ type: "link", citation: { kind: "message", label: "#16" } });
    expect(inl("[#16](/samples/12?branch=branch-1#msg-16)")[0]).toMatchObject({ citation: { kind: "message" } });
    expect(inl("[/runs/abc](/runs/abc)")[0]).toMatchObject({ citation: { kind: "run", label: "abc" } });
    expect(inl("[the run](/runs/abc)")[0]).toMatchObject({ type: "link", citation: null });
    expect(inl("https://example.org/runs/abc")[0]).toMatchObject({ scope: "external", citation: null });
  });

  it("reads images as nodes that keep their destination", () => {
    expect(inl("![a *b*](figures/x.png)")).toEqual([{ type: "image", alt: "a b", href: "figures/x.png" }]);
    expect(inl("![](https://t.example/p.png)")).toEqual([{ type: "image", alt: "", href: "https://t.example/p.png" }]);
  });
});

describe("offsets and mentions", () => {
  it("gives every text node its offset in code points", () => {
    const text = "😀 **b** ~~c~~ [d](/e) `f` g\n> 😀h";
    for (const node of texts(blocks(text))) expect(Array.from(text).slice(node.offset, node.offset + Array.from(node.value).length).join(""), node.value).toBe(node.value);
    expect(inl("😀 x")).toEqual([t("😀 x", 0)]);
    expect(inl("😀 *x*")).toEqual([t("😀 ", 0), { type: "em", children: [t("x", 3)] }]);
  });

  it("applies the stored mention ranges as the comment shows them today", () => {
    const vera: MentionRef = { kind: "agent", id: 1, handle: "vera", start: 3, end: 8 };
    expect(inl("hi @vera there")).toEqual([t("hi @vera there", 0)]);
    expect(blocks("hi @vera there", [vera])).toEqual([{ type: "paragraph", children: [t("hi ", 0), { type: "mention", ref: vera, value: "@vera" }, t(" there", 8)] }]);
    // after an emoji, inside emphasis and a list
    const ana: MentionRef = { kind: "user", id: 2, handle: "ana", start: 3, end: 7 };
    expect(blocks("😀 *@ana*", [ana])).toEqual([{ type: "paragraph", children: [t("😀 ", 0), { type: "em", children: [{ type: "mention", ref: ana, value: "@ana" }] }] }]);
    expect(blocks("- @ana", [{ ...ana, start: 2, end: 6 }])[0]).toMatchObject({ items: [[{ children: [{ type: "mention" }] }]] });
  });

  it("leaves text a range that is past the end, overlaps, sits in code, crosses a construct or does not hold the handle", () => {
    const ref = (start: number, end: number, handle = "ana"): MentionRef => ({ kind: "user", id: 2, handle, start, end });
    expect(blocks("@ana", [ref(0, 9)])).toEqual([{ type: "paragraph", children: [t("@ana", 0)] }]);
    expect(blocks("@ana", [ref(0, 4), ref(2, 4)])[0]).toMatchObject({ children: [{ type: "mention" }] });
    expect(blocks("`@ana`", [ref(1, 5)])).toEqual([{ type: "paragraph", children: [{ type: "code", value: "@ana" }] }]);
    expect(blocks("*@a*na", [ref(1, 6)])[0]).toMatchObject({ children: [{ type: "em" }, t("na", 4)] });
    expect(blocks("@bob", [ref(0, 4)])).toEqual([{ type: "paragraph", children: [t("@bob", 0)] }]);
    // a range that cuts an emoji in two holds no handle
    expect(blocks("@ana😀", [ref(0, 5, "ana😀".slice(0, 4))])).toEqual([{ type: "paragraph", children: [t("@ana😀", 0)] }]);
  });
});

describe("toPlainText", () => {
  it("joins texts, code, link texts and mentions, blocks a line each", () => {
    const vera: MentionRef = { kind: "agent", id: 1, handle: "vera", start: 0, end: 5 };
    const root = parseMarkdown("@vera **read** [the run](/runs/a) and `x`\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![fig](f.png)", { mentions: [vera] });
    expect(toPlainText(root)).toBe("@vera read the run and x\none\ntwo\na b\n1 2\nfig");
    expect(toPlainText("# Title\n\n> quoted\n\n```\ncode\n```\n\n---")).toBe("Title\nquoted\ncode");
  });
});
