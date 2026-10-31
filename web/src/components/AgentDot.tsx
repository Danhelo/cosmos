/** An agent's hue as a dot with its initial (the kit's `.chip-agent-dot`, `--agent-1..6` in roster order); nothing
 * without a hue (a one-agent sample, a name outside the roster). Decoration: the name beside it says who it is. */
export function AgentDot({ name, hue }: { name: string; hue: number | null | undefined }) {
  if (!hue) return null;
  return (
    <span className={`chip-agent-dot agent-hue-${hue}`} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}
