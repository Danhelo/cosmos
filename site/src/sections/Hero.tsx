import { useMotionValueEvent, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { HORIZON_REST, HorizonShader } from "@/components/HorizonShader";
import { Button } from "@/components/ui/Button";
import { links } from "@/lib/links";

// How far the shader's camera has lifted when the hero has fully left the viewport.
const PROGRESS_AT_EXIT = 0.6;
/** Clear sky kept between the action row and the highest point of the first ridge, in CSS pixels. */
const CLEAR_SKY = 64;
/** How far the first ridge can rise above the horizon, as a share of the hero's height. */
const RIDGE_RISE = 0.02;
const HORIZON_MIN = 0.1;
/** Each line of the hero rises into place once, on load. */
const RISE = "animate-rise motion-reduce:animate-none";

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

export function Hero() {
  const ref = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [horizon, setHorizon] = useState(HORIZON_REST);

  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });

  // The shader reads this value itself, so scrolling renders nothing here.
  const progress = useTransform(scrollYProgress, (v) =>
    reduce ? 0 : Math.min(1, Math.max(0, v)) * PROGRESS_AT_EXIT,
  );

  // The words leave a little ahead of the sky. Written straight to the element, so scrolling renders nothing.
  useMotionValueEvent(scrollYProgress, "change", (v) => {
    const content = contentRef.current;
    if (!content || reduce) return;
    content.style.opacity = Math.max(0, 1 - v / 0.55).toFixed(3);
    content.style.translate = `0 ${(-64 * v).toFixed(1)}px`;
  });
  useEffect(() => {
    if (!reduce) return;
    contentRef.current?.style.removeProperty("opacity");
    contentRef.current?.style.removeProperty("translate");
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
      const room = 1 - (bottomWithin(actions, section) + CLEAR_SKY) / height - RIDGE_RISE;
      const next = Math.round(Math.min(HORIZON_REST, Math.max(HORIZON_MIN, room)) * 1000) / 1000;
      setHorizon((prev) => (prev === next ? prev : next));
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
      aria-labelledby="hero-title"
      className="relative isolate flex h-svh min-h-[640px] w-full flex-col overflow-hidden bg-bg"
    >
      <HorizonShader progress={progress} horizon={horizon} className="-z-20" />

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
          className={`${RISE} mt-4 max-w-[34ch] text-[19px] leading-[1.45] text-balance text-fg [animation-delay:180ms] sm:mt-[clamp(18px,2.4vw,34px)] sm:text-[20px]`}
        >
          An automated auditor for multi-agent evaluations.
        </p>
        <div
          ref={actionsRef}
          className={`${RISE} mt-8 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 [animation-delay:300ms]`}
        >
          <Button href="#team">See how it works</Button>
          <a
            href={links.cosmos}
            className="inline-flex h-12 items-center rounded-full px-5 text-[16px] text-fg-2 transition-colors duration-200 ease-out-soft hover:text-fg motion-reduce:transition-none"
          >
            cosmos
          </a>
        </div>
      </div>
    </section>
  );
}
