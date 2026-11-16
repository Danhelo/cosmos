import type { MentionRef } from "../../api";
import { codePoints, parseInline, type Piece } from "./inline";
import { LIMITS, type Align, type Block, type Context, type Inline, type Options, type Root } from "./types";

// Blocks (docs/specs/15 §5.1 "Grammar"): a CommonMark subset of rules, ATX headings, fenced code, block quotes,
// GFM tables, lists and paragraphs, where every newline inside a paragraph is a line break. Anything else is
// text. The parser builds plain objects; renderBlocks turns them into React elements.

/** A line of a container's content: its text and where that text starts in the source (UTF-16). */
interface Line {
  s: string;
  src: number;
}

interface Depth {
  quotes: number;
  lists: number;
}

interface Marker {
  ordered: boolean;
  /** The bullet character, or the ordered list's delimiter. */
  char: string;
  start: number;
  /** Columns from the line's start to the item's content. */
  content: number;
  /** Where the content starts in the line (UTF-16). */
  at: number;
}

export function parseMarkdown(text: string, options: Options = {}): Root {
  const clean = text.includes("\0") ? text.replace(/\0/g, "�") : text;
  // the first LIMITS.codePoints code points are parsed; the rest is one text paragraph
  let cut = clean.length;
  let points = 0;
  for (let k = 0; k < clean.length; k++) {
    if (points === LIMITS.codePoints) {
      cut = k;
      break;
    }
    const c = clean.charCodeAt(k);
    if (c >= 0xd800 && c <= 0xdbff && k + 1 < clean.length) {
      const d = clean.charCodeAt(k + 1);
      if (d >= 0xdc00 && d <= 0xdfff) k++;
    }
    points++;
  }
  const source = clean.slice(0, cut);
  const cp = new Int32Array(source.length + 1);
  for (let k = 0, n = 0; k <= source.length; k++) {
    cp[k] = n;
    const c = source.charCodeAt(k);
    if (c >= 0xd800 && c <= 0xdbff && k + 1 < source.length) {
      const d = source.charCodeAt(k + 1);
      if (d >= 0xdc00 && d <= 0xdfff) cp[++k] = n;
    }
    n++;
  }
  const origin = options.origin ?? (typeof window !== "undefined" && window.location ? window.location.origin : "");
  const ctx: Context = { source, cp, origin, nodes: 0 };
  const lines: Line[] = [];
  for (let start = 0, k = 0; k <= source.length; k++) {
    if (k === source.length || source[k] === "\n" || source[k] === "\r") {
      lines.push({ s: source.slice(start, k), src: start });
      if (source[k] === "\r" && source[k + 1] === "\n") k++;
      start = k + 1;
    }
  }
  const children = new Blocks(ctx).parse(lines, { quotes: 0, lists: 0 });
  const truncated = cut < clean.length;
  if (truncated) children.push({ type: "paragraph", children: [{ type: "text", value: clean.slice(cut), offset: LIMITS.codePoints }] });
  if (options.mentions?.length) applyMentions(children, options.mentions);
  return { type: "root", children, truncated };
}

// ------------------------------------------------------------------ line helpers

const isBlank = (s: string) => /^[ \t]*$/.test(s);

/** Leading columns of whitespace (a tab to the next multiple of 4) and how many characters they take. */
function indentOf(s: string): { cols: number; chars: number } {
  let cols = 0;
  let k = 0;
  for (; k < s.length; k++) {
    if (s[k] === " ") cols++;
    else if (s[k] === "\t") cols += 4 - (cols % 4);
    else break;
  }
  return { cols, chars: k };
}

/** The line with up to `cols` columns of leading whitespace taken off. */
function strip(line: Line, cols: number): Line {
  let c = 0;
  let k = 0;
  while (k < line.s.length && c < cols) {
    if (line.s[k] === " ") c++;
    else if (line.s[k] === "\t") c += 4 - (c % 4);
    else break;
    k++;
  }
  return { s: line.s.slice(k), src: line.src + k };
}

function trimLine(line: Line): Line {
  const lead = indentOf(line.s).chars;
  let end = line.s.length;
  while (end > lead && (line.s[end - 1] === " " || line.s[end - 1] === "\t")) end--;
  return { s: line.s.slice(lead, end), src: line.src + lead };
}

/** A thematic break: three or more of one of `*`, `-`, `_`, with spaces between. */
function isHr(t: string): boolean {
  const c = t[0];
  if (c !== "*" && c !== "-" && c !== "_") return false;
  let n = 0;
  for (const ch of t) {
    if (ch === c) n++;
    else if (ch !== " " && ch !== "\t") return false;
  }
  return n >= 3;
}

function headingLevel(t: string): number {
  let n = 0;
  while (n < t.length && t[n] === "#") n++;
  if (n < 1 || n > 6) return 0;
  return n === t.length || t[n] === " " || t[n] === "\t" ? n : 0;
}

function fenceOf(t: string): { char: string; len: number; info: string } | null {
  const c = t[0];
  if (c !== "`" && c !== "~") return null;
  let n = 0;
  while (n < t.length && t[n] === c) n++;
  if (n < 3) return null;
  const info = t.slice(n).trim();
  if (c === "`" && info.includes("`")) return null;
  return { char: c, len: n, info };
}

function markerOf(s: string): Marker | null {
  const { cols, chars } = indentOf(s);
  if (cols > 3) return null;
  const t = s.slice(chars);
  let width: number;
  let ordered = false;
  let char: string;
  let start = 1;
  if (t[0] === "-" || t[0] === "*" || t[0] === "+") {
    char = t[0];
    width = 1;
  } else {
    let n = 0;
    while (n < t.length && n < 10 && t[n]! >= "0" && t[n]! <= "9") n++;
    if (n < 1 || n > 9 || (t[n] !== "." && t[n] !== ")")) return null;
    ordered = true;
    char = t[n]!;
    start = Number(t.slice(0, n));
    width = n + 1;
  }
  const after = t.slice(width);
  if (after !== "" && after[0] !== " " && after[0] !== "\t") return null;
  const gap = indentOf(after);
  const empty = isBlank(after);
  const spaces = empty || gap.cols > 4 ? 1 : gap.cols;
  const at = chars + width + (empty ? after.length : gap.cols > 4 ? 1 : gap.chars);
  return { ordered, char, start, content: cols + width + spaces, at };
}

/** A table row's cells: split on `|` that no backslash escapes, the outer pipes dropped. */
function cellsOf(line: Line, max: number): Line[] | null {
  const t = trimLine(line);
  let s = t.s;
  let src = t.src;
  if (s.startsWith("|")) {
    s = s.slice(1);
    src++;
  }
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: Line[] = [];
  let start = 0;
  for (let k = 0; k <= s.length; k++) {
    if (k === s.length || (s[k] === "|" && s[k - 1] !== "\\")) {
      if (out.length >= max) return null;
      out.push(trimLine({ s: s.slice(start, k), src: src + start }));
      start = k + 1;
    }
  }
  return out;
}

/** Whether a line can be a delimiter row: after whitespace and one optional `|`, a `-` or `:-`. Read by hand:
 * a pattern with two runs of whitespace would try every split of a long blank run. */
function startsDelimiterRow(s: string): boolean {
  let k = 0;
  while (s[k] === " " || s[k] === "\t") k++;
  if (s[k] === "|") {
    k++;
    while (s[k] === " " || s[k] === "\t") k++;
  }
  if (s[k] === ":") k++;
  return s[k] === "-";
}

function delimiterRow(line: Line, columns: number): Align[] | null {
  const t = trimLine(line).s;
  if (!/^[|: \t-]+$/.test(t) || !t.includes("-")) return null;
  const cells = cellsOf(line, LIMITS.columns + 1);
  if (!cells || cells.length !== columns) return null;
  const align: Align[] = [];
  for (const cell of cells) {
    const c = cell.s;
    if (!/^:?-+:?$/.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    align.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return align;
}

// ------------------------------------------------------------------ blocks

class Blocks {
  constructor(private ctx: Context) {}

  private inline(lines: Line[]): Inline[] {
    const pieces: Piece[] = lines.map((l) => {
      const t = trimLine(l);
      return { text: t.s, src: t.src };
    });
    return parseInline(pieces, this.ctx);
  }

  private count(n = 1) {
    this.ctx.nodes += n;
  }

  /** A table header at `i`: the next line is a delimiter row with as many cells (at most LIMITS.columns). */
  private table(lines: Line[], i: number): { head: Line[]; align: Align[] } | null {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (!next || !line.s.includes("|") || indentOf(line.s).cols > 3) return null;
    if (!startsDelimiterRow(next.s)) return null;
    const head = cellsOf(line, LIMITS.columns);
    if (!head) return null;
    const align = delimiterRow(next, head.length);
    return align ? { head, align } : null;
  }

  /** Whether `lines[i]` starts a block other than a paragraph (so it ends the paragraph before it). */
  private interrupts(lines: Line[], i: number, depth: Depth): boolean {
    const line = lines[i]!;
    const { cols, chars } = indentOf(line.s);
    if (cols > 3) return false;
    const t = line.s.slice(chars);
    if (isHr(t) || headingLevel(t) || fenceOf(t)) return true;
    if (t[0] === ">" && depth.quotes < LIMITS.quotes) return true;
    if (depth.lists < LIMITS.lists) {
      const m = markerOf(line.s);
      if (m && !isBlank(line.s.slice(m.at)) && (!m.ordered || m.start === 1)) return true;
    }
    return this.table(lines, i) !== null;
  }

  parse(lines: Line[], depth: Depth): Block[] {
    const out: Block[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      if (isBlank(line.s)) {
        i++;
        continue;
      }
      if (this.ctx.nodes >= LIMITS.nodes) {
        // past the node limit: the rest of this container is one text paragraph, as written
        const last = lines[lines.length - 1]!;
        const value = this.ctx.source.slice(line.src, last.src + last.s.length);
        out.push({ type: "paragraph", children: [{ type: "text", value, offset: this.ctx.cp[line.src]! }] });
        break;
      }
      const { cols, chars } = indentOf(line.s);
      const t = line.s.slice(chars);
      if (cols <= 3) {
        if (isHr(t)) {
          out.push({ type: "hr" });
          this.count();
          i++;
          continue;
        }
        const level = headingLevel(t);
        if (level) {
          out.push({ type: "heading", level: level as 1 | 2 | 3 | 4 | 5 | 6, children: this.inline([this.headingText(line, chars + level)]) });
          this.count();
          i++;
          continue;
        }
        const fence = fenceOf(t);
        if (fence) {
          i = this.code(lines, i, cols, fence, out);
          continue;
        }
        if (t[0] === ">" && depth.quotes < LIMITS.quotes) {
          i = this.quote(lines, i, depth, out);
          continue;
        }
        const marker = depth.lists < LIMITS.lists ? markerOf(line.s) : null;
        if (marker) {
          i = this.list(lines, i, marker, depth, out);
          continue;
        }
        const table = this.table(lines, i);
        if (table) {
          i = this.tableRows(lines, i, table.head, table.align, depth, out);
          continue;
        }
      }
      const para: Line[] = [line];
      i++;
      while (i < lines.length && !isBlank(lines[i]!.s) && !this.interrupts(lines, i, depth)) para.push(lines[i++]!);
      out.push({ type: "paragraph", children: this.inline(para) });
      this.count();
    }
    return out;
  }

  /** The heading's text: after the hashes, without a closing run of `#`. */
  private headingText(line: Line, from: number): Line {
    let s = line.s.slice(from);
    let src = line.src + from;
    const lead = indentOf(s).chars;
    s = s.slice(lead);
    src += lead;
    let end = s.length;
    while (end > 0 && (s[end - 1] === " " || s[end - 1] === "\t")) end--;
    let hashes = end;
    while (hashes > 0 && s[hashes - 1] === "#") hashes--;
    if (hashes < end && (hashes === 0 || s[hashes - 1] === " " || s[hashes - 1] === "\t")) end = hashes;
    return { s: s.slice(0, end), src };
  }

  private code(lines: Line[], i: number, indent: number, fence: { char: string; len: number; info: string }, out: Block[]): number {
    const body: string[] = [];
    let k = i + 1;
    for (; k < lines.length; k++) {
      const l = lines[k]!;
      const ind = indentOf(l.s);
      if (ind.cols <= 3) {
        const t = l.s.slice(ind.chars);
        let n = 0;
        while (n < t.length && t[n] === fence.char) n++;
        if (n >= fence.len && isBlank(t.slice(n))) {
          k++;
          break;
        }
      }
      body.push(strip(l, indent).s);
    }
    const word = fence.info.split(/[ \t]/)[0] ?? "";
    const info = /^[A-Za-z0-9+#._-]{1,20}$/.test(word) ? word : "";
    out.push({ type: "code", info, text: body.join("\n") });
    this.count();
    return k;
  }

  private quote(lines: Line[], i: number, depth: Depth, out: Block[]): number {
    const inner: Line[] = [];
    let k = i;
    let lazyOk = false;
    while (k < lines.length) {
      const l = lines[k]!;
      const ind = indentOf(l.s);
      if (ind.cols <= 3 && l.s[ind.chars] === ">") {
        let at = ind.chars + 1;
        if (l.s[at] === " " || l.s[at] === "\t") at++;
        const content = { s: l.s.slice(at), src: l.src + at };
        inner.push(content);
        lazyOk = !isBlank(content.s) && !fenceOf(content.s.trimStart());
        k++;
        continue;
      }
      // a lazy continuation of the quote's paragraph
      if (lazyOk && !isBlank(l.s) && !this.interrupts(lines, k, depth)) {
        inner.push(l);
        k++;
        continue;
      }
      break;
    }
    out.push({ type: "quote", children: this.parse(inner, { quotes: depth.quotes + 1, lists: depth.lists }) });
    this.count();
    return k;
  }

  private list(lines: Line[], i: number, first: Marker, depth: Depth, out: Block[]): number {
    const items: Block[][] = [];
    let marker: Marker | null = first;
    let k = i;
    const inner: Depth = { quotes: depth.quotes, lists: depth.lists + 1 };
    while (marker) {
      const line = lines[k]!;
      const body: Line[] = [{ s: line.s.slice(marker.at), src: line.src + marker.at }];
      let lazyOk = !isBlank(body[0]!.s);
      k++;
      while (k < lines.length) {
        const l = lines[k]!;
        if (isBlank(l.s)) {
          body.push({ s: "", src: l.src });
          lazyOk = false;
          k++;
          continue;
        }
        if (indentOf(l.s).cols >= marker.content) {
          body.push(strip(l, marker.content));
          lazyOk = true;
          k++;
          continue;
        }
        // a marker at this list's level is the next item (or ends the list), never a lazy line
        if (lazyOk && !this.interrupts(lines, k, depth) && !markerOf(l.s)) {
          body.push(l);
          k++;
          continue;
        }
        break;
      }
      while (body.length > 1 && isBlank(body[body.length - 1]!.s)) body.pop();
      items.push(this.parse(body, inner));
      this.count();
      if (this.ctx.nodes >= LIMITS.nodes || k >= lines.length) break;
      const next = lines[k]!;
      const ind = indentOf(next.s);
      const m = ind.cols <= 3 && !isHr(next.s.slice(ind.chars)) ? markerOf(next.s) : null;
      marker = m && m.ordered === first.ordered && m.char === first.char ? m : null;
    }
    out.push({ type: "list", ordered: first.ordered, start: first.start, items });
    this.count();
    return k;
  }

  private tableRows(lines: Line[], i: number, head: Line[], align: Align[], depth: Depth, out: Block[]): number {
    const rows: Inline[][][] = [];
    let k = i + 2;
    while (k < lines.length && rows.length < LIMITS.rows && this.ctx.nodes < LIMITS.nodes) {
      const l = lines[k]!;
      if (isBlank(l.s) || this.interrupts(lines, k, depth)) break;
      const cells = cellsOf(l, Number.MAX_SAFE_INTEGER) ?? [];
      // a row and each cell without text count as nodes, so rows of empty cells meet the node limit too
      const row: Inline[][] = [];
      for (let c = 0; c < head.length; c++) {
        if (cells[c]?.s) row.push(this.inline([cells[c]!]));
        else {
          row.push([]);
          this.count();
        }
      }
      rows.push(row);
      this.count();
      k++;
    }
    out.push({ type: "table", align, head: head.map((cell) => this.inline([cell])), rows });
    this.count();
    return k;
  }
}

// ------------------------------------------------------------------ mentions

/**
 * The stored mention ranges laid over the text nodes: a range that lies wholly inside one text node and holds
 * `@handle` becomes a mention node; one past the end, overlapping another, crossing a construct or in code
 * stays text.
 */
function applyMentions(blocks: Block[], mentions: MentionRef[]) {
  const sorted = [...mentions].filter((m) => Number.isInteger(m.start) && Number.isInteger(m.end) && m.end > m.start).sort((a, b) => a.start - b.start);
  const kept: MentionRef[] = [];
  let end = -1;
  for (const m of sorted) {
    if (m.start < end) continue;
    kept.push(m);
    end = m.end;
  }
  if (!kept.length) return;
  const inlines = (nodes: Inline[]): Inline[] => {
    const out: Inline[] = [];
    for (const node of nodes) {
      if (node.type === "text") out.push(...splitText(node, kept));
      else if (node.type === "em" || node.type === "strong" || node.type === "del" || node.type === "link") out.push({ ...node, children: inlines(node.children) });
      else out.push(node);
    }
    return out;
  };
  const walk = (list: Block[]) => {
    for (let k = 0; k < list.length; k++) {
      const b = list[k]!;
      if (b.type === "paragraph" || b.type === "heading") list[k] = { ...b, children: inlines(b.children) };
      else if (b.type === "quote") walk(b.children);
      else if (b.type === "list") b.items.forEach(walk);
      else if (b.type === "table") list[k] = { ...b, head: b.head.map(inlines), rows: b.rows.map((row) => row.map(inlines)) };
    }
  };
  walk(blocks);
}

function splitText(node: { type: "text"; value: string; offset: number }, mentions: MentionRef[]): Inline[] {
  if (!node.value.includes("@")) return [node];
  const length = codePoints(node.value);
  const inside = mentions.filter((m) => m.start >= node.offset && m.end <= node.offset + length);
  if (!inside.length) return [node];
  const points = Array.from(node.value);
  const out: Inline[] = [];
  let at = 0;
  for (const m of inside) {
    const from = m.start - node.offset;
    const to = m.end - node.offset;
    const value = points.slice(from, to).join("");
    if (value.toLowerCase() !== `@${m.handle.toLowerCase()}`) continue;
    if (from > at) out.push({ type: "text", value: points.slice(at, from).join(""), offset: node.offset + at });
    out.push({ type: "mention", ref: m, value });
    at = to;
  }
  if (at < points.length) out.push({ type: "text", value: points.slice(at).join(""), offset: node.offset + at });
  return out;
}
