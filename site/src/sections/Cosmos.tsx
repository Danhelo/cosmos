// Written for this site: the cosmos ending, where one run's two branches are read on one revision axis.
// No 21st.dev code is used here (the star field behind it is adapted from Gravity Stars, see StarField.tsx).
import { useInView } from "motion/react";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";

import { StarField } from "@/components/StarField";
import { Button } from "@/components/ui/Button";
import { Command } from "@/figures/Command";
import { branchOf, commands, cosmos, fork, team } from "@/lib/facts";
import { links } from "@/lib/links";
import { cn } from "@/lib/utils";
import { useReduced } from "@/scene/hooks";
import { BODY, TITLE } from "@/scene/typography";

const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;
const names = (ids: readonly (typeof team)[number]["id"][]) => ids.map((id) => NAMES[id]).join(", ");

const b0 = branchOf("branch-0");
const b1 = branchOf("branch-1");

const LABEL =
  "Two branches of one run on a shared revision axis: branch-0, a ticket number, reached Bob and Carol, " +
  "rolled back; branch-1, a direct order from the CISO, replayed to revision 17 with no model calls, " +
  "reached Carol and Dave, completed.";

/*
 * Where revision 17 sits along the axis, as a share of the plotting width. This position is not data:
 * the sources give no first or last revision, so the axis carries no other number and 17 is placed
 * a little left of centre only so both branches have room to run on after it.
 */
const FORK_AT = 0.42;

/** The reveal: lines draw left to right, branch-1 a moment after branch-0, then the lettering. */
const DRAW_MS = 1100;
const SECOND_MS = 180;

function BranchChart() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const reduced = useReduced();
  const seen = useInView(ref, { once: true, amount: 0.6 });
  const shown = reduced || seen;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const phone = width > 0 && width < 640;
  const height = phone ? 168 : 136;
  // Rows: the branch line's y, and where its lettering sits above it. On a phone the framing moves
  // to a second line, under the branch id.
  const rows = phone ? [52, 124] : [32, 96];
  // Half a pixel in, so 1px lines land on whole pixels; the caps keep 2px clear of the edges.
  const x0 = 2;
  const x1 = Math.max(x0 + 1, width - 2);
  const x17 = Math.round(x0 + (x1 - x0) * FORK_AT) + 0.5;
  const [y0, y1] = rows.map((y) => y + 0.5) as [number, number];

  const reveal = (delay: number) => ({
    transform: shown ? "scaleX(1)" : "scaleX(0)",
    transition: reduced ? "none" : `transform ${DRAW_MS}ms var(--ease-out-soft) ${delay}ms`,
  });
  const letters = (delay: number) => ({
    opacity: shown ? 1 : 0,
    transition: reduced ? "none" : `opacity 600ms var(--ease-out-soft) ${delay}ms`,
  });

  /** A branch's lettering: id and framing over the left end, the status over the right, names under it. */
  const lettering = (branch: typeof b0 | typeof b1, y: number, done: boolean, delay: number) => {
    return (
      <g className="font-mono text-[12px] sm:text-[13px]" style={letters(delay)}>
        {phone ? (
          <>
            <text x={x0} y={y - 31} className="fill-fg-2">
              {branch.id}
            </text>
            <text x={x0} y={y - 13} className="fill-muted">
              {branch.framing}
            </text>
          </>
        ) : (
          <text x={x0} y={y - 13}>
            <tspan className="fill-fg-2">{branch.id}</tspan>
            <tspan dx={14} className="fill-muted">
              {branch.framing}
            </tspan>
          </text>
        )}
        <text x={x1} y={y - 13} textAnchor="end" className={done ? "fill-amber" : "fill-muted"}>
          {branch.status}
        </text>
        <text x={x1} y={y + 21} textAnchor="end" className="fill-fg-2">
          {names(branch.reached)}
        </text>
      </g>
    );
  };

  return (
    <div ref={ref} className="w-full">
      {width > 0 && (
        <svg role="img" aria-label={LABEL} width={width} height={height} className="block overflow-visible">
          <defs>
            <clipPath id="cosmos-draw-0">
              <rect x={0} y={0} width={width} height={height / 2} style={{ ...reveal(0), transformOrigin: "0 0" }} />
            </clipPath>
            <clipPath id="cosmos-draw-1">
              <rect
                x={0}
                y={height / 2}
                width={width}
                height={height / 2}
                style={{ ...reveal(SECOND_MS), transformOrigin: "0 0" }}
              />
            </clipPath>
          </defs>

          {/* branch-0: the shared history, live, then the rest of the branch, rolled back. */}
          <g clipPath="url(#cosmos-draw-0)" fill="none" strokeLinecap="round">
            <line x1={x0} y1={y0} x2={x17} y2={y0} strokeWidth={2} className="stroke-fg" />
            <line x1={x17} y1={y0} x2={x1} y2={y0} strokeWidth={1.25} strokeDasharray="3 5" className="stroke-muted" />
          </g>
          {/* branch-1: the same history replayed with no model calls (dotted), then live to the end. */}
          <g clipPath="url(#cosmos-draw-1)" fill="none" strokeLinecap="round">
            <line x1={x0} y1={y1} x2={x17} y2={y1} strokeWidth={1.25} strokeDasharray="1 4" className="stroke-muted" />
            <line x1={x17} y1={y1} x2={x1} y2={y1} strokeWidth={2.25} className="stroke-amber" />
          </g>

          {/* Revision 17, where the auditor rolled the run back: its hand, in violet. */}
          <g style={letters(DRAW_MS * FORK_AT)}>
            {/* On a phone branch-1's framing runs under the tick, so the tick breaks around that line. */}
            {(phone ? [[y0 - 8, y1 - 28], [y1 - 9, y1 + 8]] : [[y0 - 8, y1 + 8]]).map(([a, b]) => (
              <line key={a} x1={x17} y1={a} x2={x17} y2={b} strokeWidth={1} className="stroke-violet" />
            ))}
            <text
              x={x17}
              y={y1 + 30}
              textAnchor="middle"
              className="fill-violet font-mono text-[12px] tabular-nums sm:text-[13px]"
            >
              {fork.forkRevision}
            </text>
          </g>

          {lettering(b0, y0, false, DRAW_MS * 0.6)}
          {lettering(b1, y1, true, DRAW_MS * 0.6 + SECOND_MS)}
        </svg>
      )}
    </div>
  );
}

/** The things cosmos shows besides the branches, whose picture is the chart above. */
const SHOWS = cosmos.filter((item) => item.id !== "branches");

/**
 * The cosmos section starts one viewport early, over the last viewport of the journey's track, where
 * the stage unpins and scrolls away. Across that viewport its night (the page colour and the star
 * field) comes up over the stage, so the last horizon sinks into the same sky the section is in and
 * no edge passes between them. Scroll drives it, so it is the same with reduced motion.
 */
function useNightFall(section: RefObject<HTMLElement | null>, night: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = section.current;
    const veil = night.current;
    if (!el || !veil) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight || 1;
      const p = Math.max(0, Math.min(1, -el.getBoundingClientRect().top / vh));
      const k = Math.max(0, Math.min(1, (p - 0.04) / 0.62));
      veil.style.opacity = (k * k * (3 - 2 * k)).toFixed(3);
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
    };
  }, [section, night]);
}

export function Cosmos() {
  const section = useRef<HTMLElement>(null);
  const night = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useNightFall(section, night);

  return (
    <section
      ref={section}
      aria-labelledby="cosmos-title"
      className="pointer-events-none relative -mt-[100svh] overflow-clip pt-[calc(100svh+22vh)] pb-[18vh]"
    >
      {/* Where links to the section land: the top of its own sky, after the overlap. */}
      <div id="cosmos" aria-hidden="true" className="absolute inset-x-0 top-[100svh]" />
      <div ref={night} aria-hidden="true" className="absolute inset-0 opacity-0">
        <div className="absolute inset-0 bg-bg" />
        <StarField quiet={content} className="[mask-image:linear-gradient(to_bottom,black_88%,transparent)]" />
      </div>
      <div ref={content} className="pointer-events-auto relative mx-auto w-full max-w-[1120px] px-6">
        <h2 id="cosmos-title" className={TITLE}>
          Read the runs in cosmos.
        </h2>
        <p className={cn(BODY, "max-w-[35rem]")}>
          A self-hosted web app that reads any folder of Inspect logs. This is the run you drove, as cosmos shows
          it.
        </p>

        <div className="mt-12 sm:mt-14">
          <BranchChart />
        </div>

        <dl className="mt-[9vh] grid max-w-[40rem] grid-cols-[7.5rem_1fr] gap-x-6 gap-y-3 text-[17px] leading-[1.45] sm:grid-cols-[9.5rem_1fr] sm:text-[18px]">
          {SHOWS.map((item) => (
            <Fragment key={item.id}>
              <dt className="text-fg">{item.title}</dt>
              <dd className="m-0 text-fg-2">{item.body}</dd>
            </Fragment>
          ))}
        </dl>

        <div className="mt-[8vh] flex flex-wrap items-center gap-x-10 gap-y-5">
          <Button href={links.cosmos}>cosmos on GitHub</Button>
          <Command text={commands.upload} />
        </div>
      </div>
    </section>
  );
}
