import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { blindReader, type MentionRef } from "../../api";
import { ReaderContext } from "../../hooks";
import { CitationChip } from "../../components/ui/CitationChip";
import { Markdown } from "../../components/ui/Markdown";
import { parseMarkdown } from "./parse";
import { renderBlocks, type RenderOptions } from "./render";
import type { ImageNode, LinkNode } from "./types";

const ORIGIN = "https://cosmos.test";

function html(text: string, options: RenderOptions = {}): string {
  const tree: ReactNode = renderBlocks(parseMarkdown(text, { origin: ORIGIN }).children, options);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement("div", null, tree)));
}

describe("renderText", () => {
  it("gets every text node with its code-point offset, never a code span's text", () => {
    const seen: [string, number][] = [];
    const text = "😀 a *b* `code` [c](/runs/x)\n> d";
    html(text, {
      renderText: (value, offset) => {
        seen.push([value, offset]);
        return undefined;
      },
    });
    expect(seen).toEqual([
      ["😀 a ", 0],
      ["b", 5],
      [" ", 7],
      [" ", 14],
      ["c", 16],
      ["d", 30],
    ]);
    for (const [value, offset] of seen) expect(Array.from(text).slice(offset, offset + Array.from(value).length).join("")).toBe(value);
  });

  it("replaces a text node with what it returns", () => {
    const out = html("see 12 here", { renderText: (value, offset) => (offset === 0 ? createElement("mark", null, value) : undefined) });
    expect(out).toBe("<div><p><mark>see 12 here</mark></p></div>");
  });
});

describe("renderLink and renderImage", () => {
  it("get parsed nodes, and undefined falls back to the default", () => {
    const links: LinkNode[] = [];
    const images: ImageNode[] = [];
    const out = html("[a](/runs/x) [b](https://example.org) ![fig](figures/a.png)", {
      renderLink: (node, children) => {
        links.push(node);
        return node.href === "/runs/x" ? createElement("b", null, children) : undefined;
      },
      renderImage: (node) => {
        images.push(node);
        return undefined;
      },
    });
    expect(links.map((l) => [l.href, l.scope])).toEqual([
      ["/runs/x", "app"],
      ["https://example.org/", "external"],
    ]);
    expect(images).toEqual([{ type: "image", alt: "fig", href: "figures/a.png" }]);
    expect(out).toBe('<div><p><b>a</b> <a href="https://example.org/" target="_blank" rel="noopener noreferrer nofollow ugc" title="example.org">b</a> fig</p></div>');
  });

  it("lets renderImage draw a figure", () => {
    expect(html("![fig](figures/a.png)", { renderImage: (node) => createElement("figure", null, node.alt) })).toBe("<div><p><figure>fig</figure></p></div>");
  });
});

describe("the default rendering", () => {
  it("renders headings from headingBase, so a comment never outranks the panel", () => {
    expect(html("# a\n## b\n### c\n#### d")).toBe("<div><h4>a</h4><h5>b</h5><h6>c</h6><h6>d</h6></div>");
    expect(html("# a\n## b", { headingBase: 1 })).toBe("<div><h2>a</h2><h3>b</h3></div>");
  });

  it("gives an agent's answer its serif lead when the first block is a short paragraph", () => {
    expect(html("Short answer.\n\nMore.", { lead: true })).toBe('<div><p class="serif md-lead">Short answer.</p><p>More.</p></div>');
    expect(html(`${"a".repeat(201)}`, { lead: true })).toBe(`<div><p>${"a".repeat(201)}</p></div>`);
    expect(html("# Head\n\nText", { lead: true })).toBe("<div><h4>Head</h4><p>Text</p></div>");
    expect(html("Short.")).toBe("<div><p>Short.</p></div>");
  });

  it("renders lists, keeping an ordered list's start", () => {
    expect(html("- a\n- b")).toBe("<div><ul><li>a</li><li>b</li></ul></div>");
    expect(html("3. a\n4. b")).toBe('<div><ol start="3"><li>a</li><li>b</li></ol></div>');
    expect(html("1. a\n\n   b")).toBe("<div><ol><li><p>a</p><p>b</p></li></ol></div>");
  });

  it("renders a table in its own scrolling region", () => {
    expect(html("| a | b |\n|---|--:|\n| 1 | 2 |")).toBe(
      '<div><div class="table-wrap md-table" tabindex="0" role="region" aria-label="Table"><table class="table"><thead><tr><th>a</th><th class="md-right">b</th></tr></thead><tbody><tr><td>1</td><td class="md-right">2</td></tr></tbody></table></div></div>',
    );
  });

  it("renders a code block with its label and a copy button", () => {
    const out = html("```py\nprint('<x>')\n```");
    expect(out).toContain('<div class="md-code"><pre class="code"><code>print(&#x27;&lt;x&gt;&#x27;)</code></pre><div class="md-code-head"><span class="md-code-info">py</span><button type="button" class="btn btn-ghost btn-small md-code-copy"');
    expect(html("```\nx\n```")).not.toContain("md-code-info");
  });

  it("renders quotes, rules, emphasis, inline code and breaks", () => {
    expect(html("> **a** _b_ ~~c~~ `d`\n> e\n\n---")).toBe("<div><blockquote><p><strong>a</strong> <em>b</em> <del>c</del> <code>d</code><br/>e</p></blockquote><hr/></div>");
  });

  it("renders links: external in a new tab with the host as title, in-app through the router", () => {
    expect(html("[x](https://example.org/a)")).toBe('<div><p><a href="https://example.org/a" target="_blank" rel="noopener noreferrer nofollow ugc" title="example.org">x</a></p></div>');
    expect(html("[x](/runs/abc?tab=files)")).toBe('<div><p><a href="/runs/abc?tab=files" data-discover="true">x</a></p></div>');
    expect(html("[x](#notes)")).toBe('<div><p><a href="#notes">x</a></p></div>');
  });

  it("renders citations as chips", () => {
    expect(html("/samples/12?branch=branch-1#msg-16 and https://cosmos.test/samples/12?branch=branch-1#msg-16")).toBe(
      // a message's chip peeks (CiteChip): its card names the message, so it carries no title
      '<div><p>/samples/12?branch=branch-1#msg-16 and <a class="cite-chip" href="/samples/12?branch=branch-1#msg-16" data-discover="true">#16</a></p></div>',
    );
    expect(html("[claim 3](/studies/st4dy7ab?tab=claims#claim-3)")).toContain('<a class="cite-chip" title="claim 3 of study st4dy7ab" href="/studies/st4dy7ab?tab=claims#claim-3" data-discover="true">claim 3</a>');
  });

  it("keeps a thread's chip exactly as before, and drops the title only where a chip peeks", () => {
    // the chip above carries its title and no aria-describedby; a peeking chip carries neither at rest
    const cite = { kind: "message" as const, href: "/samples/12#msg-16", label: "#16", title: "message #16 of sample 12" };
    const peeking = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(CitationChip, { citation: cite, peek: () => "card" })));
    expect(peeking).toBe('<a class="cite-chip" href="/samples/12#msg-16" data-discover="true">#16</a>');
  });

  it("gives a message's chip no peek in a blind frame, nor where a click jumps to it in the page", () => {
    const text = "[#16](/samples/12?branch=branch-1#msg-16)";
    const chip = '<a class="cite-chip" title="message #16 on branch-1 of sample 12" href="/samples/12?branch=branch-1#msg-16" data-discover="true">#16</a>';
    const frame = createElement(ReaderContext.Provider, { value: blindReader(1, 1) }, createElement(Markdown, { text }));
    expect(renderToStaticMarkup(createElement(MemoryRouter, null, frame))).toContain(chip);
    const jumps = createElement(Markdown, { text, onCitation: () => true });
    expect(renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ["/samples/12"] }, jumps))).toContain(chip);
    // another sample's page: the click navigates, so the chip peeks
    expect(renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ["/samples/13"] }, jumps))).not.toContain("title=");
  });

  it("renders mentions as today's chips", () => {
    const mentions: MentionRef[] = [
      { kind: "agent", id: 1, handle: "vera", start: 0, end: 5 },
      { kind: "user", id: 2, handle: "ana", start: 6, end: 10 },
    ];
    const tree = createElement(MemoryRouter, null, createElement(Markdown, { text: "@vera @ana `@x`", mentions }));
    expect(renderToStaticMarkup(tree)).toBe('<div class="prose"><p><span class="mention-chip mention-agent">@vera</span> <span class="mention-chip mention-user">@ana</span> <code>@x</code></p></div>');
  });

  it("wraps Markdown in .prose, with the caller's class", () => {
    const tree = createElement(MemoryRouter, null, createElement(Markdown, { text: "# a", className: "prose-lg", headingBase: 1 }));
    expect(renderToStaticMarkup(tree)).toBe('<div class="prose prose-lg"><h2>a</h2></div>');
  });

  it("marks an external link that shows its own address, which prints no second one", () => {
    expect(html("<https://example.org>")).toContain('data-bare=""');
    expect(html("see https://example.org/x")).toContain('data-bare=""');
    expect(html("[x](https://example.org/a)")).not.toContain("data-bare");
    expect(html("[HTTPS://example.org](https://example.org/)")).toContain('data-bare=""');
    expect(html("[*https://a.b*](https://a.b/)")).not.toContain("data-bare");
    expect(html("![](https://example.org/i.png)")).toContain('data-bare=""');
    expect(html("![a chart](https://example.org/i.png)")).not.toContain("data-bare");
    expect(html("[x](/runs/a)")).not.toContain("data-bare");
  });
});
