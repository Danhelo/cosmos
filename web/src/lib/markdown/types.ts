import type { MentionRef } from "../../api";
import type { Citation } from "./links";

// The parse tree of docs/specs/15 §5.1: plain objects, built by parseMarkdown and walked by renderBlocks.

export type Options = {
  /** Stored code-point ranges of @-mentions in the raw text. */
  mentions?: MentionRef[];
  /** For in-app links; default window.location.origin. */
  origin?: string;
};

export type Root = { type: "root"; children: Block[]; truncated: boolean };

export type Align = "left" | "center" | "right" | null;

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "code"; info: string; text: string }
  | { type: "quote"; children: Block[] }
  | { type: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "hr" };

export type TextNode = { type: "text"; value: string; offset: number };
export type LinkNode = { type: "link"; href: string; scope: "external" | "app"; citation: Citation | null; children: Inline[] };
/** `href` is the destination as written (escapes undone): the default renderer passes it through safeHref, and
 * a caller's renderImage decides for itself (spec 16's figures are relative paths). */
export type ImageNode = { type: "image"; alt: string; href: string };
export type MentionNode = { type: "mention"; ref: MentionRef; value: string };

export type Inline =
  | TextNode
  | { type: "em" | "strong" | "del"; children: Inline[] }
  | { type: "code"; value: string }
  | LinkNode
  | ImageNode
  | MentionNode
  | { type: "break" };

/** The limits of §5.1 "Limits". */
export const LIMITS = {
  codePoints: 20000,
  nodes: 10000,
  depth: 8,
  lists: 4,
  quotes: 3,
  columns: 30,
  rows: 500,
  brackets: 1000,
  inlineDepth: 8,
} as const;

/** What one parse shares between its block and inline passes. */
export interface Context {
  source: string;
  /** UTF-16 index in `source` to code-point index. */
  cp: Int32Array;
  origin: string;
  nodes: number;
}
