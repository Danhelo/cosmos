import type { Message } from "../api";
import { legendFor } from "../lib/authors";

export function AuthorLegend({ messages }: { messages: (Pick<Message, "author"> & Partial<Pick<Message, "rewrites">>)[] }) {
  const rows = legendFor(messages);
  return (
    <ul className="legend" aria-label="Author colours">
      {rows.map((row) => (
        <li key={row.tone} title={row.description}>
          <span className={`swatch author-${row.tone}`} aria-hidden="true" />
          <span>{row.label}</span>
          {messages.length ? <span className="muted small push">{row.count}</span> : null}
        </li>
      ))}
    </ul>
  );
}
