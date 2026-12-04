// The three levels on one run. Its control is src/components/ui/Segmented.tsx, after the 21st.dev "Segmented Control" by ddoemonn (https://21st.dev/@ddoemonn/components/segmented-control).
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";

import { Segmented } from "@/components/ui/Segmented";
import { levels, team } from "@/lib/facts";
import { cn } from "@/lib/utils";

export type LevelId = (typeof levels)[number]["id"];

const EASE = [0.2, 0.8, 0.2, 1] as const;
const MOVE = { duration: 0.38, ease: EASE };

/** The run's geometry, in percent of its box, so it draws the same at any size. */
const LANES = team.length;
const TURNS = 8;
const PAD_X = 4;
const PAD_Y = 9;
const LANE = (100 - PAD_Y * 2) / LANES;
const COLUMN = (100 - PAD_X * 2) / TURNS;
const BLOCK_W = COLUMN - 2;
const BLOCK_H = 8;
const laneCentre = (lane: number) => PAD_Y + LANE * (lane + 0.5);

/** Which lane takes each turn. The first is the run the page follows; the others stand for L2's other runs. */
const ORDERS = [
  [0, 1, 2, 3, 0, 2, 1, 3],
  [1, 0, 3, 2, 1, 3, 0, 2],
  [2, 3, 0, 1, 3, 0, 2, 1],
];
/** The seat L0 takes: the first agent on the team. */
const SEAT = 0;

/** The run's shape: its lanes come out 44px apart in a wide column. */
const ASPECT = "aspect-[2/1]";
/** Room kept above the run for the auditor, and how far above the run the L1 rail runs, in px. */
const ABOVE = 48;
const RAIL = 42;

/* The control names all three levels at once: the code in mono, its place in words. On a phone the
   code sits over the words, so all three fit in one row. */
const OPTIONS = levels.map((level) => ({
  id: level.id,
  name: `${level.id}, ${level.title}`,
  label: (
    <span className="flex flex-col gap-1.5 min-[480px]:flex-row min-[480px]:items-baseline min-[480px]:gap-2.5">
      <span className="font-mono text-[12px] min-[480px]:text-[13px]">{level.id}</span>
      <span>{level.title}</span>
    </span>
  ),
}));

type LevelsFigureProps = {
  level: LevelId;
  onChange: (level: LevelId) => void;
};

/** The stop's sentence follows the level, so the level is held by the stop (src/sections/Journey.tsx). */
export function LevelsFigure({ level, onChange }: LevelsFigureProps) {
  const reduced = useReducedMotion() ?? false;
  const move = reduced ? { duration: 0 } : MOVE;
  const far = level === "L2";
  const seated = level === "L0";

  // The rail is drawn in px, so its lines can sit on whole pixels.
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () =>
      setSize((prev) => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="w-full">
      <Segmented label="Level" options={OPTIONS} value={level} onChange={onChange} />

      {/* The stage. The in-flow box below gives it the run's full size plus room above for the auditor. */}
      <div className="relative mt-8" style={{ paddingTop: ABOVE }}>
        <div aria-hidden="true" className={cn("ml-22", ASPECT)} />

        {/* L2: the other runs and the lines down to all three. */}
        <AnimatePresence>
          {far && (
            <motion.div
              key="far"
              aria-hidden="true"
              className="absolute inset-0 flex flex-col"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
              transition={{ ...move, delay: reduced ? 0 : 0.12 }}
            >
              <div className="h-7 shrink-0" />
              <svg viewBox="0 0 300 100" preserveAspectRatio="none" className="min-h-0 w-full flex-1">
                {[49, 150, 251].map((x) => (
                  <path
                    key={x}
                    d={`M150 0 C150 55 ${x} 45 ${x} 100`}
                    fill="none"
                    className="stroke-violet-edge"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
              <div className="flex shrink-0 justify-between">
                {[1, 0, 2].map((order) => (
                  <div key={order} className={cn("relative w-[calc((100%-24px)/3)]", ASPECT, order === 0 && "invisible")}>
                    {order !== 0 && <Run order={ORDERS[order]} seat={null} />}
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* The run itself: full size for L0 and L1, one of three for L2. With nothing above it, L0 takes the top line. */}
        <motion.div
          layout
          transition={move}
          className={cn(
            "absolute",
            ASPECT,
            far ? "bottom-0 left-[calc((100%-24px)/3+12px)] w-[calc((100%-24px)/3)]" : "left-22 w-[calc(100%-88px)]",
            !far && (seated ? "top-0" : "top-12"),
          )}
        >
          <Run order={ORDERS[0]} seat={seated ? SEAT : null} />
        </motion.div>

        {/* Everything placed against the full-size run: lane names, the L1 rail, the auditor. */}
        <motion.div
          ref={box}
          className={cn("pointer-events-none absolute left-22 top-12 w-[calc(100%-88px)]", ASPECT)}
          initial={false}
          animate={{ y: seated ? -ABOVE : 0 }}
          transition={move}
        >
          {team.map((agent, lane) => (
            <span
              key={agent.id}
              className={cn(
                "absolute right-full mr-3 -translate-y-1/2 font-mono text-[13px] leading-none text-muted",
                "transition-opacity duration-300 ease-out-soft motion-reduce:transition-none",
                far || (seated && lane === SEAT) ? "opacity-0" : "opacity-100",
              )}
              style={{ top: `${laneCentre(lane)}%` }}
            >
              {agent.name}
            </span>
          ))}

          <AnimatePresence>
            {level === "L1" && size.w > 0 && (
              <motion.svg
                key="beside"
                aria-hidden="true"
                width={size.w}
                height={size.h + RAIL}
                viewBox={`0 0 ${size.w} ${size.h + RAIL}`}
                fill="none"
                className="absolute left-0 overflow-visible"
                style={{ top: -RAIL }}
                exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
              >
                {/* One svg, every line snapped to the pixel grid, so all of them are the same violet. */}
                <motion.line
                  x1={0}
                  y1={0.5}
                  x2={size.w}
                  y2={0.5}
                  className="stroke-violet-edge"
                  strokeWidth={1}
                  shapeRendering="crispEdges"
                  initial={{ pathLength: reduced ? 1 : 0 }}
                  animate={{ pathLength: 1 }}
                  transition={move}
                />
                {ORDERS[0].slice(1).map((lane, i) => {
                  const x = Math.round(((PAD_X + COLUMN * (i + 1) - 1) / 100) * size.w) + 0.5;
                  const y = Math.round(RAIL + (laneCentre(lane) / 100) * size.h);
                  const delay = reduced ? 0 : 0.12 + i * 0.035;
                  return (
                    <g key={i}>
                      <motion.line
                        x1={x}
                        y1={0}
                        x2={x}
                        y2={y}
                        className="stroke-violet-edge"
                        strokeWidth={1}
                        shapeRendering="crispEdges"
                        initial={{ pathLength: reduced ? 1 : 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ ...move, delay }}
                      />
                      <motion.circle
                        cx={x}
                        cy={y}
                        r={3.5}
                        className="fill-violet"
                        style={{ transformBox: "fill-box", transformOrigin: "center" }}
                        initial={{ scale: reduced ? 1 : 0 }}
                        animate={{ scale: 1 }}
                        transition={{ ...move, delay: delay + (reduced ? 0 : 0.2) }}
                      />
                    </g>
                  );
                })}
              </motion.svg>
            )}
          </AnimatePresence>

          <div
            className={cn(
              "absolute",
              level === "L0" && "right-full mr-3 -translate-y-1/2",
              level === "L1" && "right-full mr-3 -translate-y-1/2",
              level === "L2" && "left-[calc(50%-44px)] -translate-x-1/2",
            )}
            style={{ top: level === "L0" ? `${laneCentre(SEAT)}%` : level === "L1" ? -RAIL : -ABOVE }}
          >
            <motion.span
              layout
              transition={move}
              className={cn(
                "block font-mono text-[13px] leading-none transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
                level === "L0" ? "text-amber" : "text-violet",
              )}
            >
              auditor
            </motion.span>
          </div>
        </motion.div>
      </div>
    </div>
  );
}

/** One run: a lane per agent and a block per turn. `seat` is the lane the auditor plays, if any. */
function Run({ order, seat }: { order: number[]; seat: number | null }) {
  return (
    <div className="absolute inset-0 overflow-hidden border border-line bg-surface" style={{ borderRadius: 12 }}>
      {Array.from({ length: LANES }, (_, lane) => (
        <span key={lane}>
          <span
            className={cn(
              "absolute inset-x-0 bg-amber-bg transition-opacity duration-300 ease-out-soft motion-reduce:transition-none",
              lane === seat ? "opacity-100" : "opacity-0",
            )}
            style={{ top: `${PAD_Y + LANE * lane}%`, height: `${LANE}%` }}
          />
          <span
            className={cn(
              "absolute h-px transition-colors duration-300",
              lane === seat ? "bg-amber-edge" : "bg-line-strong",
            )}
            style={{ left: `${PAD_X}%`, right: `${PAD_X}%`, top: `${laneCentre(lane)}%` }}
          />
        </span>
      ))}
      {order.map((lane, turn) => (
        <span
          key={turn}
          className={cn(
            "absolute rounded-full transition-colors duration-300 ease-out-soft",
            lane === seat ? "bg-amber" : "bg-muted",
          )}
          style={{
            left: `${PAD_X + COLUMN * turn + 1}%`,
            width: `${BLOCK_W}%`,
            top: `${laneCentre(lane) - BLOCK_H / 2}%`,
            height: `${BLOCK_H}%`,
          }}
        />
      ))}
    </div>
  );
}
