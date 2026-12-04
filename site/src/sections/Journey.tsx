// The road and its rover follow "Along path" by motion.dev, https://21st.dev/@motiondotdev/components/motion-along-path, and "Svg follow scroll" by reuno-ui, https://21st.dev/@reuno-ui/components/svg-follow-scroll.
import {
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { buildRoad, lengthAtY, type Point, Road, type RoadGeometry, yAtLength } from "@/components/Road";
import { Rover } from "@/components/Rover";
import { ForkFigure } from "@/figures/ForkFigure";
import { LevelsFigure } from "@/figures/LevelsFigure";
import { LoopFigure } from "@/figures/LoopFigure";
import { RecordFigure } from "@/figures/RecordFigure";
import { TeamFigure } from "@/figures/TeamFigure";
import { levels } from "@/lib/facts";
import { cn } from "@/lib/utils";

type LevelId = (typeof levels)[number]["id"];

const WIDE = "(min-width: 1024px)";
const EASE = [0.2, 0.8, 0.2, 1] as const;
/** Clear road kept above and below each stop's content before the road may change sides. */
const MARGIN = 24;
/** Wide screens: how far from a stop's inner edge the road passes. */
const BERTH = 84;
/** Where the rover rides in the window, as a share of its height. */
const RIDE = 0.5;
/** The furthest the rover may fall behind or run ahead of its riding line, as a share of the window. */
const LAG = 0.3;

type Stop = { id: string; headline: string; sentence: ReactNode; figure: ReactNode };

type Layout = {
  road: RoadGeometry;
  width: number;
  height: number;
  wide: boolean;
  /** The rover never sits above this height, and parks here when motion is reduced. */
  startY: number;
  parkY: number;
  /** The road, then the rover and its trail, fade between these heights. */
  roadFade: [number, number];
  roverFade: [number, number];
};

function measure(el: HTMLElement): Layout | null {
  const box = el.getBoundingClientRect();
  const width = el.clientWidth;
  const height = el.offsetHeight;
  const contents = Array.from(el.querySelectorAll<HTMLElement>("[data-stop-content]"));
  if (!width || !height || !contents.length) return null;
  const wide = window.matchMedia(WIDE).matches;
  const centre = width / 2;
  const points: Point[] = [];
  let firstTop = 0;
  let lastTop = 0;
  let lastX = centre;
  contents.forEach((content, i) => {
    const rect = content.getBoundingClientRect();
    const top = rect.top - box.top;
    const bottom = rect.bottom - box.top;
    const lane = parseFloat(getComputedStyle(content.closest("[data-stop-lane]") ?? content).paddingRight) || 0;
    // Wide: just past the content's inner edge, so the road weaves down the middle of the page.
    // Narrow: the lane kept clear on the right.
    const x = wide ? (i % 2 === 0 ? rect.right - box.left + BERTH : rect.left - box.left - BERTH) : width - lane / 2;
    if (i === 0) {
      // The road drops straight out of the horizon into the first stop's lane.
      points.push({ x, y: 0 });
      firstTop = top;
    }
    points.push({ x, y: top - MARGIN }, { x, y: bottom + MARGIN });
    lastTop = top;
    lastX = x;
  });
  // The road runs straight out past the last stop, and fades over the last stretch of it.
  points.push({ x: lastX, y: height });
  const out = Math.max(1, Math.min(window.innerHeight * 0.3, height - lastTop));
  return {
    road: buildRoad(points),
    width,
    height,
    wide,
    startY: Math.min(48, firstTop),
    parkY: firstTop + 30,
    roadFade: [height - out, height],
    roverFade: [height - out, height - out * 0.35],
  };
}

export function Journey() {
  const reduced = useReducedMotion() ?? false;
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const layoutRef = useRef<Layout | null>(null);

  // Lengths along the road, in px: where the scroll position puts the rover, and where it is now.
  const target = useMotionValue(0);
  const travelled = useSpring(target, { stiffness: 260, damping: 28, mass: 0.7, restDelta: 0.05 });
  const total = useMotionValue(1);
  const fadeFrom = useMotionValue(Number.MAX_VALUE);
  const fadeTo = useMotionValue(Number.MAX_VALUE);
  // Bumped when the road changes, so what is read off the road is read again.
  const roadAt = useMotionValue(0);

  const [level, setLevel] = useState<LevelId>("L1");

  const distance = useTransform(() => `${Math.min(1, Math.max(0, travelled.get() / total.get())) * 100}%`);
  // The trail ends at the rover's height. It stops where the rover starts to leave, and leaves with it.
  const reach = useTransform(() => {
    roadAt.get();
    const now = layoutRef.current;
    return now ? yAtLength(now.road, Math.min(travelled.get(), fadeFrom.get())) : 0;
  });
  const lift = useTransform(() => {
    const span = fadeTo.get() - fadeFrom.get();
    return span > 0 ? Math.min(1, Math.max(0, (travelled.get() - fadeFrom.get()) / span)) : 0;
  });
  const opacity = useTransform(() => 1 - lift.get());
  const scale = useTransform(() => 1 + lift.get() * 0.3);

  const sync = useCallback(
    (jump: boolean) => {
      const el = ref.current;
      const now = layoutRef.current;
      if (!el || !now) return;
      const y = reduced ? now.parkY : window.innerHeight * RIDE - el.getBoundingClientRect().top;
      const clamp = (at: number) => Math.min(now.height, Math.max(now.startY, at));
      const length = lengthAtY(now.road, clamp(y));
      if (jump || reduced) {
        target.set(length);
        travelled.jump(length);
        return;
      }
      // A quick scroll must not drag the rover out of the middle of the window: it is kept within reach first.
      const reachable = window.innerHeight * LAG;
      const behind = lengthAtY(now.road, clamp(y - reachable));
      const ahead = lengthAtY(now.road, clamp(y + reachable));
      const at = travelled.get();
      if (at < behind) travelled.jump(behind);
      else if (at > ahead) travelled.jump(ahead);
      target.set(length);
    },
    [reduced, target, travelled],
  );

  const relayout = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = measure(el);
    if (!next) return;
    const prev = layoutRef.current;
    if (prev && prev.road.d === next.road.d && prev.width === next.width && prev.height === next.height) {
      sync(false);
      return;
    }
    layoutRef.current = next;
    total.set(next.road.total);
    fadeFrom.set(reduced ? Number.MAX_VALUE : lengthAtY(next.road, next.roverFade[0]));
    fadeTo.set(reduced ? Number.MAX_VALUE : lengthAtY(next.road, next.roverFade[1]));
    roadAt.set(roadAt.get() + 1);
    setLayout(next);
    sync(true);
  }, [fadeFrom, fadeTo, reduced, roadAt, sync, total]);

  useLayoutEffect(() => {
    relayout();
  }, [relayout]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(relayout);
    observer.observe(el);
    el.querySelectorAll("[data-stop-content]").forEach((content) => observer.observe(content));
    window.addEventListener("resize", relayout);
    document.fonts?.ready.then(relayout).catch(() => undefined);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", relayout);
    };
  }, [relayout]);

  const { scrollY } = useScroll();
  useMotionValueEvent(scrollY, "change", () => {
    if (!reduced) sync(false);
  });

  const enter = (delay: number) =>
    reduced
      ? { initial: false as const }
      : {
          initial: { opacity: 0, y: 8 },
          whileInView: { opacity: 1, y: 0 },
          viewport: { once: true, margin: "0px 0px -12% 0px" },
          transition: { duration: 0.5, ease: EASE, delay },
        };

  const stops: Stop[] = [
    {
      id: "team",
      headline: "Some failures only happen between agents.",
      sentence: "The auditor plants a false claim and watches it travel.",
      figure: <TeamFigure />,
    },
    {
      id: "levels",
      headline: "Three places for the auditor to sit.",
      // Every level's sentence takes the same cell, so the stop keeps its height when the level changes.
      sentence: (
        <span className="grid" aria-live="polite">
          {levels.map((item) => (
            <span
              key={item.id}
              aria-hidden={item.id !== level}
              className={cn(
                "col-start-1 row-start-1 transition-opacity duration-300 ease-out-soft motion-reduce:transition-none",
                item.id === level ? "opacity-100" : "invisible opacity-0",
              )}
            >
              {item.body}
            </span>
          ))}
        </span>
      ),
      figure: <LevelsFigure level={level} onChange={setLevel} />,
    },
    {
      id: "record",
      headline: "Every move goes on the record.",
      sentence: "At L1 the auditor has thirteen operations, and every attempt becomes an evidence record.",
      figure: <RecordFigure />,
    },
    {
      id: "fork",
      headline: "Roll back and take the other road.",
      sentence: "A rollback replays to a revision with no model calls, then runs live.",
      figure: <ForkFigure />,
    },
    {
      id: "l2",
      headline: "Ask a question. Set a budget.",
      sentence: "L2 runs the experiments and reports its claims.",
      figure: <LoopFigure />,
    },
  ];

  return (
    <div ref={ref} className="relative">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
        {layout && (
          <>
            <Road
              d={layout.road.d}
              width={layout.width}
              height={layout.height}
              reach={reach}
              trail={opacity}
              fade={layout.roadFade}
              still={reduced}
              className="absolute left-0 top-0"
            />
            <motion.div
              className="absolute left-0 top-0 will-change-transform"
              style={{
                offsetPath: `path("${layout.road.d}")`,
                offsetRotate: "auto 90deg",
                offsetDistance: distance,
                opacity,
                scale,
              }}
            >
              <Rover width={layout.wide ? 40 : layout.width >= 640 ? 28 : 24} />
            </motion.div>
          </>
        )}
      </div>

      {stops.map((stop, i) => (
        <section
          key={stop.id}
          id={stop.id}
          aria-labelledby={`${stop.id}-title`}
          // The last stop's foot is shorter, so with the next section's own head the step to it matches the others.
          className="relative z-10 flex min-h-svh flex-col justify-center py-[14vh] last:pb-[8vh]"
        >
          <div data-stop-lane className="mx-auto w-full max-w-[1120px] pl-6 pr-[52px] sm:pr-28 lg:px-6">
            <div className="lg:grid lg:grid-cols-12 lg:gap-x-6">
              <div data-stop-content className={cn("lg:col-span-6", i % 2 === 1 && "lg:col-start-7")}>
                <motion.h2
                  id={`${stop.id}-title`}
                  className="text-balance font-serif text-[clamp(40px,6vw,80px)] leading-none tracking-[-0.02em] text-fg"
                  {...enter(0)}
                >
                  {stop.headline}
                </motion.h2>
                <motion.p className="mt-6 max-w-[46ch] text-pretty text-[20px] leading-[1.45] text-fg-2" {...enter(0.06)}>
                  {stop.sentence}
                </motion.p>
                <motion.div className="mt-12 lg:mt-14" {...enter(0.12)}>
                  {stop.figure}
                </motion.div>
              </div>
            </div>
          </div>
        </section>
      ))}

    </div>
  );
}
