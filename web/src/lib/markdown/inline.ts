import { citation, safeHref } from "./links";
import { LIMITS, type Context, type Inline, type TextNode } from "./types";

// Inlines (docs/specs/15 §5.1 "Grammar"): escapes, code spans, emphasis, strikethrough, links, autolinks, bare
// URLs, images and line breaks. One pass over the text, no backtracking regular expressions: emphasis uses
// CommonMark's delimiter stack with the "openers bottom" optimisation, brackets a stack that gives up after
// LIMITS.brackets openers, and code spans an index of backtick runs.

/** One line of a block's inline content, with where it starts in the source (UTF-16). */
export interface Piece {
  text: string;
  src: number;
}

interface Item {
  node: Inline;
  prev: Item | null;
  next: Item | null;
}

interface Delim {
  item: Item;
  char: string;
  count: number;
  orig: number;
  canOpen: boolean;
  canClose: boolean;
  prev: Delim | null;
  next: Delim | null;
}

interface Bracket {
  item: Item;
  image: boolean;
  active: boolean;
  delim: Delim | null;
  prev: Bracket | null;
}

const PUNCT_ASCII = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
const TRAILING = ".,:;!?*_~'\"";
const MAX_DEST = 2048;

const isSpace = (c: string) => c === "" || /\s/.test(c);
const isPunct = (c: string) => c !== "" && /[\p{P}\p{S}]/u.test(c);

/** Nesting depth of the inline nodes built here, to bound it (a deep tree would overflow the renderer). */
const depths = new WeakMap<Inline, number>();
function depthOf(nodes: Inline[]): number {
  let d = 0;
  for (const n of nodes) d = Math.max(d, depths.get(n) ?? 0);
  return d;
}

export function parseInline(pieces: Piece[], ctx: Context): Inline[] {
  // the text and, for each UTF-16 unit, where it sits in the source; a "\n" between pieces maps to -1
  let s = "";
  for (let k = 0; k < pieces.length; k++) s += (k ? "\n" : "") + pieces[k]!.text;
  const pos = new Int32Array(s.length);
  let at = 0;
  for (let k = 0; k < pieces.length; k++) {
    if (k) pos[at++] = -1;
    const p = pieces[k]!;
    for (let j = 0; j < p.text.length; j++) pos[at++] = p.src + j;
  }
  return new InlineParser(s, pos, ctx).run();
}

class InlineParser {
  private head: Item | null = null;
  private tail: Item | null = null;
  private delims: Delim | null = null;
  private brackets: Bracket | null = null;
  private bracketCount = 0;
  private i = 0;
  private textStart = 0;
  /** Backtick runs by length: their positions, and how far each list has been read. */
  private runs = new Map<number, number[]>();
  private runAt = new Map<number, number>();
  /** Where the last bare URL scan stopped, outside and inside link text (see urlEnd). */
  private urlEnds = [-1, -1];

  constructor(
    private s: string,
    private pos: Int32Array,
    private ctx: Context,
  ) {
    for (let k = 0; k < s.length; ) {
      if (s[k] !== "`") {
        k++;
        continue;
      }
      let e = k;
      while (e < s.length && s[e] === "`") e++;
      const list = this.runs.get(e - k);
      if (list) list.push(k);
      else this.runs.set(e - k, [k]);
      k = e;
    }
  }

  run(): Inline[] {
    const s = this.s;
    while (this.i < s.length) {
      if (this.ctx.nodes >= LIMITS.nodes) {
        this.flush(this.i);
        this.rest(this.i);
        break;
      }
      const c = s[this.i]!;
      if (c === "\n") this.lineBreak();
      else if (c === "\\") this.escape();
      else if (c === "`") this.codeSpan();
      else if (c === "*" || c === "_" || c === "~") this.delimRun(c);
      else if (c === "[") this.openBracket(false, 1);
      else if (c === "!" && s[this.i + 1] === "[") this.openBracket(true, 2);
      else if (c === "]") this.closeBracket();
      else if (c === "<") this.autolink();
      else if ((c === "h" || c === "H") && this.bareUrl()) continue;
      else this.i++;
    }
    this.flush(s.length);
    this.processEmphasis(null);
    const out: Inline[] = [];
    for (let it = this.head; it; it = it.next) out.push(it.node);
    return merge(out);
  }

  // ------------------------------------------------------------------ the list of items

  private append(node: Inline): Item {
    const item: Item = { node, prev: this.tail, next: null };
    if (this.tail) this.tail.next = item;
    else this.head = item;
    this.tail = item;
    this.ctx.nodes++;
    return item;
  }

  private unlink(item: Item) {
    if (item.prev) item.prev.next = item.next;
    else this.head = item.next;
    if (item.next) item.next.prev = item.prev;
    else this.tail = item.prev;
    item.prev = item.next = null;
  }

  /** The items after `from` (to the end, or up to `to`), taken out of the list. */
  private takeAfter(from: Item, to: Item | null): Inline[] {
    const out: Inline[] = [];
    let it = from.next;
    while (it && it !== to) {
      const next: Item | null = it.next;
      out.push(it.node);
      this.unlink(it);
      it = next;
    }
    return out;
  }

  private insertAfter(after: Item, node: Inline): Item {
    const item: Item = { node, prev: after, next: after.next };
    if (after.next) after.next.prev = item;
    else this.tail = item;
    after.next = item;
    this.ctx.nodes++;
    return item;
  }

  private text(start: number, end: number): TextNode | null {
    if (end <= start) return null;
    return { type: "text", value: this.s.slice(start, end), offset: this.ctx.cp[this.pos[start]!]! };
  }

  /** The pending text before `end` as one text node (it never holds a "\n", so it is one run of the source). */
  private flush(end: number) {
    const node = this.text(this.textStart, end);
    if (node) this.append(node);
    this.textStart = end;
  }

  /** Past the node limit: the rest as text, a line at a time. */
  private rest(from: number) {
    let start = from;
    for (let k = from; k <= this.s.length; k++) {
      if (k === this.s.length || this.s[k] === "\n") {
        const node = this.text(start, k);
        if (node) this.appendFree(node);
        if (k < this.s.length) this.appendFree({ type: "break" });
        start = k + 1;
      }
    }
    this.i = this.textStart = this.s.length;
  }

  private appendFree(node: Inline) {
    this.append(node);
    this.ctx.nodes--;
  }

  // ------------------------------------------------------------------ constructs

  private lineBreak() {
    this.flush(this.i);
    this.append({ type: "break" });
    this.i++;
    this.textStart = this.i;
  }

  private escape() {
    const next = this.s[this.i + 1];
    if (next !== undefined && PUNCT_ASCII.includes(next)) {
      this.flush(this.i);
      this.textStart = this.i + 1;
      this.flush(this.i + 2);
      this.i += 2;
    } else this.i++;
  }

  private codeSpan() {
    const s = this.s;
    const start = this.i;
    let end = start;
    while (end < s.length && s[end] === "`") end++;
    const n = end - start;
    const list = this.runs.get(n) ?? [];
    let k = this.runAt.get(n) ?? 0;
    while (k < list.length && list[k]! <= start) k++;
    this.runAt.set(n, k);
    const close = list[k];
    if (close === undefined) {
      this.i = end;
      return;
    }
    this.flush(start);
    let value = s.slice(end, close).replace(/\n/g, " ");
    if (value.length > 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "") value = value.slice(1, -1);
    this.append({ type: "code", value });
    this.i = close + n;
    this.textStart = this.i;
  }

  private delimRun(c: string) {
    const s = this.s;
    const start = this.i;
    let end = start;
    while (end < s.length && s[end] === c) end++;
    const n = end - start;
    this.i = end;
    if (c === "~" && n !== 2) return;
    const before = start > 0 ? s[start - 1]! : "";
    const after = end < s.length ? s[end]! : "";
    const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
    const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
    let canOpen = left;
    let canClose = right;
    if (c === "_") {
      canOpen = left && (!right || isPunct(before));
      canClose = right && (!left || isPunct(after));
    }
    this.flush(start);
    const item = this.append(this.text(start, end)!);
    this.textStart = end;
    if (!canOpen && !canClose) return;
    const delim: Delim = { item, char: c, count: n, orig: n, canOpen, canClose, prev: this.delims, next: null };
    if (this.delims) this.delims.next = delim;
    this.delims = delim;
  }

  private openBracket(image: boolean, width: number) {
    if (this.bracketCount >= LIMITS.brackets) {
      this.i += width;
      return;
    }
    this.flush(this.i);
    const item = this.append(this.text(this.i, this.i + width)!);
    this.brackets = { item, image, active: true, delim: this.delims, prev: this.brackets };
    this.bracketCount++;
    this.i += width;
    this.textStart = this.i;
  }

  private popBracket() {
    this.brackets = this.brackets!.prev;
    this.bracketCount--;
  }

  private closeBracket() {
    const opener = this.brackets;
    if (!opener) {
      this.i++;
      return;
    }
    if (!opener.active) {
      this.popBracket();
      this.i++;
      return;
    }
    const dest = this.destination(this.i + 1);
    if (!dest) {
      this.popBracket();
      this.i++;
      return;
    }
    this.flush(this.i);
    this.processEmphasis(opener.delim);
    const children = this.takeAfter(opener.item, null);
    this.popBracket();
    this.i = dest.end;
    this.textStart = this.i;
    if (opener.image) {
      opener.item.node = { type: "image", alt: plainOf(children), href: dest.href };
      return;
    }
    const safe = safeHref(dest.href, this.ctx.origin);
    if (!safe) {
      // a refused link is its text alone
      const anchor = opener.item.prev;
      this.unlink(opener.item);
      let after = anchor;
      for (const child of children) {
        if (after) after = this.insertAfter(after, child);
        else {
          const item: Item = { node: child, prev: null, next: this.head };
          if (this.head) this.head.prev = item;
          else this.tail = item;
          this.head = item;
          after = item;
        }
      }
      return;
    }
    // a bare URL inside the link's text is text: no links inside links
    const merged = merge(unnest(children));
    opener.item.node = { type: "link", href: safe.href, scope: safe.scope, citation: chipFor(safe, merged, dest.href), children: merged };
    depths.set(opener.item.node, depthOf(merged) + 1);
    // no links inside links: earlier link openers stop matching
    for (let b = this.brackets; b; b = b.prev) if (!b.image) b.active = false;
  }

  /** `(destination "title")` at `at`: the destination as written (escapes undone) and where it ends. */
  private destination(at: number): { href: string; end: number } | null {
    const s = this.s;
    if (s[at] !== "(") return null;
    let k = at + 1;
    const skip = () => {
      let lines = 0;
      while (k < s.length && (s[k] === " " || s[k] === "\t" || s[k] === "\n")) {
        if (s[k] === "\n" && ++lines > 1) return false;
        k++;
      }
      return true;
    };
    if (!skip()) return null;
    let href = "";
    const limit = Math.min(s.length, k + MAX_DEST);
    if (s[k] === "<") {
      k++;
      while (k < limit && s[k] !== ">") {
        const c = s[k]!;
        if (c === "\n" || c === "<") return null;
        if (c === "\\" && k + 1 < s.length && PUNCT_ASCII.includes(s[k + 1]!)) {
          href += s[k + 1];
          k += 2;
          continue;
        }
        href += c;
        k++;
      }
      if (s[k] !== ">") return null;
      k++;
    } else {
      let depth = 0;
      while (k < limit) {
        const c = s[k]!;
        if (c === " " || c === "\t" || c === "\n" || c.charCodeAt(0) < 0x20 || c === "\x7f") break;
        if (c === "\\" && k + 1 < s.length && PUNCT_ASCII.includes(s[k + 1]!)) {
          href += s[k + 1];
          k += 2;
          continue;
        }
        if (c === "(") {
          if (++depth > 32) return null;
        } else if (c === ")") {
          if (depth === 0) break;
          depth--;
        }
        href += c;
        k++;
      }
      if (k >= limit && limit < s.length) return null;
      if (depth !== 0) return null;
    }
    const beforeTitle = k;
    if (!skip()) return null;
    if (s[k] === '"' && k > beforeTitle) {
      const titleEnd = s.indexOf('"', k + 1);
      if (titleEnd === -1 || titleEnd - k > MAX_DEST) return null;
      k = titleEnd + 1;
      if (!skip()) return null;
    }
    if (s[k] !== ")") return null;
    return { href, end: k + 1 };
  }

  private autolink() {
    const s = this.s;
    const start = this.i;
    const head = s.slice(start + 1, start + 9).toLowerCase();
    if (!head.startsWith("http://") && !head.startsWith("https://")) {
      this.i++;
      return;
    }
    let k = start + 1;
    const limit = Math.min(s.length, start + 1 + MAX_DEST);
    while (k < limit && s[k] !== ">" && s[k] !== "<" && !/\s/.test(s[k]!) && s.charCodeAt(k) >= 0x20) k++;
    if (s[k] !== ">") {
      this.i++;
      return;
    }
    const url = s.slice(start + 1, k);
    const safe = safeHref(url, this.ctx.origin);
    if (!safe) {
      this.i = k + 1;
      return;
    }
    this.flush(start);
    const label = this.text(start + 1, k)!;
    this.append({ type: "link", href: safe.href, scope: safe.scope, citation: chipFor(safe, [label], url), children: [label] });
    this.i = this.textStart = k + 1;
  }

  /** An http(s) URL in running text; false when there is none at the cursor. */
  private bareUrl(): boolean {
    const s = this.s;
    const start = this.i;
    const head = s.slice(start, start + 8).toLowerCase();
    if (!head.startsWith("http://") && !head.startsWith("https://")) return false;
    const before = start > 0 ? s[start - 1]! : "";
    if (!(before === "" || /\s/.test(before) || "*_~(".includes(before))) return false;
    let k = this.urlEnd(start);
    if (k - start > MAX_DEST) return false;
    // trailing punctuation and unmatched ")" are not part of the URL
    let opens = 0;
    let closes = 0;
    for (let j = start; j < k; j++) {
      if (s[j] === "(") opens++;
      else if (s[j] === ")") closes++;
    }
    for (;;) {
      const last = s[k - 1]!;
      if (TRAILING.includes(last)) k--;
      else if (last === ")" && closes > opens) {
        closes--;
        k--;
      } else break;
    }
    const url = s.slice(start, k);
    const safe = url.length > 8 ? safeHref(url, this.ctx.origin) : null;
    if (!safe) {
      this.i = start + 1;
      return true;
    }
    this.flush(start);
    const label = this.text(start, k)!;
    this.append({ type: "link", href: safe.href, scope: safe.scope, citation: chipFor(safe, [label], url), children: [label] });
    this.i = this.textStart = k;
    return true;
  }

  /** Where a bare URL starting at `start` stops: at a space, a control character or `<`, and inside link text
   * at `]`, so the link around it still closes. The end is the same for every start in one run of the text, so
   * it is kept (one for each case) and a run is read once however many URLs start in it. */
  private urlEnd(start: number): number {
    const inBrackets = this.brackets !== null;
    const known = this.urlEnds[inBrackets ? 1 : 0]!;
    if (known > start) return known;
    const s = this.s;
    let k = start;
    while (k < s.length && s[k] !== "<" && !(inBrackets && s[k] === "]") && !/\s/.test(s[k]!) && s.charCodeAt(k) >= 0x20) k++;
    this.urlEnds[inBrackets ? 1 : 0] = k;
    return k;
  }

  // ------------------------------------------------------------------ emphasis (CommonMark's algorithm)

  private removeDelim(d: Delim) {
    if (d.prev) d.prev.next = d.next;
    if (d.next) d.next.prev = d.prev;
    else this.delims = d.prev;
  }

  private processEmphasis(bottom: Delim | null) {
    const openersBottom = new Map<string, Delim | null>();
    // the first delimiter above bottom
    let closer: Delim | null = null;
    for (let d = this.delims; d && d !== bottom; d = d.prev) closer = d;
    while (closer) {
      if (!closer.canClose) {
        closer = closer.next;
        continue;
      }
      const key = `${closer.char}${closer.canOpen ? 1 : 0}${closer.orig % 3}`;
      const floor = openersBottom.has(key) ? openersBottom.get(key)! : bottom;
      let opener = closer.prev;
      let found = false;
      while (opener && opener !== bottom && opener !== floor) {
        const odd = closer.char !== "~" && (closer.canOpen || opener.canClose) && closer.orig % 3 !== 0 && (opener.orig + closer.orig) % 3 === 0;
        if (opener.char === closer.char && opener.canOpen && !odd) {
          found = true;
          break;
        }
        opener = opener.prev;
      }
      const old = closer;
      if (found && opener) {
        const use = closer.char === "~" ? 2 : closer.count >= 2 && opener.count >= 2 ? 2 : 1;
        // the delimiters between them are text now
        for (let d = closer.prev; d && d !== opener; d = d.prev) this.removeDelim(d);
        let depth = 0;
        for (let it = opener.item.next; it && it !== closer.item; it = it.next) depth = Math.max(depth, depths.get(it.node) ?? 0);
        if (depth >= LIMITS.inlineDepth) {
          // too deep: both runs stay text, and so does every opener before this one, since any later match of
          // one would hold this run too (dropping them keeps the scan above from reading it again)
          for (let d: Delim | null = opener; d && d !== bottom; ) {
            const prev: Delim | null = d.prev;
            this.removeDelim(d);
            d = prev;
          }
          const next = closer.next;
          this.removeDelim(closer);
          closer = next;
          continue;
        }
        const inner = this.takeAfter(opener.item, closer.item);
        opener.count -= use;
        closer.count -= use;
        const openText = opener.item.node as TextNode;
        const closeText = closer.item.node as TextNode;
        openText.value = openText.value.slice(0, openText.value.length - use);
        closeText.value = closeText.value.slice(use);
        closeText.offset += use;
        const merged = merge(inner);
        const node: Inline = { type: closer.char === "~" ? "del" : use === 2 ? "strong" : "em", children: merged };
        depths.set(node, depthOf(merged) + 1);
        this.insertAfter(opener.item, node);
        if (opener.count === 0) {
          this.unlink(opener.item);
          this.removeDelim(opener);
        }
        if (closer.count === 0) {
          const next = closer.next;
          this.unlink(closer.item);
          this.removeDelim(closer);
          closer = next;
        }
      } else {
        openersBottom.set(key, old.prev);
        const next = old.next;
        if (!old.canOpen) this.removeDelim(old);
        closer = next;
      }
    }
    while (this.delims && this.delims !== bottom) this.removeDelim(this.delims);
  }
}

/** The nodes with every link in them replaced by its text. */
function unnest(nodes: Inline[]): Inline[] {
  if (!nodes.some((n) => n.type === "link" || n.type === "em" || n.type === "strong" || n.type === "del")) return nodes;
  const out: Inline[] = [];
  for (const n of nodes) {
    if (n.type === "link") out.push(...unnest(n.children));
    else if (n.type === "em" || n.type === "strong" || n.type === "del") {
      const node: Inline = { type: n.type, children: merge(unnest(n.children)) };
      depths.set(node, depths.get(n) ?? 1);
      out.push(node);
    } else out.push(n);
  }
  return out;
}

/** Neighbouring text nodes that are one run of the source become one node. */
function merge(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  // where the last text node ends in the source, in code points (-1 after any other node)
  let end = -1;
  for (const node of nodes) {
    if (node.type === "text" && node.value === "") continue;
    const last = out[out.length - 1];
    if (node.type === "text" && last?.type === "text" && end === node.offset) {
      out[out.length - 1] = { type: "text", value: last.value + node.value, offset: last.offset };
    } else out.push(node);
    end = node.type === "text" ? node.offset + codePoints(node.value) : -1;
  }
  return out;
}

export function codePoints(text: string): number {
  let n = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c < 0xd800 || c > 0xdbff || k + 1 >= text.length) n++;
    else {
      const d = text.charCodeAt(k + 1);
      if (d >= 0xdc00 && d <= 0xdfff) k++;
      n++;
    }
  }
  return n;
}

/** A link's text, for an image's alt. */
export function plainOf(nodes: Inline[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text" || n.type === "code" || n.type === "mention") out += n.value;
    else if (n.type === "image") out += n.alt;
    else if (n.type === "break") out += " ";
    else out += plainOf(n.children);
  }
  return out;
}

/** The citation a link shows as a chip: a recognised in-app path whose text is the URL itself or the chip's
 * label. */
function chipFor(safe: { href: string; scope: string }, children: Inline[], raw: string) {
  if (safe.scope !== "app") return null;
  const cite = citation(safe.href);
  if (!cite) return null;
  if (children.some((c) => c.type !== "text")) return null;
  const text = plainOf(children);
  return text === raw || text === safe.href || text === cite.label ? cite : null;
}
