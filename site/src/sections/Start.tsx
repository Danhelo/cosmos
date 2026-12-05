/*
 * Start, an ordinary section after the world unpins: the headline, the sentence, the GitHub button, then the
 * free path as a terminal: clone, set up, the scripted run (facts.ts commands; ma-auto-evals README and
 * AGENTS.md: "no network, no cost", and each run writes logs/live/<run>/, whose logs Inspect's viewer opens).
 * The star field behind it is App.tsx's, shared with the cosmos section.
 */
import { Button } from "@/components/ui/Button";
import { Terminal } from "@/figures/Terminal";
import { commands } from "@/lib/facts";
import { links } from "@/lib/links";
import { BODY, TITLE } from "@/scene/typography";

export function Start() {
  return (
    <section id="start" aria-labelledby="start-title" className="relative scroll-mt-16 pt-[2vh] pb-[12vh]">
      <div className="mx-auto grid w-full max-w-[1120px] min-w-0 gap-10 px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center lg:gap-16">
        <div className="min-w-0">
          <h2 id="start-title" className={TITLE}>
            Run your first audit.
          </h2>
          <p className={BODY}>
            Clone the code and run these four lines. The scripted run needs no key and costs nothing. It writes the run
            to <code className="font-mono text-[0.92em] text-fg">{commands.logs}</code>, where Inspect&rsquo;s viewer
            opens it.
          </p>
          <Button href={links.rover} className="mt-8">
            Rover on GitHub
          </Button>
        </div>
        <Terminal lines={[commands.clone, commands.enter, commands.setup, commands.audit]} />
      </div>
    </section>
  );
}
