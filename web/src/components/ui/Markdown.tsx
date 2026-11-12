import { useMemo } from "react";
import type { MentionRef } from "../../api";
import { parseMarkdown, renderBlocks, type Citation, type RenderOptions } from "../../lib/markdown";
import { cx } from "./cx";

/**
 * Comments, agent answers and Ask messages as the safe Markdown subset of spec 15 (§2.7): parsed by our own
 * parser into React elements, never HTML. `lead` gives an agent's answer its serif lead; `headingBase` 3 makes
 * `#` an h4, so a comment never outranks the panel's headings. Spec 16 adds `prose-lg` through `className`.
 */
export function Markdown({
  text,
  mentions,
  lead,
  headingBase = 3,
  onCitation,
  renderText,
  renderLink,
  renderImage,
  className,
}: {
  text: string;
  mentions?: MentionRef[];
  lead?: boolean;
  headingBase?: number;
  onCitation?: (c: Citation) => boolean;
  renderText?: RenderOptions["renderText"];
  renderLink?: RenderOptions["renderLink"];
  renderImage?: RenderOptions["renderImage"];
  className?: string;
}) {
  const root = useMemo(() => parseMarkdown(text, { mentions }), [text, mentions]);
  return <div className={cx("prose", className)}>{renderBlocks(root.children, { headingBase, lead, onCitation, renderText, renderLink, renderImage })}</div>;
}
