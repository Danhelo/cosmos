import { useMotionValueEvent, useScroll } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { links } from "@/lib/links";
import { cn } from "@/lib/utils";

const navLink =
  "pointer-events-auto inline-flex h-11 items-center rounded-full px-3 text-[15px] text-fg-2 " +
  "transition-colors duration-200 ease-out-soft hover:text-fg motion-reduce:transition-none";

/** Scroll this far in one direction before the bar reacts, so a trackpad's jitter does not flick it. */
const TRAVEL = 12;

/**
 * The top bar. Clear over the hero; further down it leaves while the page moves down, so it never
 * covers a figure, and returns on the way up on the page colour, which fades out below the bar.
 */
export function Nav() {
  const { scrollY } = useScroll();
  const [scrolled, setScrolled] = useState(false);
  const [away, setAway] = useState(false);
  // Where the current run of scrolling in one direction began.
  const turn = useRef({ y: 0, down: true });
  // The hero's height and the viewport's, measured on resize, never read while scrolling.
  const size = useRef({ hero: 0, view: 0 });
  // The last values set, so a scroll event that changes nothing sets nothing.
  const shown = useRef({ scrolled: false, away: false });

  useEffect(() => {
    const hero = document.getElementById("top");
    const measure = () => {
      size.current = { hero: hero?.offsetHeight ?? window.innerHeight, view: window.innerHeight };
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (hero) ro.observe(hero);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useMotionValueEvent(scrollY, "change", (y) => {
    const prev = scrollY.getPrevious() ?? y;
    const down = y > prev;
    if (down !== turn.current.down) turn.current = { y: prev, down };
    // Over the hero the bar stays clear, so it never lies as a band across the sky; the backing comes in
    // once the hero's words have faded (Hero.tsx FADE), before any story line reaches the bar.
    const nextScrolled = y > size.current.hero * 0.62;
    let nextAway = shown.current.away;
    if (y < size.current.view * 0.5) nextAway = false;
    else if (Math.abs(y - turn.current.y) > TRAVEL) nextAway = down;
    if (nextScrolled !== shown.current.scrolled) {
      shown.current.scrolled = nextScrolled;
      setScrolled(nextScrolled);
    }
    if (nextAway !== shown.current.away) {
      shown.current.away = nextAway;
      setAway(nextAway);
    }
  });

  return (
    <header
      className={cn(
        "pointer-events-none fixed inset-x-0 top-0 z-50",
        "transition-[translate,opacity] duration-300 ease-out-soft motion-reduce:transition-none",
        "focus-within:translate-y-0 focus-within:opacity-100",
        away ? "-translate-y-full opacity-0" : "translate-y-0 opacity-100",
      )}
    >
      <div
        aria-hidden="true"
        className={cn(
          // Solid under the 64px row, then a short fade that ends where the phone's copy begins (80px), so
          // nothing reads through the bar and the bar never veils a headline.
          "absolute inset-x-0 top-0 h-20 bg-linear-to-b from-bg from-80% to-transparent",
          "transition-opacity duration-300 ease-out-soft motion-reduce:transition-none",
          scrolled ? "opacity-100" : "opacity-0",
        )}
      />
      <nav aria-label="Main" className="relative mx-auto flex h-16 w-full max-w-[1120px] items-center justify-between px-6">
        <a
          href="#top"
          className="pointer-events-auto -ml-2 inline-flex h-11 items-center rounded-full px-2 font-serif text-[22px] leading-none tracking-[-0.01em] text-fg"
        >
          Rover
        </a>
        <div className="-mr-3 flex items-center gap-1">
          {/* The two projects sit side by side as the same quiet outlined pill. */}
          <a href={links.rover} className={cn(navLink, "group px-1")}>
            <span className="rounded-full border border-line-strong px-3 py-1.5 transition-colors duration-200 group-hover:border-fg-2/60">
              Rover
            </span>
          </a>
          {/* cosmos appears only on buttons and in its own ending: here, a quiet outlined pill. */}
          <a href={links.cosmos} className={cn(navLink, "group px-1")}>
            <span className="rounded-full border border-line-strong px-3 py-1.5 transition-colors duration-200 group-hover:border-fg-2/60">
              Cosmos
            </span>
          </a>
        </div>
      </nav>
    </header>
  );
}
