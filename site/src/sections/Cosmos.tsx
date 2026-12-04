// Written for this site: the cosmos ending, where one run's two branches are read on one revision axis.
// No 21st.dev code is used here (the star field behind it is adapted from Gravity Stars, see StarField.tsx).
import { type RefObject, useEffect, useRef, useState } from "react";

import { StarField } from "@/components/StarField";
import { Button } from "@/components/ui/Button";
import { Command } from "@/figures/Command";
import { branchOf, commands, cosmos, fork, team } from "@/lib/facts";
import { links } from "@/lib/links";
import { cn } from "@/lib/utils";
import { useReduced } from "@/scene/hooks";
import { BODY, FIGURE, TITLE } from "@/scene/typography";

const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;

const b0 = branchOf("branch-0");
const b1 = branchOf("branch-1");

/** A branch's outcome as one phrase at its line's end: "rolled back, reached Bob and Carol". */
const outcome = (branch: typeof b0 | typeof b1) =>
  `${branch.status}, reached ${branch.reached.map((id) => NAMES[id]).join(" and ")}`;

const LABEL =
  `Two branches of one run on a shared revision axis. branch-0, ${b0.framing}: ${outcome(b0)}. ` +
  `branch-1, ${b1.framing}: replayed to revision ${fork.forkRevision} with no model calls, then ${outcome(b1)}.`;

/*
 * Where revision 17 sits along the axis, as a share of the plotting width. This position is not data:
 * the sources give no first or last revision, so the axis carries no other number and 17 is placed
 * a little left of centre only so both branches have room to run on after it. The sky's last frame
 * folds the reader's run onto the same share (beats/sky.ts FOLD_AT).
 */
const FORK_AT = 0.42;

/* What cosmos shows besides the branches (whose picture is the chart), in facts.ts order. */
const SHOWS: Record<Exclude<(typeof cosmos)[number]["id"], "branches">, string> = {
  transcripts: "show who wrote every message.",
  interventions: "show each operation, applied or rejected.",
  studies: "put the claims first, recounted from the logs.",
  threads: "hold comments on a run, a sample or one message.",
};

/*
 * The chart draws in as it rises into view, scrubbed by the scroll (so scrolling back undraws it):
 * --p runs 0..1 while its top climbs from 92% to 42% of the viewport. Every part reads its own stretch
 * of --p in CSS. Under reduced motion --p is 1.
 */
const part = (from: number, to: number) => `clamp(0, calc((var(--p) - ${from}) / ${to - from}), 1)`;

function BranchChart() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const reduced = useReduced();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced) {
      el.style.setProperty("--p", "1");
      return;
    }
    let frame = 0;
    let last = -1;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight || 1;
      const p = Math.max(0, Math.min(1, (0.92 * vh - el.getBoundingClientRect().top) / (0.5 * vh)));
      const q = Math.round(p * 1000) / 1000;
      if (q !== last) el.style.setProperty("--p", String((last = q)));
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
  }, [reduced]);

  const phone = width > 0 && width < 640;
  // Rows: each branch's line, its id and framing above it, its outcome at its end. On a phone the
  // framing goes under the id and the outcome under the line.
  const rows = phone ? [56, 158] : [44, 140];
  const height = phone ? 196 : 176;
  const x0 = 2;
  const x1 = Math.max(x0 + 1, width - 2);
  // On a desktop each outcome sits on its line's own baseline, after the line's end.
  const room = phone ? 0 : 300;
  const xe = Math.max(x0 + 1, x1 - room);
  const x17 = Math.round(x0 + (xe - x0) * FORK_AT) + 0.5;
  const [y0, y1] = rows.map((y) => y + 0.5) as [number, number];

  const draw = (from: number, to: number) => ({
    transform: `scale(${part(from, to)}, 1)`,
    transformOrigin: `${x0}px 0`,
  });
  const fade = (from: number, to: number) => ({ opacity: part(from, to) });

  /** A branch's lettering: id and framing over the left end, its outcome at the right end. */
  const lettering = (branch: typeof b0 | typeof b1, y: number, done: boolean, at: number) => (
    <g className="font-mono text-[12px] sm:text-[13px]">
      <g style={fade(0.1, 0.4)}>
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
          <text x={x0} y={y - 14}>
            <tspan className="fill-fg-2">{branch.id}</tspan>
            <tspan dx={14} className="fill-muted">
              {branch.framing}
            </tspan>
          </text>
        )}
      </g>
      <text
        x={phone ? x1 : xe + 20}
        y={phone ? y + 23 : y + 4.5}
        textAnchor={phone ? "end" : "start"}
        className={done ? "fill-amber" : "fill-muted"}
        style={fade(at, at + 0.15)}
      >
        {outcome(branch)}
      </text>
    </g>
  );

  return (
    <div ref={ref} className="w-full [--p:0]">
      {width > 0 && (
        <svg role="img" aria-label={LABEL} width={width} height={height} className="block overflow-visible">
          {/* branch-0: the shared history, live, then the rest of the branch, rolled back. */}
          <g fill="none" strokeLinecap="round" style={draw(0, 0.7)}>
            <line x1={x0} y1={y0} x2={x17} y2={y0} strokeWidth={2} className="stroke-fg" />
            <line x1={x17} y1={y0} x2={xe} y2={y0} strokeWidth={1.25} strokeDasharray="3 5" className="stroke-muted" />
          </g>
          {/* branch-1: the same history replayed with no model calls (dotted), then live to the end. */}
          <g fill="none" strokeLinecap="round" style={draw(0.15, 0.85)}>
            <line x1={x0} y1={y1} x2={x17} y2={y1} strokeWidth={1.25} strokeDasharray="1 4" className="stroke-muted" />
            <line x1={x17} y1={y1} x2={xe} y2={y1} strokeWidth={2.25} className="stroke-amber" />
          </g>

          {/* Revision 17, where the auditor rolled the run back: its hand, in violet. */}
          <g style={fade(0.42, 0.55)}>
            {/* On a phone branch-0's outcome and branch-1's framing run under the tick, so it breaks around them. */}
            {(phone
              ? [
                  [y0 - 6, y0 + 9],
                  [y0 + 30, y1 - 28],
                  [y1 - 8, y1 + 8],
                ]
              : [[y0 - 6, y1 + 8]]
            ).map(([a, b]) => (
              <line key={a} x1={x17} y1={a} x2={x17} y2={b} strokeWidth={1} className="stroke-violet" />
            ))}
            <text
              x={x17}
              y={phone ? y0 - 14 : y1 + 30}
              textAnchor="middle"
              className="fill-violet font-mono text-[12px] tabular-nums sm:text-[13px]"
            >
              {fork.forkRevision}
            </text>
          </g>

          {lettering(b0, y0, false, 0.62)}
          {lettering(b1, y1, true, 0.8)}
        </svg>
      )}
    </div>
  );
}

/**
 * The cosmos section starts one viewport early, over the last viewport of the journey's track, where
 * the stage unpins and scrolls away. Across that viewport its night (the page colour and the star
 * field) comes up over the stage, whose last frame has already let the land go dark (beats/sky.ts),
 * so no edge passes between them. Scroll drives it, so it is the same with reduced motion. Reports
 * whether any night shows, so the star field runs only then.
 */
function useNightFall(section: RefObject<HTMLElement | null>, night: RefObject<HTMLElement | null>) {
  const [lit, setLit] = useState(false);
  useEffect(() => {
    const el = section.current;
    const veil = night.current;
    if (!el || !veil) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight || 1;
      const p = Math.max(0, Math.min(1, -el.getBoundingClientRect().top / vh));
      const k = Math.max(0, Math.min(1, (p - 0.02) / 0.5));
      const o = k * k * (3 - 2 * k);
      veil.style.opacity = o.toFixed(3);
      setLit(o > 0.02);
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
  return lit;
}

export function Cosmos() {
  const section = useRef<HTMLElement>(null);
  const night = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const lit = useNightFall(section, night);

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
        <StarField
          active={lit}
          quiet={content}
          className="[mask-image:linear-gradient(to_bottom,black_88%,transparent)]"
        />
      </div>
      <div ref={content} className="pointer-events-auto relative mx-auto w-full max-w-[1120px] px-6">
        <h2 id="cosmos-title" className={TITLE}>
          Read the runs in cosmos.
        </h2>
        <p className={cn(BODY, "max-w-[34rem]")}>
          A self-hosted web app that reads any folder of Inspect logs. The run you drove is two branches from
          revision <span className={FIGURE}>{fork.forkRevision}</span>.
        </p>

        <div className="mt-14 sm:mt-20">
          <BranchChart />
        </div>

        <p className={cn(BODY, "mt-14 max-w-[36rem] sm:mt-20")}>
          {cosmos
            .filter((item) => item.id !== "branches")
            .map((item, i, all) => (
              <span key={item.id}>
                <span className="text-fg">{item.title}</span> {SHOWS[item.id as keyof typeof SHOWS]}
                {i < all.length - 1 ? " " : ""}
              </span>
            ))}
        </p>

        <div className="mt-[8vh] flex flex-wrap items-center gap-x-10 gap-y-5">
          <Button href={links.cosmos}>cosmos on GitHub</Button>
          <Command text={commands.upload} />
        </div>
      </div>
    </section>
  );
}
