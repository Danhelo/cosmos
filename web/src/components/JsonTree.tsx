import { useState } from "react";
import { jsonChildren, jsonSummary } from "../lib/panels";
import { DisclosureIcon } from "./ui";

const PAGE = 100;

/**
 * Any JSON value as a collapsible tree, all of it rendered as text (uploaded data is never markup).
 * Objects and arrays open one level by default; long ones show the first hundred entries at a time.
 */
export function JsonTree({ value, label, depth = 0, open = depth < 1 }: { value: unknown; label?: string; depth?: number; open?: boolean }) {
  const children = jsonChildren(value);
  const [shown, setShown] = useState(PAGE);
  if (children === null || !children.length) {
    return (
      <div className="json-leaf">
        {label !== undefined ? <span className="json-key">{label}: </span> : null}
        <span className={`json-value json-${value === null ? "null" : typeof value}`}>{jsonSummary(value)}</span>
      </div>
    );
  }
  return (
    <details className="json-node" open={open}>
      <summary>
        <DisclosureIcon />
        {label !== undefined ? <span className="json-key">{label}</span> : null} <span className="muted">{jsonSummary(value)}</span>
      </summary>
      <div className="json-children">
        {children.slice(0, shown).map(([key, child]) => (
          <JsonTree key={key} label={key} value={child} depth={depth + 1} />
        ))}
        {children.length > shown ? (
          <button type="button" className="link-button small" onClick={() => setShown((n) => n + PAGE)}>
            Show {Math.min(PAGE, children.length - shown)} more of {children.length - shown}
          </button>
        ) : null}
      </div>
    </details>
  );
}
