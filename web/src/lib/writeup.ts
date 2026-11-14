// The write-up page's pure parts (docs/specs/16 §2.3, §5.2): which image a block may load, where the server's
// spans fall in a text node, the margin notes of a block, the labels of its thread, and the chips of its
// references. The server splits the document and finds every span and check; nothing here finds a pattern.
import type { Block, BlockKind, ReportCheck, ReportDoc, ReportRef } from "../api";
import { figureReasonLabel } from "./reports";

/** The longest URL the app takes from a report answer. */
const MAX_URL = 2000;

function hasControlOrSpace(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f) || c === 0x2028 || c === 0x2029) return true;
    if (c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return true;
  }
  return false;
}

/**
 * Whether a URL the server sent (a file URL, a frame URL, a route) is a path of this app: one leading `/`, no
 * backslash, no scheme, no host and no whitespace. Anything else is not used as a `src`, an `href` or a route.
 */
export function isAppPath(url: string | null | undefined): url is string {
  if (typeof url !== "string" || !url || url.length > MAX_URL) return false;
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("\\")) return false;
  return !hasControlOrSpace(url);
}

/** The directory a document's relative image paths start from: the file's own folder, or the run's root for a
 * page (spec 16 §4.8). */
export function docBase(doc: Pick<ReportDoc, "source">): string {
  const src = doc.source;
  if (!("path" in src)) return "";
  const at = src.path.lastIndexOf("/");
  return at < 0 ? "" : src.path.slice(0, at);
}

/**
 * A relative image destination resolved against `base` to a run file's path, or null when it is not one: a
 * scheme, a leading `/` or `\`, a query or fragment, a control character, or a `..` above the run's root.
 */
export function resolveRelative(href: string, base: string): string | null {
  if (!href || href.length > MAX_URL || hasControlOrSpace(href)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("/") || href.includes("\\") || /[?#]/.test(href)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    return null;
  }
  if (decoded.includes("\\") || hasControlOrSpace(decoded.replace(/ /g, "_"))) return null;
  const out = base ? base.split("/") : [];
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length ? out.join("/") : null;
}

/** How a Markdown image of a block shows (spec 16 §2.3's table). Only a relative path that names the block's
 * uploaded image loads, through the server's file URL; nothing external ever loads. */
export type ImagePlan =
  | { kind: "uploaded"; image: NonNullable<Block["image"]>; alt: string }
  | { kind: "missing"; path: string; alt: string }
  | { kind: "external"; href: string; alt: string }
  | { kind: "text"; alt: string };

export function imagePlan(node: { alt: string; href: string }, image: Block["image"], base: string): ImagePlan {
  const alt = node.alt;
  if (/^https?:\/\//i.test(node.href)) {
    try {
      const url = new URL(node.href);
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.hostname && !hasControlOrSpace(node.href)) {
        return { kind: "external", href: url.href, alt };
      }
    } catch {
      // not a URL: its alt text
    }
    return { kind: "text", alt };
  }
  const path = resolveRelative(node.href, base);
  if (path === null) return { kind: "text", alt };
  if (image && image.path === path && isAppPath(image.file_url) && isAppPath(image.url)) return { kind: "uploaded", image, alt };
  return { kind: "missing", path, alt };
}

/** A span of the block that lies wholly inside a text node, cut out of its text (code points). */
export type Piece<S> = { text: string } | { span: S; text: string };

/** A block's spans in order of their start (a copy): what `cutSpans` reads. */
export function orderSpans<S extends { start: number; end: number }>(spans: readonly S[]): S[] {
  return [...spans].sort((a, b) => a.start - b.start);
}

/**
 * Cuts the text node `value`, which starts at code point `offset` of the block's source, at the spans that lie
 * wholly inside it. A span that crosses the node's edge stays text. Null when no span falls inside. `spans` are in
 * order of their start (`orderSpans`): a node looks only at those that start inside it, so a block with many
 * nodes and many spans is read once, not once for each node.
 */
export function cutSpans<S extends { start: number; end: number }>(value: string, offset: number, spans: readonly S[]): Piece<S>[] | null {
  // the first span that starts at or after the node's start
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.start < offset) lo = mid + 1;
    else hi = mid;
  }
  // a node holds at least as many UTF-16 units as code points: no span to look at, no text to count
  if (lo === spans.length || spans[lo]!.start >= offset + value.length) return null;
  const chars = Array.from(value);
  const end = offset + chars.length;
  const out: Piece<S>[] = [];
  let at = offset;
  for (let i = lo; i < spans.length && spans[i]!.start < end; i++) {
    const s = spans[i]!;
    if (s.end > end || s.end <= s.start) continue;
    if (s.start < at) continue; // overlapping spans: the first wins
    if (s.start > at) out.push({ text: chars.slice(at - offset, s.start - offset).join("") });
    out.push({ span: s, text: chars.slice(s.start - offset, s.end - offset).join("") });
    at = s.end;
  }
  if (!out.length) return null;
  if (at < end) out.push({ text: chars.slice(at - offset).join("") });
  return out;
}

// ------------------------------------------------------------------ margin notes

export type NoteTone = "danger" | "ok" | "notice" | "muted";
/** One line of a note: its words in the note's tone (the first line) or in `--fg-2`, a link, or mono figures. */
export interface NoteLine {
  text: string;
  /** The first line carries the note's tone. */
  lead?: boolean;
  href?: string;
  /** Opens the block's thread instead of a link. */
  select?: boolean;
}
export interface Note {
  key: string;
  tone: NoteTone;
  lines: NoteLine[];
}

const runsLink = (n: number) => (n === 1 ? "Open the run" : `Open the ${n} runs`);

/** What a thread note and a thread heading call the block (spec 16 §2.3, §2.7). */
export function threadPlace(kind: BlockKind): string {
  switch (kind) {
    case "figure":
      return "the figure";
    case "table":
      return "the table";
    case "paragraph":
      return "this paragraph";
    case "heading":
      return "this heading";
    case "list":
      return "this list";
    case "quote":
      return "this quote";
    case "image":
      return "this image";
    default:
      return "this block";
  }
}

/** The rail's heading over the selected block's thread. */
export function threadHeading(kind: BlockKind): string {
  return `Thread on ${threadPlace(kind)}`;
}

/** The margin's thread line: `1 thread on this block`, `{n} threads on the figure`. */
export function threadNote(total: number, kind: BlockKind): string {
  const place = kind === "figure" || kind === "table" ? threadPlace(kind) : "this block";
  return `${total} ${total === 1 ? "thread" : "threads"} on ${place}`;
}

/**
 * A checked number's note, one string source for its two places: the margin's (a differing number: the lead,
 * the logs' count and a link to its runs) and its evidence peek's card (either status: the lead, the count, the
 * measure and the runs without a value, and no link, since nothing in the card is focusable).
 */
export function numberNote(check: Extract<ReportCheck, { kind: "number" }>, where: "margin" | "card", key = "n"): Note {
  const same = check.status === "same";
  const lines: NoteLine[] = [
    { text: same ? "Matches the logs" : "Differs from the logs", lead: true },
    { text: `Logs: ${check.logs.k}/${check.logs.n} · ${check.target} · ${check.variant}` },
  ];
  if (where === "margin") {
    if (isAppPath(check.url)) lines.push({ text: runsLink(check.logs.n), href: check.url });
  } else {
    if (check.measure) lines.push({ text: check.measure });
    if (check.logs.incomplete > 0) lines.push({ text: `${check.logs.incomplete} without a value` });
  }
  return { key, tone: same ? "ok" : "danger", lines };
}

function checkNotes(check: ReportCheck, i: number): Note[] {
  if (check.kind === "number") return check.status === "differs" ? [numberNote(check, "margin", `n${i}`)] : [];
  if (check.status === "missing") return [{ key: `q${i}`, tone: "notice", lines: [{ text: "Not found in the transcript", lead: true }] }];
  const notes: Note[] = [];
  const place = check.place;
  notes.push({
    key: `q${i}`,
    tone: "ok",
    lines: [
      { text: "Found in the transcript", lead: true },
      ...(place ? [{ text: `${place.author} · ${place.variant} · epoch ${place.epoch} · post ${place.post}`, href: isAppPath(place.url) ? place.url : undefined }] : []),
    ],
  });
  const [oldest, ...more] = check.earlier;
  if (oldest) {
    notes.push({
      key: `e${i}`,
      tone: "notice",
      lines: [{ text: `Also in post ${oldest.post} · ${oldest.author} · earlier`, lead: true, href: isAppPath(oldest.url) ? oldest.url : undefined }, ...(more.length ? [{ text: `and ${more.length} more` }] : [])],
    });
  }
  return notes;
}

/** A block's margin notes in order: its checks, its figure, then its threads. Matching numbers make none. */
export function blockNotes(block: Pick<Block, "kind" | "checks" | "figure" | "threads">): Note[] {
  const notes = block.checks.flatMap(checkNotes);
  const twin = block.figure;
  if (twin && !twin.drawable && twin.reason) {
    notes.push({ key: "f", tone: "muted", lines: [{ text: "Not drawn from the logs", lead: true }, { text: figureReasonLabel(twin.reason) }] });
  } else if (twin && twin.differs.length) {
    notes.push({
      key: "f",
      tone: "danger",
      lines: [
        { text: "The two drawings differ", lead: true },
        ...twin.differs.map((d) => ({ text: `Image: ${d.image.k}/${d.image.n} · logs: ${d.logs.k}/${d.logs.n} · ${d.target} · ${d.variant}` })),
      ],
    });
  }
  if (block.threads.total > 0) notes.push({ key: "t", tone: "muted", lines: [{ text: threadNote(block.threads.total, block.kind), select: true }] });
  return notes;
}

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;

/**
 * A note line cut at its counted figures (`15/20`), which the margin sets in mono: text and figures in turn, the
 * figures at the odd places. Read by hand, once: a line names agents and variants as they were uploaded, and a
 * pattern would read a long name of digits again from each of its digits.
 */
export function figureParts(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  let i = 0;
  while (i < text.length) {
    if (!isDigit(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && isDigit(text.charCodeAt(i))) i++;
    if (text[i] !== "/" || !isDigit(text.charCodeAt(i + 1))) continue;
    i++;
    while (i < text.length && isDigit(text.charCodeAt(i))) i++;
    out.push(text.slice(from, start), text.slice(start, i));
    from = i;
  }
  out.push(text.slice(from));
  return out;
}

/** At most four notes show; the rest go behind `{n} more checks`. */
export const NOTES_SHOWN = 4;

export function splitNotes(notes: Note[]): { shown: Note[]; more: Note[] } {
  return notes.length > NOTES_SHOWN ? { shown: notes.slice(0, NOTES_SHOWN), more: notes.slice(NOTES_SHOWN) } : { shown: notes, more: [] };
}

/** Whether a document draws the margin at all: some block has a note or a figure twin. */
export function hasMargin(blocks: Pick<Block, "kind" | "checks" | "figure" | "threads">[]): boolean {
  return blocks.some((b) => b.figure !== null || blockNotes(b).length > 0);
}

// ------------------------------------------------------------------ references and blocks

/** A reference's chip label (spec 16 §2.3's table). */
export function refLabel(ref: ReportRef): string {
  switch (ref.kind) {
    case "call":
      return `call ${ref.seq}`;
    case "claim":
      return `claim ${ref.idx}`;
    case "post":
      return `post ${ref.post} · ${ref.variant} · epoch ${ref.epoch}`;
    case "run":
      return ref.name || ref.slug;
    case "sample":
      return `${ref.scenario} / ${ref.condition} / epoch ${ref.epoch}`;
    case "message":
      return `${ref.author} · post ${ref.seq}`;
  }
}

/** The blocks a document renders: its body (the harness's part only without writeup.json, where every block is
 * `body`). */
export function shownBlocks(doc: Pick<ReportDoc, "blocks">): Block[] {
  return doc.blocks.filter((b) => b.part === "body");
}

/** The next (`delta` 1) or previous block from `current`; from none, the first or the last. */
export function stepBlock(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (!ids.length) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return delta === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))]!;
}

/** The block an address names: `#b-{anchor}`, else null. */
export function hashBlock(hash: string): string | null {
  const m = /^#b-(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** While runs of the study still parse, nothing is compared with the logs: the blocks without their checks and
 * without a figure's differences, so no check note shows and no number is marked (spec 16 §2.3). */
export function withoutChecks(blocks: Block[]): Block[] {
  return blocks.map((b) => ({ ...b, checks: [], spans: b.spans.filter((s) => s.kind !== "number"), figure: b.figure ? { ...b.figure, differs: [] } : null }));
}

/** A page's Markdown as it was saved, from its blocks: each block's source at its own lines, the blank lines
 * between them kept. */
export function blocksSource(blocks: Pick<Block, "source" | "lines">[]): string {
  let out = "";
  let last = 0;
  for (const b of blocks) {
    // the lines between two blocks: one line break per line (a block on the next line takes one), else a blank line
    const gap = b.lines[0] - last;
    if (out) out += "\n".repeat(gap >= 1 ? gap : 2);
    out += b.source;
    last = b.lines[1];
  }
  return out;
}
