// One block of a write-up (docs/specs/16 §5.2 "Spans and the renderer"): the block's own Markdown through spec
// 15's parser and renderer, with this spec's overrides. `renderText` cuts the server's spans out of each text
// node (a reference becomes its chip, a checked number a link to its runs); `renderLink` turns an in-app link the
// server recognised into its chip; `renderImage` follows the image policy of lib/writeup.ts: only the block's
// own uploaded image loads, through the server's file URL, and nothing external ever does. An image or figure
// alone in its paragraph, and an unfurled reference, are drawn as blocks of their own.
import { useMemo, type ReactNode } from "react";
import type { Block, ReportCheck, ReportRef } from "../../api";
import { parseMarkdown, renderBlocks, type Block as MdBlock, type ImageNode, type Inline } from "../../lib/markdown";
import { cutSpans, imagePlan, isAppPath, orderSpans, type ImagePlan } from "../../lib/writeup";
import { ScopedLink, useInScope } from "../ScopedLink";
import { cx } from "../ui";
import { FigureTwin } from "./FigureTwin";
import { NumberPeekLink } from "./NumberPeek";
import { RefChip, UnfurlBlock } from "./UnfurlBlock";

export interface BlockContext {
  refs: Record<string, ReportRef>;
  /** The folder relative image paths start from. */
  base: string;
}

/** The first image of a parsed block (an image block is a paragraph holding only one). */
function firstImage(blocks: MdBlock[]): ImageNode | null {
  const walk = (nodes: Inline[]): ImageNode | null => {
    for (const n of nodes) {
      if (n.type === "image") return n;
      if ("children" in n && Array.isArray(n.children)) {
        const found = walk(n.children as Inline[]);
        if (found) return found;
      }
    }
    return null;
  };
  for (const b of blocks) if (b.type === "paragraph") return walk(b.children);
  return null;
}

/** A checked number: a link to the runs it counts, underlined in dashes when it differs from the logs, with its
 * evidence peek; text with no peek when it may not lead anywhere. */
function NumberLink({ check, text }: { check: Extract<ReportCheck, { kind: "number" }>; text: string }) {
  const inScope = useInScope();
  if (!isAppPath(check.url) || !inScope(check.url)) return <span className={cx("num", check.status === "differs" && "num-differs")}>{text}</span>;
  return <NumberPeekLink check={check} text={text} />;
}

/** An image inside a sentence: its alt text, a link to its image view when it is the block's uploaded image. */
function InlineImage({ plan }: { plan: ImagePlan }) {
  const inScope = useInScope();
  const text = plan.alt || (plan.kind === "missing" ? plan.path : plan.kind === "external" ? plan.href : "");
  if (plan.kind === "uploaded" && inScope(plan.image.url)) return <ScopedLink to={plan.image.url}>{plan.alt || plan.image.path}</ScopedLink>;
  return <>{text}</>;
}

/** An image alone in its paragraph (§2.3's table): the image linking to its view, `Image not uploaded:` and the
 * path, or an external image as a link that never loads it. */
function ImageBlock({ plan }: { plan: ImagePlan }) {
  const inScope = useInScope();
  switch (plan.kind) {
    case "uploaded": {
      const img = <img src={plan.image.file_url} alt={plan.alt || plan.image.path} width={plan.image.width} height={plan.image.height} loading="lazy" />;
      return (
        <figure className="writeup-image">
          {inScope(plan.image.url) ? (
            <ScopedLink to={plan.image.url} className="writeup-image-link">
              {img}
            </ScopedLink>
          ) : (
            img
          )}
          {plan.alt ? <figcaption>{plan.alt}</figcaption> : null}
        </figure>
      );
    }
    case "missing":
      return (
        <p className="writeup-image-note">
          Image not uploaded: <span className="mono">{plan.path}</span>
        </p>
      );
    case "external":
      return (
        <p className="writeup-image-note">
          <a href={plan.href} target="_blank" rel="noopener noreferrer nofollow ugc" data-bare={plan.alt ? undefined : ""}>
            {plan.alt || plan.href}
          </a>
          <span className="writeup-image-mark">External image</span>
        </p>
      );
    case "text":
      return <p>{plan.alt}</p>;
  }
}

export function ReportBlock({ block, ctx }: { block: Block; ctx: BlockContext }) {
  const root = useMemo(() => parseMarkdown(block.source, { origin: typeof window !== "undefined" ? window.location.origin : "" }), [block.source]);
  const spans = useMemo(() => orderSpans(block.spans), [block.spans]);

  const unfurl = block.kind === "unfurl" && block.unfurl ? ctx.refs[block.unfurl] : undefined;
  if (unfurl) return <UnfurlBlock of={unfurl} />;

  if (block.kind === "image" || block.kind === "figure") {
    const node = firstImage(root.children);
    if (node) {
      const plan = imagePlan(node, block.image, ctx.base);
      if (block.figure) {
        const image = plan.kind === "uploaded" ? plan.image : null;
        return <FigureTwin twin={block.figure} image={image} caption={node.alt || block.figure.path.split("/").pop() || block.figure.path} />;
      }
      return <ImageBlock plan={plan} />;
    }
  }

  const renderText = (value: string, offset: number): ReactNode | undefined => {
    const pieces = cutSpans(value, offset, spans);
    if (!pieces) return undefined;
    return pieces.map((p, i) => {
      if (!("span" in p)) return p.text;
      const s = p.span;
      if (s.kind === "ref") {
        const r = ctx.refs[s.ref];
        return r ? <RefChip key={i} of={r} peek /> : p.text;
      }
      const check = block.checks[s.check];
      return check?.kind === "number" ? <NumberLink key={i} check={check} text={p.text} /> : p.text;
    });
  };
  const renderLink = (node: { href: string; scope: "external" | "app" }): ReactNode | undefined => {
    if (node.scope !== "app") return undefined;
    const key = block.links[node.href];
    const r = key ? ctx.refs[key] : undefined;
    return r ? <RefChip of={r} peek /> : undefined;
  };
  const renderImage = (node: ImageNode): ReactNode => <InlineImage plan={imagePlan(node, block.image, ctx.base)} />;

  return <>{renderBlocks(root.children, { headingBase: 1, renderText, renderLink, renderImage })}</>;
}
