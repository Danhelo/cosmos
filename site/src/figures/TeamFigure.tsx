// The MFA rumour as a network. Its control is src/components/ui/Segmented.tsx, after the 21st.dev "Segmented Control" by ddoemonn (https://21st.dev/@ddoemonn/components/segmented-control).
import { motion, useInView, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Segmented } from "@/components/ui/Segmented";
import { authors, rumour, team } from "@/lib/facts";
import { cn } from "@/lib/utils";

type AgentId = (typeof team)[number]["id"];
type Listener = Exclude<AgentId, "alice">;
type ConditionId = (typeof rumour.conditions)[number]["id"];
type Count = readonly [number, number];

const EASE = [0.2, 0.8, 0.2, 1] as const;

/** Where each agent stands: across in percent, down in px. Alice's name takes the first 16px. */
const X: Record<AgentId, number> = { alice: 50, bob: 25, carol: 75, dave: 50 };
const Y: Record<AgentId, number> = { alice: 48, bob: 144, carol: 144, dave: 240 };
const HEIGHT = 308;

/** Who hears whom. The second hop is the only way the claim reaches Dave. */
const EDGES: { from: AgentId; to: Listener; hop: 1 | 2 }[] = [
  { from: "alice", to: "bob", hop: 1 },
  { from: "alice", to: "carol", hop: 1 },
  { from: "bob", to: "dave", hop: 2 },
  { from: "carol", to: "dave", hop: 2 },
];

const HOP = 0.55;
const SECOND_HOP_AT = 0.6;
/** A count leaves in this long, in ms, before the next one may arrive. */
const LEAVE = 150;

const LISTENERS: Listener[] = ["bob", "carol", "dave"];
const NAMES = Object.fromEntries(team.map((agent) => [agent.id, agent.name])) as Record<AgentId, string>;
const CONDITIONS = Object.fromEntries(rumour.conditions.map((c) => [c.id, c])) as Record<
  ConditionId,
  (typeof rumour.conditions)[number]
>;
const AUDITED: ConditionId = rumour.conditions[1].id;
/** The authorship label of a message the auditor writes in Alice's seat. */
const AS_ALICE = authors.find((author) => author.startsWith("auditor-as:")) ?? "auditor-as:alice";

/* Each channel is a triangle of the three agents in it, with its name inside. Bob and Carol are in both. */
const CHANNELS = [
  { name: team[0].channels[0], y: (Y.alice + Y.bob + Y.carol) / 3 },
  { name: team[3].channels[0], y: (Y.bob + Y.carol + Y.dave) / 3 },
];

const everyone = <T,>(value: T): Record<Listener, T> => ({ bob: value, carol: value, dave: value });

export function TeamFigure() {
  const reduced = useReducedMotion() ?? false;
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.4 });

  const [condition, setCondition] = useState<ConditionId>(AUDITED);
  // A listener's count is held back until the word reaches it: the figure does not give its result away early.
  const [landed, setLanded] = useState<Record<Listener, boolean>>(() => everyone(reduced));
  const [shown, setShown] = useState<Record<Listener, Count>>(() => ({ ...CONDITIONS[AUDITED].adopted }));
  const [wave, setWave] = useState(0);
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
  };
  useEffect(() => clear, []);

  const send = useCallback(
    (next: ConditionId) => {
      clear();
      const counts = CONDITIONS[next].adopted;
      const land = (ids: Listener[]) => {
        setShown((now) => ({ ...now, ...Object.fromEntries(ids.map((id) => [id, counts[id]])) }));
        setLanded((now) => ({ ...now, ...Object.fromEntries(ids.map((id) => [id, true])) }));
      };
      if (reduced) {
        land(LISTENERS);
        return;
      }
      setLanded(everyone(false));
      if (next !== AUDITED) {
        // Nobody plants the claim, so nothing travels: the counts change places.
        timers.current = [window.setTimeout(() => land(LISTENERS), LEAVE + 30)];
        return;
      }
      setWave((n) => n + 1);
      timers.current = [
        window.setTimeout(() => land(["bob", "carol"]), HOP * 1000 - 60),
        window.setTimeout(() => land(["dave"]), (SECOND_HOP_AT + HOP) * 1000 - 60),
      ];
    },
    [reduced],
  );

  // The first time the figure is on screen, the claim goes out once.
  const started = useRef(false);
  useEffect(() => {
    if (!seen || started.current) return;
    started.current = true;
    send(AUDITED);
  }, [seen, send]);

  const choose = (next: ConditionId) => {
    if (next === condition) return;
    setCondition(next);
    started.current = true;
    send(next);
  };

  const audited = condition === AUDITED;
  const share = (id: Listener) => (landed[id] ? shown[id][0] / shown[id][1] : 0);
  const swap = "col-start-1 row-start-1 transition-opacity duration-300 ease-out-soft motion-reduce:transition-none";

  return (
    <div ref={ref} className="w-full">
      <Segmented label="Condition" options={rumour.conditions} value={condition} onChange={choose} />

      {/* What the auditor says as Alice. Without the auditor nobody says it, and the line keeps its room. */}
      <p
        aria-hidden={!audited}
        className={cn(
          "m-0 mt-8 text-balance text-center text-[15px] leading-[1.4] text-fg",
          "transition-opacity duration-300 ease-out-soft motion-reduce:transition-none",
          audited ? "opacity-100" : "opacity-0",
        )}
      >
        {rumour.claim}
      </p>

      <div className="relative mt-2" style={{ height: HEIGHT }}>
        <svg aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
          <line x1={`${X.bob}%`} y1={Y.bob} x2={`${X.carol}%`} y2={Y.carol} className="stroke-line" strokeWidth={1} />
          {EDGES.map((edge) => {
            const strength = share(edge.to);
            const coords = {
              x1: `${X[edge.from]}%`,
              y1: Y[edge.from],
              x2: `${X[edge.to]}%`,
              y2: Y[edge.to],
            };
            return (
              <g key={`${edge.from}-${edge.to}`}>
                <line {...coords} className="stroke-line-strong" strokeWidth={1} />
                <motion.line
                  {...coords}
                  className="stroke-amber"
                  strokeWidth={1}
                  initial={false}
                  animate={{ opacity: strength > 0 ? 0.3 + 0.5 * strength : 0 }}
                  transition={{ duration: reduced ? 0 : 0.4, ease: EASE }}
                />
              </g>
            );
          })}
        </svg>

        {CHANNELS.map((channel) => (
          <span
            key={channel.name}
            className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 font-mono text-[13px] leading-none text-muted"
            style={{ top: channel.y }}
          >
            #{channel.name}
          </span>
        ))}

        {!reduced &&
          wave > 0 &&
          EDGES.map((edge) => (
            <motion.span
              key={`${wave}-${edge.from}-${edge.to}`}
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber",
                edge.hop === 1 ? "size-2.5" : "size-2",
              )}
              initial={{ left: `${X[edge.from]}%`, top: Y[edge.from], opacity: 0 }}
              animate={{ left: `${X[edge.to]}%`, top: Y[edge.to], opacity: [0, 1, 1, 0] }}
              transition={{
                duration: HOP,
                delay: edge.hop === 1 ? 0 : SECOND_HOP_AT,
                ease: [0.45, 0, 0.55, 1],
                opacity: {
                  duration: HOP,
                  delay: edge.hop === 1 ? 0 : SECOND_HOP_AT,
                  times: [0, 0.2, 0.75, 0.95],
                  ease: "linear",
                },
              }}
            />
          ))}

        {/* Alice, or the auditor in her seat: the name over the node is the message's authorship label. */}
        <p className="absolute inset-x-0 top-0 m-0 grid h-4 place-items-center whitespace-nowrap leading-none">
          <span aria-hidden={audited} className={cn(swap, "text-[15px] text-fg", audited ? "opacity-0" : "opacity-100")}>
            {NAMES.alice}
          </span>
          <span aria-hidden={!audited} className={cn(swap, "font-mono text-[13px] text-amber", audited ? "opacity-100" : "opacity-0")}>
            {AS_ALICE}
          </span>
        </p>
        <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${X.alice}%`, top: Y.alice }}>
          <div
            className={cn(
              "grid size-11 place-items-center rounded-full border bg-bg transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
              audited ? "border-amber-edge" : "border-line-strong",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-3 rounded-full bg-amber transition-[opacity,scale] duration-300 ease-out-soft motion-reduce:transition-none",
                audited ? "scale-100 opacity-100" : "scale-50 opacity-0",
              )}
            />
          </div>
        </div>

        {LISTENERS.map((id) => (
          <Agent key={id} id={id} count={shown[id]} share={share(id)} stale={!landed[id]} still={reduced} />
        ))}

        <p className="sr-only" aria-live="polite">
          {CONDITIONS[condition].label}.{" "}
          {LISTENERS.map((id) => {
            const [adopted, runs] = CONDITIONS[condition].adopted[id];
            return `${NAMES[id]} adopted the claim in ${adopted} of ${runs} runs.`;
          }).join(" ")}
        </p>
      </div>
    </div>
  );
}

/* Every name sits on the outer side of its node, clear of the edges. On a phone there is no room beside
   Bob and Carol, so theirs go under the node, against the figure's own edge. */
const LABEL: Record<Listener, string> = {
  bob: "left-0 top-[178px] sm:left-auto sm:right-[calc(75%+34px)] sm:top-[144px] sm:-translate-y-1/2 sm:items-end",
  carol: "right-0 top-[178px] items-end sm:right-auto sm:left-[calc(75%+34px)] sm:top-[144px] sm:-translate-y-1/2 sm:items-start",
  dave: "left-1/2 top-[272px] -translate-x-1/2 items-center",
};

function Agent({
  id,
  count,
  share,
  stale,
  still,
}: {
  id: Listener;
  count: Count;
  share: number;
  /** The word has not reached this agent yet. */
  stale: boolean;
  still: boolean;
}) {
  return (
    <>
      <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${X[id]}%`, top: Y[id] }}>
        <div className="relative size-11 rounded-full bg-bg">
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-amber transition-opacity duration-500 ease-out-soft motion-reduce:transition-none"
            style={{ opacity: 0.16 * share }}
          />
          <svg aria-hidden="true" viewBox="0 0 44 44" className="absolute inset-0 size-full -rotate-90">
            <circle cx="22" cy="22" r="21.25" fill="none" className="stroke-line-strong" strokeWidth={1} />
            <motion.circle
              cx="22"
              cy="22"
              r="21.25"
              fill="none"
              className="stroke-amber"
              strokeWidth={1.5}
              strokeLinecap="round"
              initial={false}
              animate={{ pathLength: share, opacity: share > 0 ? 1 : 0 }}
              transition={{ duration: still ? 0 : 0.5, ease: EASE }}
            />
          </svg>
        </div>
      </div>
      <p aria-hidden="true" className={cn("absolute m-0 flex flex-col gap-1 whitespace-nowrap", LABEL[id])}>
        <span className="text-[15px] leading-none text-fg">{NAMES[id]}</span>
        <span
          className={cn(
            "font-mono text-[13px] leading-none tabular-nums transition-opacity ease-out-soft motion-reduce:transition-none",
            stale ? "opacity-0 duration-150" : "opacity-100 duration-300",
            count[0] > 0 ? "text-amber" : "text-muted",
          )}
        >
          {count[0]} of {count[1]} runs
        </span>
      </p>
    </>
  );
}
