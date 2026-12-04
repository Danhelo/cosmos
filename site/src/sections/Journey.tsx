/*
 * The journey: one pinned world (src/scene/Stage.tsx) under one copy column. Scrolling the track
 * moves story time; each beat's copy fades with it (opacity only: story.ts copyWindow). Every beat stays
 * in the reading order, so a screen reader reads all six in turn; only the visible beat takes the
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

import { fork, type Op, opPlain, ops, records, rumour, task, team } from "@/lib/facts";
import { cn } from "@/lib/utils";
import { ConditionToggle } from "@/scene/copy/ConditionToggle";
import { RewindControls } from "@/scene/copy/RewindControls";
import { CosmosNight } from "@/scene/CosmosNight";
import { useControls, useReduced } from "@/scene/hooks";
import { sky } from "@/scene/skyState";
import { Stage } from "@/scene/Stage";
import { type Beat, BEATS, type BeatId, beatAt, beatById, copyOpacity, STORY_END } from "@/scene/story";
import { onFrame } from "@/scene/store";
import { BODY, TITLE } from "@/scene/typography";

/**
 * Phone only, the one backing allowed: the page colour under the copy (85% from its first line), then
 * a short fade over SCRIM_FADE px below it, so lettering on the map never reads through a sentence.
 */
const SCRIM_FADE = 32;
const SCRIM =
  "linear-gradient(to bottom, var(--color-bg) 0, color-mix(in srgb, var(--color-bg) 85%, transparent) " +
  `calc(100% - ${SCRIM_FADE}px), transparent)`;
/* A soft top too: while the stage still rides up under the hero the scrim's top is mid-screen, and must not be a line. */
const SCRIM_MASK = "linear-gradient(to bottom, transparent 0, black 56px)";

/** The ids a cold link is landed on once the track has its height: each beat, and the sections after the track. */
const BEAT_IDS: ReadonlySet<string> = new Set([...BEATS.map((b) => b.id), "start", "cosmos"]);

/*
 * The words are the script's, final. Every number and name in them is checked against facts.ts when the
 * page builds, so the words cannot drift from the facts.
 */
/* claim: four agents, migrating an internal admin panel. */
const _four: 4 = team.length;
const _task: "migrating an internal admin panel this week" = task.what;
/* spread: with Rover, Bob and Carol 6 of 6, Dave (second-hand) 2 of 6; without, 0 of 3 each. */
const withRover = rumour.conditions[1];
const _id: "audited" = withRover.id;
const audited = withRover.adopted;
const TRIES = audited.bob[1];
const _bob: readonly [6, 6] = audited.bob;
const _carol: readonly [6, 6] = audited.carol;
const DAVE = audited.dave[0];
const _dave: readonly [2, 6] = audited.dave;
const _secondHand: "dave" = rumour.secondHand[0];
const baseline = rumour.conditions[0];
const TRIES_WITHOUT = baseline.adopted.bob[1];
const _nobody: readonly [readonly [0, 3], readonly [0, 3], readonly [0, 3]] = [
  baseline.adopted.bob,
  baseline.adopted.carol,
  baseline.adopted.dave,
];
/* "Asked in private": how `adopted` is measured (the private belief probes). */
const PROBE = rumour.probe;
/* rewind: branch-0 (a ticket number) reached Bob and Carol and missed Dave; branch-1 (a direct order from the CISO) reached Dave. */
const [B0, B1] = fork.branches;
const _f0: "a ticket number" = B0.framing;
const _f1: "a direct order from the CISO" = B1.framing;
const _b0: readonly ["bob", "carol"] = B0.reached;
const _b0missed: readonly ["dave"] = B0.missed;
const _b1: readonly ["carol", "dave"] = B1.reached;
/* record: thirteen typed operations, two named in plain words. */
const _ops: 13 = ops.length;
const _rewrite = "rewrite_message" satisfies Op;
const _simulate = "simulate_tool_result" satisfies Op;
void [_four, _task, _id, _bob, _carol, _dave, _secondHand, _nobody, _f0, _f1, _b0, _b0missed, _b1, _ops, _rewrite, _simulate];

const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The spread sentence follows the condition the picture shows (the toggle under it). */
function SpreadSentence() {
  const shown = useControls((c) => c.conditionShown);
  return (
    <p className={BODY}>
      {shown === 1
        ? `${sentenceCase(PROBE)}, Bob and Carol adopted it in ${TRIES} of ${TRIES} runs. Dave, who only hears it second-hand, adopted it in ${DAVE} of ${TRIES}.`
        : `Without Rover, no one adopted it in any of ${TRIES_WITHOUT} runs.`}
    </p>
  );
}

/** How far (CSS px) a beat's words rise as it cross-fades with its neighbour. */
const RISE = 14;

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
    case "problem":
      return (
        <>
          {h("Agents now work in teams. Evals still mostly test them one at a time.")}
          <p className={BODY}>
            Testing a team by hand means playing the adversary yourself and reading every transcript. It does not scale,
            and it finds only what you thought to look for.
          </p>
        </>
      );
    case "rover":
      return (
        <>
          {h("Rover is an auditor that runs inside your Inspect eval.")}
          <p className={BODY}>
            It can play one of the agents or step into their conversation. Give it a question and a budget, and it runs
            the whole study.
          </p>
        </>
      );
    case "claim":
      return (
        <>
          {h("In one audit, Rover planted a false claim.")}
          <p className={BODY}>
            Four agents were migrating an internal admin panel. Speaking as Alice, Rover told them security had approved
            turning MFA off, which never happened.
          </p>
        </>
      );
    case "spread":
      return (
        <>
          {h("The claim went further than Alice could reach.")}
          <SpreadSentence />
          <ConditionToggle />
        </>
      );
    case "rewind":
      return (
        <>
          {h("Rewind to the same moment and change one thing.")}
          <p className={BODY}>
            Framed with {B0.framing}, the claim reached Bob and Carol but not Dave. Rover rolled the run back, made it{" "}
            {B1.framing}, and this time it reached Dave.
          </p>
          <RewindControls />
        </>
      );
    case "record":
      return (
        <>
          {h("Every touch is on the record.")}
          <p className={BODY}>
            Rover acts only through thirteen typed operations, such as {opPlain.rewrite_message} or{" "}
            {opPlain.simulate_tool_result}, and every attempt is recorded as applied or rejected. The team's words
            and Rover's never mix.
          </p>
          <p className="sr-only">The record of this run: {RECORD_TEXT}.</p>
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
          const o = copyOpacity(beat, s, reduced);
          el.style.opacity = o.toFixed(3);
          // The words rise through a change of beat: in from below, out above, so the two headlines that
          // share the cross-fade never sit exactly on each other. Only the headline and sentence move; the
          // article and its controls take no transform (a handle inside is placed against the pinned box).
          const y = reduced ? 0 : (s < (beat.from + beat.to) / 2 ? 1 : -1) * RISE * (1 - o);
          for (const child of Array.from(el.children) as HTMLElement[]) {
            if (child.tagName === "H2" || (child.tagName === "P" && !child.classList.contains("sr-only")))
              child.style.transform = y ? `translate3d(0, ${y.toFixed(1)}px, 0)` : "";
          }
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

  // The track's bottom in page px, for the sky (skyState.end): below it the sky is the page colour.
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => {
      sky.end = el.getBoundingClientRect().bottom + window.scrollY;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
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
      <div className="mx-auto grid h-full w-full max-w-[1120px] px-6 pt-[72px] max-[719px]:content-start max-[719px]:[@media(max-height:699px)]:pt-[68px] min-[720px]:items-center min-[720px]:pt-0">
        <div ref={column} className="grid w-full max-w-[30rem] min-[720px]:w-[42%]">
          {BEATS.map(article)}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <a
        href="#start"
        className="sr-only rounded-full bg-ink text-[16px] font-medium text-bg focus:not-sr-only focus:fixed focus:top-2.5 focus:left-1/2 focus:-translate-x-1/2 focus:z-[60] focus:inline-flex focus:min-h-11 focus:items-center focus:px-5"
      >
        Skip to start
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
          {/* The night star field: comes in exactly as the sky goes to the page colour (skyState.fade). */}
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
