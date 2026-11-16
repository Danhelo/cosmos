import { parseMarkdown } from "./parse";
import type { Block, Inline, Root } from "./types";

/** The words of a comment without its marks: text, code spans and link texts, mentions as `@handle`, blocks
 * one per line. Given a string, it parses it first. */
export function toPlainText(rootOrText: Root | string): string {
  const root = typeof rootOrText === "string" ? parseMarkdown(rootOrText) : rootOrText;
  return blocks(root.children).join("\n");
}

function blocks(list: Block[]): string[] {
  const out: string[] = [];
  for (const b of list) {
    switch (b.type) {
      case "paragraph":
      case "heading":
        out.push(inlines(b.children));
        break;
      case "code":
        out.push(b.text);
        break;
      case "quote":
        out.push(...blocks(b.children));
        break;
      case "list":
        for (const item of b.items) out.push(...blocks(item));
        break;
      case "table":
        out.push(b.head.map(inlines).join(" "));
        for (const row of b.rows) out.push(row.map(inlines).join(" "));
        break;
      case "hr":
        break;
    }
  }
  return out;
}

function inlines(list: Inline[]): string {
  let out = "";
  for (const n of list) {
    if (n.type === "text" || n.type === "code" || n.type === "mention") out += n.value;
    else if (n.type === "image") out += n.alt;
    else if (n.type === "break") out += "\n";
    else out += inlines(n.children);
  }
  return out;
}
