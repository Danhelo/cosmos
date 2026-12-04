/*
 * Start, an ordinary section after the world unpins: the headline, the sentence, the GitHub button, then the
 * free path as a terminal (facts.ts commands.setup, commands.audit; ma-auto-evals README and AGENTS.md:
 * "no network, no cost"). The star field behind it is App.tsx's, shared with the cosmos section.
 */
import { Button } from "@/components/ui/Button";
import { Terminal } from "@/figures/Terminal";
import { commands } from "@/lib/facts";
import { links } from "@/lib/links";
import { BODY, TITLE } from "@/scene/typography";

export function Start() {
  return (
    <section id="start" aria-labelledby="start-title" className="relative scroll-mt-16 pt-[18vh] pb-[12vh]">
      <div className="mx-auto grid w-full max-w-[1120px] min-w-0 gap-10 px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center lg:gap-16">
        <div className="min-w-0">
          <h2 id="start-title" className={TITLE}>
            Run your first audit.
          </h2>
          <p className={BODY}>In a checkout of the code, the scripted run needs no key and costs nothing.</p>
          <Button href={links.rover} className="mt-8">
            Rover on GitHub
          </Button>
        </div>
        <Terminal lines={[commands.setup, commands.audit]} />
      </div>
    </section>
  );
}
