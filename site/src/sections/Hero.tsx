import { ArrowDown } from "lucide-react";
import { useMotionValueEvent, useReducedMotion, useScroll } from "motion/react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { links } from "@/lib/links";
import { Button } from "@/components/ui/Button";
import { HORIZON_REST, sky } from "@/scene/skyState";

/** Clear sky kept between the action row and the highest point of the first ridge, in CSS pixels. */
const CLEAR_SKY = 64;
/** How far the first ridge can rise above the horizon, as a share of the hero's height. */
const RIDGE_RISE = 0.02;
const HORIZON_MIN = 0.1;
/** Each line of the hero rises into place once, on load. */
const RISE = "animate-rise motion-reduce:animate-none";
/** The words fade over this share of the hero's scroll. */
const FADE = [0.3, 0.72] as const;
/** The nav's height, and how far below it a line of the hero starts to dissolve (CSS px, from the line's middle). */
const NAV_H = 64;
const NAV_FADE = 72;

/** The distance from the top of `ancestor` to the bottom of `el`, ignoring transforms. */
function bottomWithin(el: HTMLElement, ancestor: HTMLElement) {
  let y = el.offsetHeight;
  let node: HTMLElement | null = el;
  while (node && node !== ancestor) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return y;
}

/**
 * The hero: the name, one line and one button over the page's one sky (HorizonShader, mounted in
 * App.tsx). It has no canvas and no background of its own; it tells the sky where its horizon rests
 * (below the words at every window size) and its geometry, and the sky and the stage do the rest.
 */
export function Hero() {
  const ref = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start start", "end start"],
  });

  // The words scroll away with the page, faster than the horizon climbs after them, so a ridge never
  // crosses a line that can still be read. They hold whole for the first 30% of the hero, then fade; by the
  // time the stage takes over (story.ts TAKEOVER, hero progress 0.6) they have left the top of the screen,
  // and the camps light and the first story line comes in (PROBLEM_IN). Written straight to the element:
  // scrolling renders nothing.
  useMotionValueEvent(scrollYProgress, "change", (v) => {
    const content = contentRef.current;
    if (!content) return;
    // Under reduced motion the words keep their full strength and only the dissolve under the bar applies.
    if (!reduce) {
      const t = Math.min(1, Math.max(0, (v - FADE[0]) / (FADE[1] - FADE[0])));
      content.style.opacity = (1 - t * t * (3 - 2 * t)).toFixed(3);
    }
    // Each line also dissolves as it nears the bar, so no word ever passes under the nav's lettering.
    for (const line of Array.from(content.children) as HTMLElement[]) {
      const r = line.getBoundingClientRect();
      const u = Math.min(
        1,
        Math.max(0, (r.top + r.height / 2 - NAV_H) / NAV_FADE),
      );
      line.style.opacity = (u * u * (3 - 2 * u)).toFixed(3);
    }
  });
  useEffect(() => {
    if (reduce) contentRef.current?.style.removeProperty("opacity");
  }, [reduce]);

  // The ground starts below the words at every window size: the horizon follows the action row.
  useLayoutEffect(() => {
    const section = ref.current;
    const content = contentRef.current;
    const actions = actionsRef.current;
    if (!section || !content || !actions) return;
    const measure = () => {
      const height = section.offsetHeight;
      if (height <= 0) return;
      const room =
        1 - (bottomWithin(actions, section) + CLEAR_SKY) / height - RIDGE_RISE;
      sky.hero = {
        top: section.getBoundingClientRect().top + window.scrollY,
        height,
        h0:
          Math.round(
            Math.min(HORIZON_REST, Math.max(HORIZON_MIN, room)) * 1000,
          ) / 1000,
      };
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(section);
    ro.observe(content);
    return () => ro.disconnect();
  }, []);

  return (
    <section
      ref={ref}
      id="top"
      // Focus coming back to the hero (Shift+Tab to "See how it works") brings the whole hero back, words and all.
      onFocusCapture={() => {
        if (window.scrollY > 0)
          window.scrollTo({ top: 0, behavior: "instant" });
      }}
      aria-labelledby="hero-title"
      className="relative isolate flex h-svh min-h-[640px] w-full flex-col overflow-x-clip"
    >
      <div
        ref={contentRef}
        className="mx-auto flex w-full max-w-[1120px] flex-1 flex-col items-center justify-center px-6 pt-16 pb-[26svh] text-center sm:pb-[34svh]"
      >
        <h1
          id="hero-title"
          className={`${RISE} font-serif text-[clamp(96px,18vw,280px)] leading-[0.85] font-normal tracking-[-0.03em] text-fg [animation-delay:50ms]`}
        >
          Rover
        </h1>
        <p
          className={`${RISE} mt-4 max-w-[30ch] text-[21px] leading-[1.3] tracking-[-0.01em] text-balance text-fg [animation-delay:180ms] sm:mt-[clamp(18px,2.4vw,34px)] sm:text-[clamp(22px,2vw,26px)]`}
        >
          Automated auditing for multi-agent systems.
        </p>
        <p
          className={`${RISE} mt-3 max-w-[40ch] text-[16px] leading-[1.5] text-balance text-fg-2 [animation-delay:260ms] sm:mt-4 sm:text-[17px]`}
        >
          Give Rover a <span className="whitespace-nowrap">multi-agent</span>{" "}
          eval, or just a question. It takes part in the runs, tests how the
          agents respond to one another, and hands back evidence you can check.
        </p>
        <div
          ref={actionsRef}
          className={`${RISE} mt-8 flex flex-col items-center gap-y-3 [animation-delay:360ms]`}
        >
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-2">
            <Button href={links.rover}>Rover</Button>
            <Button href={links.cosmos} variant="secondary">
              Cosmos
            </Button>
          </div>
          <a
            href="#problem"
            className="group inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-[15px] leading-none text-fg-2 transition-colors duration-200 ease-out-soft hover:text-fg motion-reduce:transition-none"
          >
            See how it works
            <ArrowDown
              aria-hidden="true"
              className="size-4 transition-transform duration-200 ease-out-soft group-hover:translate-y-0.5 motion-reduce:transition-none"
            />
          </a>
        </div>
      </div>
    </section>
  );
}
