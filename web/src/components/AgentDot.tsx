import type { AgentMark } from "../lib/authors";

/** An agent's mark as a dot: its hue (the kit's `.chip-agent-dot`, `--agent-1..6` in roster order) and the
 * character that tells it from the roster's other agents (lib/authors.ts `rosterMarks`); nothing without a mark
 * (a one-agent sample, a name outside the roster). Decoration: the name beside it says who it is. */
export function AgentDot({ mark }: { mark: AgentMark | null | undefined }) {
  if (!mark) return null;
  return (
    <span className={`chip-agent-dot agent-hue-${mark.hue}`} aria-hidden="true">
      {mark.initial}
    </span>
  );
}
