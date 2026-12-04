import type { ReactNode } from "react";
import { CopyButton } from "../../components/CopyButton";
import { ScopedLink } from "../../components/ScopedLink";
import { CiteChip } from "../../components/CiteChip";
import { DisplayText } from "../../components/ui/DisplayText";
import { hostOf, safeHref, type Citation } from "./links";
import { plainOf } from "./inline";
import type { Align, Block, ImageNode, Inline, LinkNode } from "./types";

// The parse tree as React elements (docs/specs/15 §5.1 "Rendering"): a fixed set of tags with string children,
// which React escapes. No HTML is parsed or injected, no style attribute is written, and no class name or
// attribute comes from the text. The overrides receive parsed nodes and strings only, and each one that returns
// undefined falls back to the default.

export type RenderOptions = {
  /** Threads 3 (`#` renders as h4); spec 16 passes 1. */
  headingBase?: number;
  /** Agents' answers: a first paragraph of at most 200 characters is the serif lead. */
  lead?: boolean;
  /** True when the page handled the citation (the sample page jumps); otherwise the chip navigates. */
  onCitation?: (c: Citation) => boolean;
  renderLink?: (node: LinkNode, children: ReactNode) => ReactNode | undefined;
  /** `offset` counts code points in the source. */
  renderText?: (value: string, offset: number) => ReactNode | undefined;
  renderImage?: (node: ImageNode) => ReactNode | undefined;
};

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
const ALIGN: Record<Exclude<Align, null>, string> = { left: "md-left", center: "md-center", right: "md-right" };
const LEAD_MAX = 200;

export function renderBlocks(blocks: Block[], options: RenderOptions): ReactNode {
  return blocks.map((b, i) => block(b, i, options, i === 0 && !!options.lead));
}

function block(b: Block, key: number, o: RenderOptions, first: boolean): ReactNode {
  switch (b.type) {
    case "paragraph":
      if (first && plainOf(b.children).length <= LEAD_MAX) {
        return (
          <p key={key} className="serif md-lead">
            {inlines(b.children, o, true)}
          </p>
        );
      }
      return <p key={key}>{inlines(b.children, o)}</p>;
    case "heading": {
      const Tag = HEADINGS[Math.min(5, Math.max(0, b.level + (o.headingBase ?? 3) - 1))]!;
      return <Tag key={key}>{inlines(b.children, o, true)}</Tag>;
    }
    case "list": {
      const items = b.items.map((item, i) => (
        <li key={i}>{item.length === 1 && item[0]!.type === "paragraph" ? inlines(item[0]!.children, o) : item.map((c, j) => block(c, j, o, false))}</li>
      ));
      return b.ordered ? (
        <ol key={key} start={b.start === 1 ? undefined : b.start}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case "code":
      return <CodeBlock key={key} info={b.info} text={b.text} />;
    case "quote":
      return <blockquote key={key}>{b.children.map((c, j) => block(c, j, o, false))}</blockquote>;
    case "table":
      return (
        <div key={key} className="table-wrap md-table" tabIndex={0} role="region" aria-label="Table">
          <table className="table">
            <thead>
              <tr>
                {b.head.map((cell, i) => (
                  <th key={i} className={alignClass(b.align[i])}>
                    {inlines(cell, o)}
                  </th>
                ))}
              </tr>
            </thead>
            {b.rows.length ? (
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, i) => (
                      <td key={i} className={alignClass(b.align[i])}>
                        {inlines(cell, o)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
        </div>
      );
    case "hr":
      return <hr key={key} />;
  }
}

function alignClass(align: Align | undefined): string | undefined {
  return align ? ALIGN[align] : undefined;
}

/** `display`: a heading or the serif lead, whose ids and numbers leave the serif (DisplayText). */
function inlines(nodes: Inline[], o: RenderOptions, display = false): ReactNode[] {
  return nodes.map((n, i) => inline(n, i, o, display));
}

function inline(n: Inline, key: number, o: RenderOptions, display: boolean): ReactNode {
  switch (n.type) {
    case "text": {
      const custom = o.renderText?.(n.value, n.offset);
      if (custom !== undefined) return <Keyed key={key}>{custom}</Keyed>;
      return display && /\p{N}/u.test(n.value) ? <DisplayText key={key} text={n.value} /> : n.value;
    }
    case "em":
      return <em key={key}>{inlines(n.children, o, display)}</em>;
    case "strong":
      return <strong key={key}>{inlines(n.children, o, display)}</strong>;
    case "del":
      return <del key={key}>{inlines(n.children, o, display)}</del>;
    case "code":
      return <code key={key}>{n.value}</code>;
    case "break":
      return <br key={key} />;
    case "mention":
      return (
        <span key={key} className={n.ref.kind === "agent" ? "mention-chip mention-agent" : "mention-chip mention-user"}>
          {n.value}
        </span>
      );
    case "link": {
      const children = inlines(n.children, o, display);
      const custom = o.renderLink?.(n, children);
      if (custom !== undefined) return <Keyed key={key}>{custom}</Keyed>;
      if (n.citation) return <CiteChip key={key} citation={n.citation} onCitation={o.onCitation} />;
      // a link that shows its own address prints no second one (print.css)
      const only = n.children.length === 1 ? n.children[0] : undefined;
      const bare = only?.type === "text" && /^https?:/i.test(only.value);
      return link(n.href, n.scope, children, key, bare);
    }
    case "image": {
      const custom = o.renderImage?.(n);
      if (custom !== undefined) return <Keyed key={key}>{custom}</Keyed>;
      // images never load: a link reading the alt text (or the URL)
      const label = n.alt || n.href;
      const safe = safeHref(n.href);
      return safe ? link(safe.href, safe.scope, label, key, !n.alt) : label;
    }
  }
}

function link(href: string, scope: "external" | "app", children: ReactNode, key: number, bare = false): ReactNode {
  if (scope === "external") {
    return (
      <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow ugc" title={hostOf(href)} data-bare={bare ? "" : undefined}>
        {children}
      </a>
    );
  }
  if (href.startsWith("#")) {
    return (
      <a key={key} href={href}>
        {children}
      </a>
    );
  }
  return (
    <ScopedLink key={key} to={href}>
      {children}
    </ScopedLink>
  );
}

function Keyed({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** A fenced code block: the kit's pre.code, scrolling sideways in its box, the info string's first word as a
 * label and a copy button on hover and focus. */
function CodeBlock({ info, text }: { info: string; text: string }) {
  return (
    <div className="md-code">
      <pre className="code">
        <code>{text}</code>
      </pre>
      <div className="md-code-head">
        {info ? <span className="md-code-info">{info}</span> : null}
        <CopyButton text={text} className="md-code-copy" />
      </div>
    </div>
  );
}
