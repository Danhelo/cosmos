import type { ReactNode } from "react";
import { cx } from "./cx";

/** Who wrote a message: an agent itself, the auditor writing as an agent, the auditor, or the harness. */
export type AuthorTone = "agent" | "as" | "auditor" | "harness";

export type IdentityChipProps =
  | { kind: "author"; tone: AuthorTone; title?: string; children: ReactNode; className?: string }
  | { kind: "agent"; name: string; /** 1..6: the agent's hue in roster order. */ hue?: number; title?: string; className?: string }
  | { kind: "rev"; revision: number; className?: string }
  | { kind: "code"; children: ReactNode; title?: string; className?: string }
  | { kind: "kbd"; children: ReactNode; className?: string };

// today's author classes (lib/authors.ts tones)
const AUTHOR_CLASS: Record<AuthorTone, string> = { agent: "author-neutral", as: "author-amber", auditor: "author-violet", harness: "author-muted" };

/** A square chip that names something: an author, an agent, an Orbit revision, a slug or a key. */
export function IdentityChip(props: IdentityChipProps) {
  switch (props.kind) {
    case "author":
      return (
        <span className={cx("author", AUTHOR_CLASS[props.tone], "chip-identity", `chip-author-${props.tone}`, props.className)} title={props.title}>
          {props.children}
        </span>
      );
    case "agent":
      return (
        <span className={cx("author", "author-neutral", "chip-identity", "chip-agent", props.hue ? `agent-hue-${((props.hue - 1) % 6) + 1}` : null, props.className)} title={props.title ?? props.name}>
          <span className="chip-agent-dot" aria-hidden="true">
            {props.name.trim().charAt(0).toUpperCase()}
          </span>
          {props.name}
        </span>
      );
    case "rev":
      return (
        <span className={cx("rev", "chip-identity", "chip-rev", props.className)} title={`Orbit revision ${props.revision}`}>
          r{props.revision}
        </span>
      );
    case "code":
      return (
        <code className={cx("mono", "chip-identity", "chip-code", props.className)} title={props.title}>
          {props.children}
        </code>
      );
    case "kbd":
      return <kbd className={props.className}>{props.children}</kbd>;
  }
}
