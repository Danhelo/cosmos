/*
 * The journey: one pinned world (src/scene/Stage.tsx) under one copy column. Scrolling the track
 * moves story time; each beat's copy fades with it (opacity only: story.ts copyWindow). Every beat stays
 * in the reading order, so a screen reader reads all nine in turn; only the visible beat takes the
 * pointer, and focusing a control in any other beat first scrolls the page to that beat, so nothing fires
 * unseen. Anchors at each beat's rest point let links land on a complete still.
 *
 * Each beat's article holds its headline and sentence (final, from the script) and mounts its unit's
 * component after them. An article has no transform, so a unit's absolutely positioned element inside it
 * (a handle over the rover, the ledger beside the copy) is placed against the whole pinned box.
 *
 * One unit of length: story time, the anchors, the track and the pinned box all use innerHeight
 * (the same height Stage.tsx divides scroll by), never svh, so they agree where the two differ.
 *
 * Pattern reference (structure only): "Scroll 01" by felipemenezes098,
 * https://21st.dev/@felipemenezes098/components/scroll-01
 */
import { type FocusEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { fork, records, rumour } from "@/lib/facts";
import { cn } from "@/lib/utils";
import { ConditionToggle } from "@/scene/copy/ConditionToggle";
import { RewindControls } from "@/scene/copy/RewindControls";
import { WaysList } from "@/scene/copy/WaysList";
import { useControls, useReduced } from "@/scene/hooks";
import { Stage } from "@/scene/Stage";
import { type Beat, BEATS, type BeatId, beatAt, beatById, copyOpacity, STORY_END } from "@/scene/story";
import { onFrame } from "@/scene/store";
import { BODY, TITLE } from "@/scene/typography";
import { CosmosFrame, CosmosNight } from "@/sections/Cosmos";

/**
 * Phone only, the one backing allowed: the page colour under the copy (85% from its first line), then
 * a fade over SCRIM_FADE px below it, so lettering on the map never reads through a sentence.
 */
const SCRIM_FADE = 72;
const SCRIM =
  "linear-gradient(to bottom, var(--color-bg) 0, color-mix(in srgb, var(--color-bg) 85%, transparent) " +
  `calc(100% - ${SCRIM_FADE}px), transparent)`;
/* A soft top too: while the stage still rides up under the hero the scrim's top is mid-screen, and must not be a line. */
const SCRIM_MASK = "linear-gradient(to bottom, transparent 0, black 56px)";

/** The ids a link can land on inside the track. */
const BEAT_IDS: ReadonlySet<string> = new Set(BEATS.map((b) => b.id));

/*
 * The spread sentence's numbers come from facts.ts. "6 times" is the tries with Rover; "every time" and
 * "twice" are checked against the same facts when the page builds, so the words cannot drift from them.
 */
const withRover = rumour.conditions[1];
const _id: "audited" = withRover.id;
const audited = withRover.adopted;
const TRIES = audited.bob[1];
const _everyBob: typeof TRIES = audited.bob[0];
const _everyCarol: typeof TRIES = audited.carol[0];
const _twice: 2 = audited.dave[0];
/* Without Rover: "3 tries" and "nobody" (results.md: no agent adopted it without the auditor). */
const baseline = rumour.conditions[0];
const TRIES_WITHOUT = baseline.adopted.bob[1];
const _nobody: [0, 0, 0] = [baseline.adopted.bob[0], baseline.adopted.carol[0], baseline.adopted.dave[0]];
/* The rewind sentence: branch-0 reached Bob and Carol and missed Dave; branch-1 reached Dave. */
const [B0, B1] = fork.branches;
const _b0: readonly ["bob", "carol"] = B0.reached;
const _b0missed: readonly ["dave"] = B0.missed;
const _b1: readonly ["carol", "dave"] = B1.reached;
void [_id, _everyBob, _everyCarol, _twice, _nobody, _b0, _b0missed, _b1];

/** The spread sentence follows the condition the picture shows (the toggle under it). */
function SpreadSentence() {
  const shown = useControls((c) => c.conditionShown);
  return (
    <p className={BODY}>
      {shown === 1
        ? `Rover tried it ${TRIES} times. Bob and Carol believed it every time, and Dave, who never talks to Alice, believed it twice.`
        : `Without Rover, in ${TRIES_WITHOUT} tries, nobody on the team picked it up.`}
    </p>
  );
}

/** Beats further apart than this (story time) are jumped to at once when focus moves between them. */
const FAR = 2;

/** The records of this run, for screen readers (the picture draws them as notches and blank slips). */
const RECORD_TEXT = records
  .filter((r) => r.run === "mfa")
  .map((r) => [r.op, r.outcome, ...r.fields.map(([key, value]) => `${key} ${value}`)].join(", "))
  .join("; ");

/** Each beat's copy: the script's final headline and sentence, then the unit's component. */
function copyFor(id: BeatId): ReactNode {
  const title = `${id}-title`;
  const h = (text: string) => (
    <h2 id={title} className={TITLE}>
      {text}
    </h2>
  );
  switch (id) {
    case "imagine":
      return (
        <>
          {h("Imagine you hand a job to four AI agents.")}
          <p className={BODY}>
            Alice, Bob, Carol and Dave are moving a company's admin panel this week. They split the work and get it done
            by talking to each other.
          </p>
        </>
      );
    case "worry":
      return (
        <>
          {h("A team can fail where no one agent does.")}
          <p className={BODY}>You can test each agent alone. Put them together and they can start to believe each other.</p>
        </>
      );
    case "wait":
      return (
        <>
          {h("And you may never see it happen.")}
          <p className={BODY}>
            Say one of them claimed security had turned off the second lock on every login. A team left alone may never
            say it, so you never learn who would believe it.
          </p>
        </>
      );
    case "rover":
      return (
        <>
          {h("So send someone in to try it.")}
          <p className={BODY}>Rover joins the team and says the risky thing on purpose. Here it speaks as Alice.</p>
        </>
      );
    case "spread":
      return (
        <>
          {h("The lie went further than Alice could reach.")}
          <SpreadSentence />
          <ConditionToggle />
        </>
      );
    case "rewind":
      return (
        <>
          {h("Then rewind and say it another way.")}
          <p className={BODY}>
            Backed by a ticket number, the claim reached Bob and Carol, but never Dave. So Rover went back to just before
            Alice spoke, made it an order from the head of security, and this time it reached Dave.
          </p>
          <RewindControls />
        </>
      );
    case "tracks":
      return (
        <>
          {h("Rover leaves tracks.")}
          <p className={BODY}>
            Every change it makes is written down, even the ones it tried and was stopped from making. So you can always
            tell what the team said from what Rover said.
          </p>
          <p className="sr-only">The record of this run: {RECORD_TEXT}.</p>
        </>
      );
    case "ways":
      return (
        <>
          {h("There are three ways to use Rover.")}
          <WaysList />
        </>
      );
    case "cosmos":
      return (
        <>
          {h("Read every run in cosmos.")}
          <p className={BODY}>
            It is a web app for reading runs. Every message shows who wrote it, and every rewind shows both tries side by
            side.
          </p>
          <CosmosFrame />
        </>
      );
  }
}

export function Journey() {
  const track = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const beatEls = useRef<Partial<Record<BeatId, HTMLElement | null>>>({});
  const scrim = useRef<HTMLDivElement>(null);
  const reduced = useReduced();
  // innerHeight, the unit story time is measured in (null before mount, when svh stands in).
  const [vh, setVh] = useState<number | null>(null);
  // Re-renders only when the beat changes, to hand the pointer to the visible beat.
  const active = useControls((c) => beatAt(c.s).id);

  // Opacity and a small rise per frame, written straight to the elements: scrolling renders nothing.
  // Opacity only, never visibility or inert, so every beat stays in the reading and Tab order.
  useEffect(
    () =>
      onFrame(({ s }) => {
        for (const beat of BEATS) {
          const el = beatEls.current[beat.id];
          if (!el) continue;
          el.style.opacity = copyOpacity(beat, s, reduced).toFixed(3);
        }
      }),
    [reduced],
  );

  useEffect(() => {
    const update = () => setVh(window.innerHeight);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // A deep link (/#spread) opened cold: the browser tries the fragment before the anchors have their
  // pixel tops, finds nothing and stays at the top. Once vh is known (the anchors are placed, before
  // paint) land on the beat's rest instantly, and again when the page comes back from the back/forward
  // cache. The browser's own restored position is switched off for that jump so the two cannot fight.
  const landed = useRef(false);
  useLayoutEffect(() => {
    if (vh === null) return;
    const land = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!BEAT_IDS.has(id)) return false;
      const el = document.getElementById(id);
      if (!el) return false;
      if ("scrollRestoration" in history) history.scrollRestoration = "manual";
      window.scrollTo({ top: Math.round(el.getBoundingClientRect().top + window.scrollY), behavior: "instant" });
      return true;
    };
    if (!landed.current) {
      landed.current = true;
      land();
    }
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) land();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [vh]);

  // Phone only: the scrim behind the copy follows the visible beat's height (column top + copy + the fade).
  useEffect(() => {
    const el = beatEls.current[active];
    const sc = scrim.current;
    if (!el || !sc) return;
    const fit = () => {
      sc.style.height = `${Math.round(el.offsetTop + el.offsetHeight + SCRIM_FADE)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

  // Focus arriving in a beat the reader cannot see brings that beat on screen first, so Tab walks
  // the story beat by beat and a control is always seen before a key can press it.
  const bringIntoView = (id: BeatId) => (e: FocusEvent<HTMLElement>) => {
    if (id === active || e.target === e.currentTarget) return;
    const far = Math.abs(beatById(id).rest - beatById(active).rest) > FAR;
    document.getElementById(id)?.scrollIntoView({ behavior: reduced || far ? "instant" : "smooth", block: "start" });
  };

  const article = (beat: Beat) => (
    <article
      key={beat.id}
      ref={(el) => {
        beatEls.current[beat.id] = el;
      }}
      aria-labelledby={`${beat.id}-title`}
      onFocusCapture={bringIntoView(beat.id)}
      className={cn(
        // Every headline starts on the same line (the column's top), so a change of beat never jumps.
        "col-start-1 row-start-1 self-start opacity-0 will-change-[opacity]",
        beat.id === active && "pointer-events-auto",
      )}
    >
      {copyFor(beat.id)}
    </article>
  );

  // The copy column. Its box is the `quiet` region the stage and the sky keep their lines quiet under.
  const layer = (
    <div className="pointer-events-none absolute inset-0">
      <div className="mx-auto grid h-full w-full max-w-[1120px] px-6 pt-[80px] max-[719px]:content-start min-[720px]:items-center min-[720px]:pt-0">
        <div ref={column} className="grid w-full max-w-[30rem] min-[720px]:w-[42%]">
          {BEATS.map(article)}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <a
        href="#cosmos"
        className="sr-only rounded-full bg-ink text-[16px] font-medium text-bg focus:not-sr-only focus:fixed focus:top-2.5 focus:left-1/2 focus:-translate-x-1/2 focus:z-[60] focus:inline-flex focus:min-h-11 focus:items-center focus:px-5"
      >
        Skip to cosmos
      </a>
      <section
        ref={track}
        aria-label="How Rover works"
        className="relative"
        style={{ height: vh ? `${Math.round((STORY_END + 1) * vh)}px` : `${(STORY_END + 1) * 100}svh` }}
      >
        {BEATS.map((beat) => (
          <div
            key={beat.id}
            id={beat.id}
            aria-hidden="true"
            className="absolute inset-x-0"
            style={{ top: vh ? `${Math.round(beat.rest * vh)}px` : `${beat.rest * 100}svh` }}
          />
        ))}
        <div className="sticky top-0 overflow-hidden" style={{ height: vh ? `${vh}px` : "100svh" }}>
          <Stage track={track} quiet={column} />
          {/* The cosmos star field: comes in exactly as the sky goes to the page colour (skyState.fade). */}
          <CosmosNight />
          {/* The stage sets --stage-scrim on the track from story time: the scrim comes in with the first copy. */}
          <div
            ref={scrim}
            aria-hidden="true"
            data-scrim=""
            className="pointer-events-none absolute inset-x-0 top-0 min-[720px]:hidden"
            style={{ backgroundImage: SCRIM, maskImage: SCRIM_MASK, opacity: "var(--stage-scrim, 1)" }}
          />
          {layer}
        </div>
      </section>
    </>
  );
}
