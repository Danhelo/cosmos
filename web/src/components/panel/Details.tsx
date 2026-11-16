// The side panel's Details tab (docs/specs/14 §2.7): the page's sections, each a disclosure, and `Facts` for the
// label and value lists most of them hold.
import type { ReactNode } from "react";
import type { DetailsSection } from "../../lib/sidePanel";
import { DisclosureIcon } from "../ui";

/** The page's sections in order, each a `details.side-block` (open unless the section says otherwise) whose id
 * is the section's, so `openPanel("details", id)` finds it. */
export function Details({ sections }: { sections: DetailsSection[] }) {
  return (
    <div className="side-blocks">
      {sections.map((s) => (
        <details key={s.id} id={s.id} className="side-block" open={s.open !== false}>
          <summary>
            <DisclosureIcon />
            {s.title}
          </summary>
          <div className="side-block-body">{s.body}</div>
        </details>
      ))}
    </div>
  );
}

/** A `dl.facts` from `[label, value]` pairs. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
