/*
 * The night star field, inside the journey's pinned box (Journey.tsx), moved from sections/Cosmos.tsx.
 *
 * CosmosNight: the star field, mounted in the sticky box between the stage and the copy. It sits under the
 * stage's overlay (so the runs' lines draw over the stars) and over the one sky. Its opacity is
 * skyState.fade, the same value the sky goes to the page colour by and the ground goes clear by, so two
 * night skies never draw at full strength. There is no mask and no fade band: when the box unpins, its
 * field meets the StarField behind Start and cosmos (App.tsx), the same component at the same density on
 * the same page-coloured sky. Both are bare points with no background, so they meet with no line. The
 * stars thin out behind the example's copy, which holds through the night.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { StarField } from "@/components/StarField";
import { sky } from "@/scene/skyState";
import { onFrame } from "@/scene/store";

export function CosmosNight() {
  const ref = useRef<HTMLDivElement>(null);
  const quiet = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);

  // The example's copy: the stars thin out behind it. Set before the star field reads it (its passive effect).
  useLayoutEffect(() => {
    quiet.current = document.getElementById("example-title")?.closest("article") ?? null;
  }, []);

  useEffect(
    () =>
      onFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.style.opacity = sky.fade.toFixed(3);
        const next = sky.fade > 0.001;
        setShown((prev) => (prev === next ? prev : next));
      }),
    [],
  );
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10"
      style={{ opacity: 0 }}
    >
      <StarField active={shown} quiet={quiet} />
    </div>
  );
}
