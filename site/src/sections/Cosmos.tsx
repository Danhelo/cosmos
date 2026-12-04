// Written for this site: one run's two branches, read side by side. No 21st.dev code is used here.
import { useInView, useReducedMotion } from "motion/react";
import { useRef } from "react";

import { StarField } from "@/components/StarField";
import { Button } from "@/components/ui/Button";
import { fork, records, rumour, team } from "@/lib/facts";
import { links } from "@/lib/links";
import { cn } from "@/lib/utils";

/** The revision axis of the fork figure at stop three, so both pictures agree. */
const LAST_REVISION = 30;
const FORK_AT = (fork.forkRevision / LAST_REVISION) * 100;

const intervention = records.find((record) => record.op === fork.op);
const speaker = intervention?.fields.find(([key]) => key === "author")?.[1] ?? "auditor";
const rollback = records.find((record) => record.op === "rollback");

type Branch = (typeof fork.branches)[number];

/* facts.ts: the source says nothing about Bob in branch-1, so his row there carries no mark. */
const UNREPORTED: Record<string, readonly string[]> = { "branch-1": ["bob"] };

const ROW = "grid grid-cols-[2.25rem_9.5rem_minmax(0,1fr)] items-baseline border-b border-line py-[13px] leading-[1.4] last:border-b-0";
const REVEAL = "ease-out-soft motion-reduce:transition-none";

/** One branch as a line along the revision axis: driven, replayed (dotted) or never reached (faint). */
function Road({ branch, delay, shown }: { branch: Branch; delay: number; shown: boolean }) {
  const adopted = branch.status === "completed";
  return (
    <div aria-hidden="true" className="relative h-12">
      <div className="absolute inset-x-0 top-[11px] h-0.5 rounded-full bg-line" />
      <div
        className={cn("absolute inset-x-0 top-0 h-6 transition-[clip-path] duration-[1100ms]", REVEAL)}
        style={{ clipPath: shown ? "inset(0 0% 0 0)" : "inset(0 100% 0 0)", transitionDelay: `${delay}s` }}
      >
        {adopted ? (
          <>
            <svg
              className="absolute left-0 top-[10px] h-1 overflow-visible"
              style={{ width: `${FORK_AT}%` }}
              preserveAspectRatio="none"
              fill="none"
            >
              <line
                x1="1"
                y1="2"
                x2="100%"
                y2="2"
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray="0.1 7"
                className="stroke-amber"
              />
            </svg>
            <div
              className="absolute top-[11px] right-[3px] h-0.5 rounded-full bg-amber"
              style={{ left: `${FORK_AT}%` }}
            />
            <span className="absolute top-[8px] right-0 size-2 rounded-full bg-amber" />
          </>
        ) : (
          <div className="absolute left-0 top-[11px] h-0.5 rounded-full bg-fg" style={{ width: `${FORK_AT}%` }} />
        )}
        <span
          className={cn("absolute top-[5px] h-3.5 w-0.5 -translate-x-1/2 rounded-full", adopted ? "bg-amber" : "bg-fg")}
          style={{ left: `${FORK_AT}%` }}
        />
      </div>
      <span
        className="absolute top-[28px] -translate-x-1/2 text-[12px] leading-none tabular-nums text-muted"
        style={{ left: `${FORK_AT}%` }}
      >
        {fork.forkRevision}
      </span>
    </div>
  );
}

function BranchColumn({ branch, index, animate }: { branch: Branch; index: number; animate: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.3 });
  const shown = inView || !animate;
  const adopted = branch.status === "completed";
  const delay = index * 0.18;
  const reached: readonly string[] = branch.reached;
  const unreported = UNREPORTED[branch.id] ?? [];

  return (
    <div
      ref={ref}
      className={cn(
        "relative transition-[opacity,translate] duration-700",
        REVEAL,
        shown ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
      )}
      style={{ transitionDelay: `${delay}s` }}
    >
      <p className="m-0 flex items-baseline justify-between gap-4 leading-[1.4]">
        <span className="flex min-w-0 flex-wrap gap-x-[2ch]">
          <span className={adopted ? "text-fg" : "text-fg-2"}>{branch.id}</span>
          <span className={adopted ? "text-fg-2" : "text-muted"}>{branch.framing}</span>
        </span>
        <span className={cn("shrink-0", adopted ? "text-ok" : "text-muted")}>{branch.status}</span>
      </p>
      <div className="mt-4">
        <Road branch={branch} delay={delay + 0.15} shown={shown} />
      </div>
      <ul className="m-0 mt-3 list-none border-t border-line p-0">
        <li className={ROW}>
          <span className="tabular-nums text-muted">{fork.forkRevision}</span>
          <span className="col-span-2 text-amber">{speaker}</span>
          <span className="col-span-2 col-start-2 mt-1 text-fg">{rumour.claim}</span>
        </li>
        {team
          .filter((member) => `auditor-as:${member.id}` !== speaker)
          .map((member) => {
            const on = reached.includes(member.id);
            const known = !unreported.includes(member.id);
            return (
              <li key={member.id} className={ROW}>
                <span />
                <span className={on ? "text-fg-2" : "text-muted"}>agent:{member.id}</span>
                {known ? (
                  <span
                    className={cn(
                      "size-2 self-center rounded-full",
                      on ? "bg-amber" : "border border-muted",
                    )}
                  >
                    <span className="sr-only">{on ? "the claim reached this agent" : "the claim did not reach this agent"}</span>
                  </span>
                ) : (
                  <span />
                )}
              </li>
            );
          })}
        {!adopted && rollback && (
          <li className={ROW}>
            <span />
            <span className="text-violet">auditor</span>
            <span className="text-fg-2">
              {rollback.op} <span className="text-muted">{rollback.fields[0].join(" ")}</span>
            </span>
          </li>
        )}
      </ul>
    </div>
  );
}

export function Cosmos() {
  const animate = !(useReducedMotion() ?? false);
  const tables = useRef<HTMLDivElement>(null);

  return (
    <section id="cosmos" className="relative overflow-clip pt-[22vh] pb-[18vh]">
      <StarField quiet={tables} className="[mask-image:linear-gradient(to_bottom,transparent,black_22%,black_84%,transparent)]" />
      <div className="relative mx-auto w-full max-w-[1120px] px-6">
        <h2 className="text-balance font-serif text-[clamp(40px,6vw,80px)] leading-none tracking-[-0.02em] text-fg">
          Read the runs in cosmos.
        </h2>
        <p className="mt-6 max-w-[34ch] text-balance text-[20px] leading-[1.45] text-fg-2">
          A self-hosted web app that reads any folder of Inspect logs.
        </p>
        <div ref={tables} className="mt-[9vh] grid grid-cols-1 gap-x-16 gap-y-14 font-mono text-[13px] md:grid-cols-2 lg:gap-x-24">
          {fork.branches.map((branch, index) => (
            <BranchColumn key={branch.id} branch={branch} index={index} animate={animate} />
          ))}
        </div>
        <div className="mt-[9vh]">
          <Button href={links.cosmos}>cosmos on GitHub</Button>
        </div>
      </div>
    </section>
  );
}
