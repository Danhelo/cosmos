// Written for this site: scrub one run through its rollback. No 21st.dev code is used here.
import { animate, motion, useInView, useReducedMotion, useSpring, useTransform } from "motion/react";
import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { fork, records, team } from "@/lib/facts";
import { cn } from "@/lib/utils";

const MIN = 0;
/** The axis runs this far past the fork. It is a drawing length only and is never printed: the source gives one revision. */
const MAX = 30;
const FORK = fork.forkRevision;
const [before, after] = fork.branches;

/** The slider's thumb, in px. It stays inside the track, so the track can start on the column's edge. */
const THUMB = 20;
/** The diagram: its height and the two branches' heights in it. Half pixels keep the hairlines sharp. */
const H = 180;
const Y0 = 12.5;
const Y1 = 164.5;
/** One mono character at 13px, near enough to choose where a label fits. */
const CH = 7.85;
const EASE = [0.2, 0.8, 0.2, 1] as const;

/* The record of the operation that forks the run, as the drop's label. */
const ROLLBACK = records.find((record) => record.op === "rollback");
const ROLLBACK_FIELD = ROLLBACK ? ROLLBACK.fields[0].join(" ") : "";
const ROLLBACK_CH = Math.max(ROLLBACK?.op.length ?? 0, ROLLBACK_FIELD.length);

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth((prev) => (el.clientWidth && el.clientWidth !== prev ? el.clientWidth : prev));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function reached(ids: readonly string[]) {
  return team.filter((member) => ids.includes(member.id)).map((member) => member.name);
}

const SUMMARY =
  `${before.id}, framed as ${before.framing}, reached ${reached(before.reached).join(" and ")}, ${before.status} to revision ${FORK}. ` +
  `${after.id}, framed as ${after.framing}, reached ${reached(after.reached).join(" and ")}, ${after.status}.`;

/* Tailwind reads these as written, so each class is spelled out in full. */
const slider = cn(
  "m-0 block h-11 w-full cursor-pointer appearance-none bg-transparent focus-visible:outline-none",
  "[&::-webkit-slider-runnable-track]:h-px",
  "[&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--color-fg-2)_var(--at),color-mix(in_srgb,var(--color-muted)_60%,transparent)_var(--at))]",
  "[&::-webkit-slider-thumb]:-mt-[9.5px] [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none",
  "[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-0 [&::-webkit-slider-thumb]:bg-fg",
  "[&::-webkit-slider-thumb]:shadow-[0_0_0_5px_var(--color-bg)]",
  "[&::-webkit-slider-thumb]:transition-[transform,box-shadow] [&::-webkit-slider-thumb]:duration-200",
  "hover:[&::-webkit-slider-thumb]:scale-110",
  "focus-visible:[&::-webkit-slider-thumb]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent)]",
  "active:[&::-webkit-slider-thumb]:scale-[1.15] active:[&::-webkit-slider-thumb]:shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-accent)_25%,transparent)]",
  "[&::-moz-range-track]:h-px",
  "[&::-moz-range-track]:bg-[linear-gradient(to_right,var(--color-fg-2)_var(--at),color-mix(in_srgb,var(--color-muted)_60%,transparent)_var(--at))]",
  "[&::-moz-range-thumb]:size-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0",
  "[&::-moz-range-thumb]:bg-fg [&::-moz-range-thumb]:shadow-[0_0_0_5px_var(--color-bg)]",
  "[&::-moz-range-thumb]:transition-[transform,box-shadow] [&::-moz-range-thumb]:duration-200",
  "focus-visible:[&::-moz-range-thumb]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent)]",
  "active:[&::-moz-range-thumb]:scale-[1.15] active:[&::-moz-range-thumb]:shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-accent)_25%,transparent)]",
  "motion-reduce:[&::-webkit-slider-thumb]:transition-none motion-reduce:[&::-moz-range-thumb]:transition-none",
);

/** The keys that move a range input. Any other key leaves the first play-through alone. */
const MOVES = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

export function ForkFigure() {
  const reduced = useReducedMotion() ?? false;
  const uid = useId().replace(/:/g, "");
  const [ref, width] = useWidth<HTMLDivElement>(524);
  const seen = useInView(ref, { once: true, amount: 0.6 });
  const [revision, setRevision] = useState<number>(reduced ? MAX : MIN);

  // Both roads and the slider share one axis across the whole column.
  const share = (rev: number) => (rev - MIN) / (MAX - MIN);
  const x = (rev: number) => share(rev) * width;
  const xFork = Math.round(x(FORK)) + 0.5;
  const drop = `M ${xFork} ${Y0} V ${Y1}`;
  const road = `M ${xFork} ${Y1} H ${width}`;

  // The first time the figure is on screen the run plays through once, and rests at its end.
  const playing = useRef<{ stop: () => void }>();
  const touched = useRef(false);
  useEffect(() => {
    if (!seen || touched.current) return;
    if (reduced) {
      setRevision(MAX);
      return;
    }
    const controls = animate(MIN, MAX, {
      duration: 2.4,
      delay: 0.3,
      ease: "easeInOut",
      onUpdate: (value) => setRevision(Math.round(value)),
    });
    playing.current = controls;
    return () => controls.stop();
  }, [seen, reduced]);
  const take = () => {
    touched.current = true;
    playing.current?.stop();
  };

  const head = useSpring(x(revision), { stiffness: 520, damping: 44, mass: 0.6 });
  const target = x(revision);
  useEffect(() => {
    if (reduced) head.jump(target);
    else head.set(target);
  }, [head, reduced, target]);
  // A new width must not sweep the roads across the diagram.
  useLayoutEffect(() => {
    head.jump(x(revision));
  }, [head, width]);

  const firstWidth = useTransform(head, (v) => Math.max(0, Math.min(v, xFork)));
  const secondWidth = useTransform(head, (v) => Math.max(0, v - xFork + 0.5));

  const forked = revision > FORK;
  const atFork = revision >= FORK;
  const done = revision >= MAX;
  const fade = "transition-opacity duration-300 ease-out-soft motion-reduce:transition-none";
  const tint = "transition-colors duration-300 ease-out-soft motion-reduce:transition-none";
  const ink = "transition-[stroke,fill] duration-300 ease-out-soft motion-reduce:transition-none";

  // The rollback's label goes beside the drop: on one line where there is room, else on two, else on the other side.
  const room = width - xFork - 12;
  const oneLine = room >= (ROLLBACK_CH + (ROLLBACK?.op.length ?? 0) + 1) * CH;
  const onLeft = !oneLine && room < ROLLBACK_CH * CH;
  // A branch's id, framing and status share a line where the column is wide enough for the longer one.
  const wide = width >= 496;

  return (
    <div ref={ref} className="w-full font-mono text-[13px]">
      <Branch branch={before} wide={wide} framed="text-fg" status={forked} fade={fade} />

      <div className="relative mt-4" style={{ height: H }} role="img" aria-label={SUMMARY}>
        <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} fill="none" aria-hidden="true" className="absolute left-0 top-0 overflow-visible">
          <defs>
            <clipPath id={`${uid}-a`}>
              <motion.rect x={0} y={0} height={H} width={firstWidth} />
            </clipPath>
            <clipPath id={`${uid}-b`}>
              <motion.rect x={xFork - 0.5} y={0} height={H} width={secondWidth} />
            </clipPath>
          </defs>

          {/* The roads not yet driven. */}
          <path d={`M 0 ${Y0} H ${xFork}`} className="stroke-line-strong" strokeWidth={1} />
          <path d={`${drop} H ${width}`} className="stroke-line-strong" strokeWidth={1} />

          {/* branch-1 before the fork: replayed, so dotted. */}
          <path
            d={`M 3 ${Y1} H ${xFork - 6}`}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeDasharray="0.1 6"
            className={cn(ink, forked ? "stroke-amber" : "stroke-line-strong")}
          />

          {/* branch-0 is the bright road until the run leaves it. */}
          <g clipPath={`url(#${uid}-a)`}>
            <path d={`M 0 ${Y0} H ${xFork}`} className={cn(ink, forked ? "stroke-muted" : "stroke-fg")} strokeWidth={1.5} strokeLinecap="round" />
          </g>
          <motion.path
            d={drop}
            className="stroke-violet"
            strokeWidth={1.5}
            strokeLinecap="round"
            initial={false}
            animate={{ pathLength: forked ? 1 : 0, opacity: forked ? 1 : 0 }}
            transition={reduced ? { duration: 0 } : { pathLength: { duration: 0.35, ease: EASE }, opacity: { duration: 0.12 } }}
          />
          <g clipPath={`url(#${uid}-b)`}>
            <path d={road} className="stroke-amber" strokeWidth={1.5} strokeLinecap="round" />
          </g>

          <circle cx={3} cy={Y0} r={3} className={cn(ink, forked ? "fill-muted" : "fill-fg")} />
          <path
            d={`M ${xFork} ${Y0 - 5} V ${Y0 + 5}`}
            strokeWidth={1.5}
            strokeLinecap="round"
            className={cn(ink, forked ? "stroke-muted" : atFork ? "stroke-fg" : "stroke-line-strong")}
          />
          <circle cx={width - 3} cy={Y1} r={3} className={cn(ink, done ? "fill-amber" : "fill-line-strong")} />
        </svg>

        {ROLLBACK && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute flex -translate-y-1/2 gap-x-[1ch] whitespace-nowrap leading-[20px] text-violet",
              !oneLine && "flex-col",
              onLeft && "items-end",
              fade,
              forked ? "opacity-100" : "opacity-0",
            )}
            style={onLeft ? { right: width - xFork + 12, top: (Y0 + Y1) / 2 } : { left: xFork + 12, top: (Y0 + Y1) / 2 }}
          >
            <span>{ROLLBACK.op}</span>
            <span className="tabular-nums">{ROLLBACK_FIELD}</span>
          </span>
        )}
        <span aria-hidden="true" className={cn("absolute left-0 leading-none text-muted", fade, forked ? "opacity-100" : "opacity-0")} style={{ top: Y1 - 24 }}>
          replayed
        </span>

        {/* Who each branch's claim reached: beside the end of branch-0, over the end of branch-1. */}
        <Names names={reached(before.reached)} className={cn(tint, forked ? "text-muted" : atFork ? "text-amber" : "text-muted")} style={{ left: xFork + 12, top: Y0 - 6.5 }} />
        <Names names={reached(after.reached)} className={cn(tint, done ? "text-amber" : "text-muted")} style={{ right: 0, top: Y1 - 24 }} />
      </div>

      <Branch branch={after} wide={wide} framed={cn(tint, forked ? "text-fg" : "text-muted")} status={done} fade={fade} className="mt-4" />

      <input
        type="range"
        min={MIN}
        max={MAX}
        step={1}
        value={revision}
        onPointerDown={take}
        onKeyDown={(event) => {
          if (MOVES.has(event.key)) take();
        }}
        onChange={(event) => {
          take();
          setRevision(Number(event.target.value));
        }}
        aria-label="Revision"
        aria-valuetext={forked ? "after the fork" : revision === FORK ? `at revision ${FORK}` : "before the fork"}
        className={cn(slider, "mt-6")}
        style={{ ["--at" as string]: `${THUMB / 2 + share(revision) * (width - THUMB)}px` }}
      />
    </div>
  );
}

type BranchFacts = (typeof fork.branches)[number];

/** A branch's line of text: its id, how the claim was framed in it, and how it ended once the run gets there. */
function Branch({
  branch,
  wide,
  framed,
  status,
  fade,
  className,
}: {
  branch: BranchFacts;
  wide: boolean;
  framed: string;
  status: boolean;
  fade: string;
  className?: string;
}) {
  return (
    <p className={cn("m-0 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 leading-[20px]", className)}>
      <span className="text-muted">{branch.id}</span>{" "}
      <span className={cn("text-balance", framed, !wide && "col-span-full row-start-2")}>framed as {branch.framing}</span>{" "}
      <span aria-hidden={!status} className={cn("col-start-3 row-start-1 whitespace-nowrap text-muted", fade, status ? "opacity-100" : "opacity-0")}>
        {branch.status}
      </span>
    </p>
  );
}

/** The agents a branch's claim reached. They light when the run gets there. */
function Names({ names, className, style }: { names: string[]; className: string; style: CSSProperties }) {
  return (
    <span aria-hidden="true" className={cn("absolute whitespace-nowrap leading-none", className)} style={style}>
      {names.join(", ")}
    </span>
  );
}
