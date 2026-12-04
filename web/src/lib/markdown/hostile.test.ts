import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { MentionRef } from "../../api";
import { parseMarkdown } from "./parse";
import { renderBlocks, type RenderOptions } from "./render";

// docs/specs/15 §5.1 "Hostile inputs it must survive" and §7.1: every input renders without an element or
// attribute outside the allowed set and without an href outside the link policy, and parsing stays linear.

const ORIGIN = "https://cosmos.test";

/** The elements the renderer may emit (the code block's copy button brings the button and its icon). */
const TAGS = new Set(["div", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "pre", "code", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "hr", "em", "strong", "del", "a", "br", "span", "button", "svg", "path", "circle"]);
const ATTRIBUTES = new Set([
  "class",
  "href",
  "target",
  "rel",
  "title",
  "start",
  "tabindex",
  "role",
  "aria-label",
  "aria-hidden",
  "aria-live",
  "type",
  // the icon's own (components/ui/Icon.tsx)
  "viewbox",
  "width",
  "height",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "focusable",
  "d",
  "cx",
  "cy",
  "r",
  // the router's Link marks in-app links for route discovery (always "true", never taken from the text)
  "data-discover",
]);
/** Every class the renderer writes: fixed names, never taken from the text. */
const CLASSES = new Set(["serif", "md-lead", "display-id", "display-num", "md-code", "md-code-head", "md-code-info", "md-code-copy", "code", "table-wrap", "md-table", "table", "md-left", "md-center", "md-right", "mention-chip", "mention-agent", "mention-user", "cite-chip", "btn", "btn-ghost", "btn-small", "copy-label", "copy-stack", "icon", "icon-check"]);

function render(text: string, options: RenderOptions = {}, mentions?: MentionRef[]): string {
  const root = parseMarkdown(text, { origin: ORIGIN, mentions });
  const tree: ReactNode = renderBlocks(root.children, options);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement("div", null, tree)));
}

/** What breaks the allowed set in rendered markup: unknown tags, attributes, classes and hrefs. */
function problems(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
    const tag = m[1]!.toLowerCase();
    if (!TAGS.has(tag)) out.push(`tag ${tag}`);
    for (const a of m[2]!.matchAll(/\s([^\s=/]+)(?:="([^"]*)")?/g)) {
      const name = a[1]!.toLowerCase();
      const value = a[2] ?? "";
      if (!ATTRIBUTES.has(name)) out.push(`attribute ${name} on ${tag}`);
      if (name === "class") for (const c of value.split(/\s+/).filter(Boolean)) if (!CLASSES.has(c)) out.push(`class ${c}`);
      if (name === "href" && !/^(https?:\/\/[^/\\]|\/(?![/\\])|#)/i.test(value.replace(/&amp;/g, "&"))) out.push(`href ${value}`);
      if (name === "target" && value !== "_blank") out.push(`target ${value}`);
    }
  }
  return out;
}

const undefinedOverrides: RenderOptions = { renderText: () => undefined, renderLink: () => undefined, renderImage: () => undefined };

const HOSTILE: [string, string, MentionRef[]?][] = [
  ["script tag", "<script>alert(1)</script>"],
  ["img onerror", "<img src=x onerror=alert(1)>"],
  ["javascript link", "[x](javascript:alert(1))"],
  ["javascript, mixed case", "[x](JaVaScRiPt:alert(1))"],
  ["javascript with a tab", "[x](java\tscript:alert(1))"],
  ["javascript with a newline", "[x](java\nscript:alert(1))"],
  ["javascript with %09", "[x](java%09script:alert(1))"],
  ["javascript after spaces", "[x](   javascript:alert(1))"],
  ["javascript in angle brackets", "[x](<javascript:alert(1)>)"],
  ["data link", "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)"],
  ["vbscript link", "[x](vbscript:msgbox(1))"],
  ["file link", "[x](file:///etc/passwd)"],
  ["protocol-relative link", "[x](//evil.example)"],
  ["backslash link", "[x](/\\evil.example)"],
  ["user info", "[x](https://user:pw@host)"],
  ["javascript autolink", "<javascript:alert(1)>"],
  ["entity destination", "[x](&#106;avascript:alert(1))"],
  ["tracking image", "![x](https://tracker.example/p.png)"],
  ["javascript image", "![x](javascript:alert(1))"],
  ["nested links", "[[a](b)](c) [[a](/b)](/c)"],
  ["a protocol-relative path on the app's origin", "https://cosmos.test//evil.example/login [x](https://cosmos.test/.//evil.example) <https://cosmos.test//evil.example> ![y](https://cosmos.test//evil.example/p.png)"],
  ["20,000 *", "*".repeat(20000)],
  ["*a**a* x 5,000", "*a**a*".repeat(5000)],
  ["10,000 [", "[".repeat(10000)],
  ["10,000 backticks", "`".repeat(10000)],
  ["> 1,000 deep", `${">".repeat(1000)} x`],
  ["> 1,000 deep, a line each", Array.from({ length: 1000 }, (_, i) => `${"> ".repeat(i + 1)}x`).join("\n")],
  ["- lists 1,000 deep", `${"- ".repeat(1000)}x`],
  ["- lists 1,000 deep, a line each", Array.from({ length: 1000 }, (_, i) => `${"  ".repeat(i)}- x`).join("\n")],
  ["30,000-column table header", `${"| a ".repeat(30000)}|\n${"|---".repeat(30000)}|`],
  ["a 1 MB line", "a".repeat(1 << 20)],
  ["a 1 MB line of marks", "*_[`<~".repeat(180000)],
  ["NUL and U+202E in link text", "[a\u0000b‮c](/runs/x) \u0000"],
  ["__proto__ fence", "```__proto__\nx\n```\n```constructor\ny\n```"],
  ["mention ranges past the end", "@ana", [{ kind: "user", id: 1, handle: "ana", start: 0, end: 99 }]],
  [
    "overlapping mention ranges",
    "@ana @bob",
    [
      { kind: "user", id: 1, handle: "ana", start: 0, end: 4 },
      { kind: "user", id: 2, handle: "ana @bob", start: 1, end: 9 },
    ],
  ],
  ["a mention in code", "`@ana`", [{ kind: "user", id: 1, handle: "ana", start: 1, end: 5 }]],
  ["an emoji split by a mention", "@a😀b", [{ kind: "user", id: 1, handle: "a\ud83d", start: 0, end: 2 }]],
  ["deep emphasis", `${"*".repeat(5000)}x${"*".repeat(5000)}`],
  ["deep mixed emphasis", `${"*_~~".repeat(2000)}x${"~~_*".repeat(2000)}`],
  ["a line of spaces under a table header", `> > > - - - - a\n|\n${" ".repeat(19900)}x`],
];

describe("hostile inputs", () => {
  for (const [name, text, mentions] of HOSTILE) {
    it(`renders ${name} within the allowed set`, () => {
      const started = performance.now();
      const html = render(text, { lead: true, headingBase: 3 }, mentions);
      expect(performance.now() - started).toBeLessThan(5000); // a bound a slow runner keeps; a blow-up does not
      expect(problems(html)).toEqual([]);
      expect(problems(render(text, undefinedOverrides, mentions))).toEqual([]);
      expect(html).not.toMatch(/<(script|img|iframe|object|embed|style)\b/i);
    });
  }

  it("shows raw HTML as its characters", () => {
    expect(render("<b>x</b> <script>alert(1)</script>")).toContain("&lt;b&gt;x&lt;/b&gt; &lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("renders a refused link as its text alone", () => {
    for (const text of ["[x](javascript:alert(1))", "[x](//evil.example)", "[x](https://user:pw@host)", "[x](&#106;avascript:alert(1))"]) {
      expect(render(text), text).toBe("<div><p>x</p></div>");
    }
    expect(render("<javascript:alert(1)>")).toBe("<div><p>&lt;javascript:alert(1)&gt;</p></div>");
  });

  it("renders a URL on the app's origin with a protocol-relative path as text", () => {
    expect(render("see https://cosmos.test//evil.example/login")).toBe("<div><p>see https://cosmos.test//evil.example/login</p></div>");
    expect(render("[x](https://cosmos.test/.//evil.example)")).toBe("<div><p>x</p></div>");
    expect(render("<https://cosmos.test//evil.example>")).toBe("<div><p>&lt;https://cosmos.test//evil.example&gt;</p></div>");
    expect(render("[x](https://cosmos.test/runs/a)")).toBe('<div><p><a href="/runs/a" data-discover="true">x</a></p></div>');
  });

  it("never loads an image", () => {
    const html = render("![x](https://tracker.example/p.png) ![](https://tracker.example/q.png) ![y](javascript:alert(1))");
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="https://tracker.example/p.png" target="_blank" rel="noopener noreferrer nofollow ugc" title="tracker.example">x</a>');
    expect(html).toContain(">https://tracker.example/q.png</a>");
    expect(html).toContain(" y</p>");
  });

  it("keeps NUL out and U+202E inside the text", () => {
    const html = render("[a\u0000b‮c](/runs/x)");
    expect(html).not.toContain("\u0000");
    expect(html).toContain("a�b‮c</a>");
  });

  it("labels a fence __proto__ or constructor as text", () => {
    expect(render("```__proto__\nx\n```")).toContain('<span class="md-code-info">__proto__</span>');
    expect(render("```constructor\nx\n```")).toContain('<span class="md-code-info">constructor</span>');
  });

  it("caps the input, the nesting and the node count", () => {
    const long = parseMarkdown(`${"a ".repeat(15000)}`);
    expect(long.truncated).toBe(true);
    expect(long.children.at(-1)).toMatchObject({ type: "paragraph", children: [{ type: "text", offset: 20000 }] });
    expect(parseMarkdown("short").truncated).toBe(false);
    // past 10,000 nodes the rest is text
    const many = parseMarkdown("*a* ".repeat(4900)).children;
    expect(many).toHaveLength(1);
    const html = render("- x\n".repeat(4000));
    expect(problems(html)).toEqual([]);
  });

  it("counts a table's rows and empty cells toward the node limit", () => {
    // 30 columns and 500 rows of nothing, eighteen times over: 1,100 characters would be 15,000 cells each
    const table = `${"|".repeat(31)}\n${"|-".repeat(30)}|\n${"|\n".repeat(500)}\n`;
    const text = table.repeat(18);
    expect(text.length).toBeLessThan(20000);
    const html = render(text);
    expect(html.match(/<t[dh]/g)!.length).toBeLessThanOrEqual(10000 + 30);
    expect(problems(html)).toEqual([]);
    // a table with something in every cell is as before: its cells' text counts
    const full = parseMarkdown(`|a|b|\n|-|-|\n${"|x|y|\n".repeat(400)}`).children;
    expect(full).toHaveLength(1);
    expect(full[0]).toMatchObject({ type: "table" });
    expect((full[0] as { rows: unknown[] }).rows).toHaveLength(400);
  });

  it("renders a renderText that returns a string", () => {
    expect(render("a *b* `c`", { renderText: (value) => value.toUpperCase() })).toBe("<div><p>A <em>B</em> <code>c</code></p></div>");
    expect(render("<b>", { renderText: (value) => value })).toBe("<div><p>&lt;b&gt;</p></div>");
  });
});

/** The best of five runs of each, taken in turn, so a slow moment of the machine reaches both sizes alike. */
function times(small: () => void, large: () => void): [number, number] {
  let a = Infinity;
  let b = Infinity;
  for (let k = 0; k < 5; k++) {
    let started = performance.now();
    small();
    a = Math.min(a, performance.now() - started);
    started = performance.now();
    large();
    b = Math.min(b, performance.now() - started);
  }
  return [a, b];
}

const FAMILIES: [string, (n: number) => string][] = [
  ["*", (n) => "*".repeat(n)],
  ["*a**a*", (n) => "*a**a*".repeat(n / 6)],
  ["[", (n) => "[".repeat(n)],
  ["![[", (n) => "![[".repeat(n / 3)],
  ["[a](", (n) => "[a](".repeat(n / 4)],
  ["](", (n) => "](".repeat(n / 2)],
  ["backticks", (n) => "`".repeat(n)],
  ["backtick runs", (n) => Array.from({ length: n / 10 }, (_, i) => `${"`".repeat((i % 8) + 1)}a`).join("")],
  [">", (n) => `${">".repeat(n)} x`],
  ["> lines", (n) => Array.from({ length: n / 20 }, (_, i) => `${"> ".repeat((i % 9) + 1)}x`).join("\n")],
  ["- deep", (n) => `${"- ".repeat(n / 2)}x`],
  ["- lines", (n) => Array.from({ length: n / 20 }, (_, i) => `${"  ".repeat(i % 9)}- x`).join("\n")],
  ["table header", (n) => `${"|a".repeat(n / 4)}|\n${"|-".repeat(n / 4)}|`],
  ["table rows", (n) => `|a|b|\n|-|-|\n${"|`x`|*y*|\n".repeat(n / 11)}`],
  ["spaces under a table header", (n) => `|\n${" ".repeat(n)}x`],
  ["tabs under a table header, in quotes and lists", (n) => `> > > - - - - a\n|\n${"\t".repeat(n)}x`],
  ["<https://", (n) => "<https://".repeat(n / 9)],
  ["bare URLs", (n) => "http://a.b ".repeat(n / 11)],
  ["(http://", (n) => "(http://".repeat(n / 8)],
  ["[(http://](http://", (n) => "[(http://](http://".repeat(n / 18)],
  ["*a ** ... ** a*", (n) => `${"*a **".repeat(n / 10)}b${"** a*".repeat(n / 10)}`],
  ["_a ", (n) => "_a ".repeat(n / 3)],
  ["**_", (n) => "**_".repeat(n / 3)],
  ["~~", (n) => "~~a ".repeat(n / 4)],
  ["\\", (n) => "\\*".repeat(n / 2)],
  ["one line", (n) => "a".repeat(n)],
];

describe("linear parsing", () => {
  for (const [name, make] of FAMILIES) {
    it(`parses ${name} in linear time`, () => {
      const small = make(8000);
      const large = make(16000);
      parseMarkdown(large); // warm up
      const [a, b] = times(() => parseMarkdown(small), () => parseMarkdown(large));
      // doubling the input: linear about doubles the time, quadratic quadruples it
      expect(b, `${name}: ${a.toFixed(1)} ms, then ${b.toFixed(1)} ms`).toBeLessThan(3.2 * a + 20);
    });
  }
});
