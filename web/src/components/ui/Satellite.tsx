import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveSlot } from "../../lib/live";
import { cx } from "./cx";

export type SatelliteState = "working" | "idle" | "away" | "done";

/**
 * What a satellite shows after `prev` (the state it last rendered, none on mount) becomes `next`: it lands
 * (M13) only when it rendered `working` and receives `done`; every other change is at once.
 */
export function satellitePhase(prev: SatelliteState | undefined, next: SatelliteState): SatelliteState | "landing" {
  return prev === "working" && next === "done" ? "landing" : next;
}

/** A computed duration token in milliseconds (0 under reduced motion, where the tokens are 0ms). */
function duration(el: Element | null, token: string): number {
  const value = el ? getComputedStyle(el).getPropertyValue(token).trim() : "";
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  return value.endsWith("ms") ? n : n * 1000;
}

/**
 * A ring around a project agent's avatar (spec 19 §2.2.6): `working` an aurora path whose dot turns while it
 * holds the live slot (M12), `idle` a still ring and dot, `away` a dashed ring, `done` the avatar alone. A
 * satellite that rendered `working` and receives `done` lands first (M13). The state is in the text beside it,
 * so the satellite is decorative. `avatarSize`: 20 beside a line of text, 28 in a list row, 40 on a card or
 * page; the box is the avatar plus 12px.
 */
export function Satellite({ state, avatarSize, children, className }: { state: SatelliteState; avatarSize: 20 | 28 | 40; /** The avatar. */ children: ReactNode; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(state);
  const [phase, setPhase] = useState<SatelliteState | "landing">(() => satellitePhase(undefined, state));
  if (seen !== state) {
    setSeen(state);
    setPhase(satellitePhase(seen, state));
  }
  useEffect(() => {
    if (phase !== "landing") return;
    const timer = window.setTimeout(() => setPhase("done"), duration(ref.current, "--dur-600"));
    return () => window.clearTimeout(timer);
  }, [phase]);
  const live = useLiveSlot("satellite", phase === "working");
  return (
    <span ref={ref} className={cx("satellite", className)} data-state={phase} data-size={avatarSize} data-live={live && phase === "working" ? "on" : undefined} aria-hidden="true">
      <span className="satellite-ring" />
      <span className="satellite-flare" />
      <span className="satellite-orbit">
        <i className="satellite-dot" />
      </span>
      {children}
    </span>
  );
}
