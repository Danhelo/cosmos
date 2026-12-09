/*
 * cosmos, an ordinary section after Start: the headline, the sentence, then a still frame of a run as cosmos
 * shows it, the upload line and the one button. The frame is plain DOM, drawn from facts.ts only:
 * - the transcript: three messages drawn as lines under who wrote them (authors, in plain words from
 *   authorsPlain; the raw tags stay in the screen-reader text);
 * - the two tries from the point the run went back to, as a small tree: one rolled back, one completed,
 *   drawn as lines with no words of any run (fork.branches status only);
 * - the record of the operation (records[0]: op and outcome).
 * It names no agent and no run: the example's names live only in the journey.
 * The star field behind it is App.tsx's; it thins behind the frame (`frameRef`).
 */
import type { Ref } from "react";

import { Button } from "@/components/ui/Button";
import { Terminal } from "@/figures/Terminal";
import { authors, authorsPlain, commands, fork, records } from "@/lib/facts";
import { links } from "@/lib/links";
import { cn } from "@/lib/utils";
import { BODY, TITLE } from "@/scene/typography";

type Author = (typeof authors)[number];

/** Each author's chip and the tint of their lines: the team in white, Rover in violet. */
const CHIP: Record<Author, string> = {
  "agent:<id>": "border-line-strong text-fg",
  "auditor-as:<id>": "border-violet-edge text-violet",
  auditor: "border-transparent bg-violet-bg text-violet",
};
const BAR: Record<Author, string> = {
  "agent:<id>": "bg-fg/[0.13]",
  "auditor-as:<id>": "bg-violet/[0.22]",
  auditor: "bg-violet/[0.22]",
};
/** How long each message's two lines run, as a share of the pane, so the three do not look stamped. */
const WIDTHS: Record<Author, [string, string]> = {
  "agent:<id>": ["w-full", "w-[58%]"],
  "auditor-as:<id>": ["w-[92%]", "w-[70%]"],
  auditor: ["w-full", "w-[44%]"],
};

const record = records[0];
const [rolledBack, completed] = fork.branches;

function Message({ author }: { author: Author }) {
  const [a, b] = WIDTHS[author];
  return (
    <li className="flex flex-col items-start gap-2.5">
      <span className={cn("rounded-full border px-2.5 py-[5px] text-[13px] leading-none whitespace-nowrap", CHIP[author])}>
        {authorsPlain[author]}
      </span>
      <span className="flex w-full flex-col gap-[7px]">
        <span className={cn("block h-[5px] rounded-full", a, BAR[author])} />
        <span className={cn("block h-[5px] rounded-full", b, BAR[author])} />
      </span>
    </li>
  );
}

/**
 * The two tries as a small tree: a stem, the stone the run went back to, then one elbow per try. The first
 * try's elbow is dashed and faint (rolled back); the trunk runs on, solid, to the second (completed).
 */
function Tries() {
  const rows = [
    { branch: rolledBack, edge: "border-dashed border-fg/25", bar: "w-[64%] bg-fg/[0.09]", tag: "border-line text-muted" },
    { branch: completed, edge: "border-solid border-fg/55", bar: "w-[82%] bg-fg/[0.16]", tag: "border-ok/35 text-ok" },
  ] as const;
  return (
    <div className="pl-[3px]">
      <span className="ml-[4px] block h-5 w-px bg-fg/55" />
      <span className="block size-[9px] rounded-full border border-fg/80 bg-bg" />
      <ul className="ml-[4px] flex flex-col gap-4 pt-3">
        {rows.map(({ branch, edge, bar, tag }, i) => (
          <li key={branch.id} className="relative flex flex-col items-start gap-1.5 pl-6">
            {/* The elbow meets the try's line, wherever the tag falls. */}
            <span className={cn("absolute -top-3 left-0 h-[22px] w-4 rounded-bl-[9px] border-b border-l", edge)} />
            {/* The trunk carries on past this elbow to the next try. */}
            {i < rows.length - 1 && <span className="absolute top-[10px] bottom-[-16px] left-0 w-px bg-fg/55" />}
            <span className={cn("mt-[7px] mb-[5px] block h-[5px] rounded-full", bar)} />
            <span className={cn("rounded-full border px-2 py-[4px] font-mono text-[13px] min-[720px]:text-[11.5px] leading-none whitespace-nowrap", tag)}>
              {branch.status}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CosmosFrame({ frameRef }: { frameRef?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={frameRef}
      className="min-w-0 rounded-[22px] border border-line bg-surface/85 p-5 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.7)] sm:p-6"
    >
      <p className="sr-only">
        A run as cosmos shows it. Three messages, each marked with who wrote it: one by an agent ({authors[0]}), one by
        Rover writing as an agent ({authors[1]}) and one by Rover itself ({authors[2]}). Beside them, the two tries from the
        point the run went back to: one {rolledBack.status}, one {completed.status}. Under them, the record of the
        change: {record.op}, {record.outcome}.
      </p>
      <div aria-hidden="true">
        <div className="grid gap-6 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:gap-0">
          <ul className="flex flex-col gap-5 sm:pr-6">
            {authors.map((author) => (
              <Message key={author} author={author} />
            ))}
          </ul>
          <div className="border-t border-line pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
            <Tries />
          </div>
        </div>
        <p className="mt-6 flex flex-wrap items-baseline gap-x-3 border-t border-line pt-4 font-mono text-[13px] leading-none">
          <span className="text-fg">{record.op}</span>
          <span className="text-ok">{record.outcome}</span>
        </p>
      </div>
    </div>
  );
}

export function Cosmos({ frameRef }: { frameRef?: Ref<HTMLDivElement> }) {
  return (
    <section id="cosmos" aria-labelledby="cosmos-title" className="relative scroll-mt-16 pt-[12vh] pb-[16vh] max-[719px]:pt-[6vh]">
      <div className="mx-auto grid w-full max-w-[1120px] min-w-0 gap-10 px-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-center lg:gap-16">
        <div className="min-w-0">
          <h2 id="cosmos-title" className={TITLE}>
            Read every run in cosmos.
          </h2>
          <p className={BODY}>
            Upload a run and your team can read it together, with comments on any message and the two versions of every
            rewind side by side.
          </p>
        </div>
        <div className="flex min-w-0 flex-col">
          <CosmosFrame frameRef={frameRef} />
          <Terminal lines={[commands.upload]} className="mt-4" />
          <Button href={links.cosmos} variant="secondary" className="mt-8 self-start">
            cosmos on GitHub
          </Button>
        </div>
      </div>
    </section>
  );
}
