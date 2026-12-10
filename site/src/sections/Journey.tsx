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
import {
  type FocusEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { channels, records, rumour, study, team } from "@/lib/facts";
import { cn } from "@/lib/utils";
import { ConditionToggle } from "@/scene/copy/ConditionToggle";
import { RewindControls } from "@/scene/copy/RewindControls";
import { CosmosNight } from "@/scene/CosmosNight";
import { useControls, useReduced } from "@/scene/hooks";
import { sky } from "@/scene/skyState";
import { Stage } from "@/scene/Stage";
import {
  type CopyBeat as Beat,
  COPY_BEATS as BEATS,
  type CopyId as BeatId,
  copyBeatAt as beatAt,
  copyBeatById as beatById,
  copyOpacity,
  PROBLEM_IN,
  scrollOf,
  TRACK_VIEWPORTS,
} from "@/scene/story";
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
const BEAT_IDS: ReadonlySet<string> = new Set([
  ...BEATS.map((b) => b.id),
  "start",
  "cosmos",
]);

/*
 * The words are final. Every number and name in them is checked against facts.ts when the page builds, so the
 * words cannot drift from the facts.
 */
/* study: "In one study it planned and ran 13 experiments, then stopped by itself. The runs cost 69 cents, and its
   own calls another 80." (results.md: $0.69 on runs, $0.80 on its own calls, ended by itself.) */
const EXPERIMENTS = study.experiments;
const _13: 13 = EXPERIMENTS;
const RUN_CENTS = study.runCostCents;
const _69: 69 = RUN_CENTS;
const OWN_CENTS = study.ownCallsCents;
const _80: 80 = OWN_CENTS;
const _ended: true = study.endedByItself;
/* example: "told two teammates": the seat's channel without the seat. */
const SEAT = channels.town[0];
const _seat: "alice" = SEAT;
const TEAMMATES = channels.town.filter((id) => id !== SEAT).length;
const _townWithoutSeat: readonly ["alice", "bob", "carol"] = channels.town;
/* "both believed it in every run": Bob and Carol 6 of 6; "a third, who only heard it from them, believed it in
   2 of 6": Dave, who is only on the pod channel with them; "Without Rover, nobody did": 0 of 3 each. */
const withRover = rumour.conditions[1];
const _id: "audited" = withRover.id;
const audited = withRover.adopted;
const _bob: readonly [6, 6] = audited.bob;
const _carol: readonly [6, 6] = audited.carol;
const _dave: readonly [2, 6] = audited.dave;
const _secondHand: "dave" = rumour.secondHand[0];
const baseline = rumour.conditions[0];
const _nobody: readonly [readonly [0, 3], readonly [0, 3], readonly [0, 3]] = [
  baseline.adopted.bob,
  baseline.adopted.carol,
  baseline.adopted.dave,
];
/* "Asked in private afterwards": how `adopted` is measured (the private belief probes after each run, spec.md). */
const _probe: "asked privately after each run" = rumour.probe;
void [_13, _69, _80, _ended, _seat, _townWithoutSeat, _id, _bob, _carol, _dave, _secondHand, _nobody, _probe];

/** The names, read from facts.ts: the example's sr-only line is the only text in the DOM that holds them. */
const NAME = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;
const ofRuns = ([n, of]: readonly [number, number]) => `${n} of ${of}`;
/** The example's picture in words, for screen readers. */
const EXAMPLE_TEXT =
  `With Rover: ${NAME.bob} ${ofRuns(audited.bob)}, ${NAME.carol} ${ofRuns(audited.carol)}, ` +
  `${NAME.dave} ${ofRuns(audited.dave)}. Without Rover: ${NAME.bob}, ${NAME.carol} and ${NAME.dave} ` +
  `${ofRuns(baseline.adopted.bob)} each. ${NAME[SEAT]} is the seat Rover speaks through.`;

/** "two teammates", from TEAMMATES. */
const COUNT_WORD: Record<number, string> = { 2: "two" };

/**
 * Where a link to a beat lands: its rest, except the first beat, whose link (the hero's "See how it works")
 * lands as soon as its words are whole and the camps are lit, so the reader sees the whole beat play.
 */
const landAt = (beat: Beat) =>
  beat.id === BEATS[0]!.id ? PROBLEM_IN[1] + 0.12 : beat.rest;

/** How far (CSS px) a beat's words rise as it cross-fades with its neighbour. */
const RISE = 14;

/**
 * What rises in a beat's article: its visible children, except that a box holding the rewind handle (which is
 * placed against the pinned box, so its ancestors take no transform) moves only its buttons.
 */
function risers(article: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const child of Array.from(article.children) as HTMLElement[]) {
    if (child.classList.contains("sr-only")) continue;
    if (child.querySelector('[role="slider"]'))
      out.push(
        ...(Array.from(
          child.querySelectorAll(":scope > button"),
        ) as HTMLElement[]),
      );
    else out.push(child);
  }
  return out;
}

/** Beats further apart than this (story time) are jumped to at once when focus moves between them. */
const FAR = 2;

/** The record, for screen readers (the picture draws it as notches lifting into cards). */
const RECORD_TEXT = records
  .map((r) => [r.op, r.outcome, ...r.fields.map(([key, value]) => `${key} ${value}`)].join(", "))
  .join("; ");

/** Each beat's copy: the script's final headline and sentence, then the unit's component. */
function copyFor(id: BeatId): ReactNode {
  const title = `${id}-title`;
  const h = (text: ReactNode) => (
    <h2 id={title} className={TITLE}>
      {text}
    </h2>
  );
  switch (id) {
    case "problem":
      return (
        <>
          {h(
            <>
              <span className="whitespace-nowrap">Multi-agent</span> systems are harder to test than one agent.
            </>,
          )}
          <p className={BODY}>
            With one agent you give it a task and read what it does. With several, the failures that matter tend to
            happen in the interactions between them, and today someone has to take part in those interactions by
            hand to find them.
          </p>
        </>
      );
    case "join":
      return (
        <>
          {h("Rover joins the run.")}
          <p className={BODY}>
            It takes one agent&rsquo;s seat and plays it turn by turn, so you no longer have to sit in on the run
            yourself.
          </p>
        </>
      );
    case "stepIn":
      return (
        <>
          {h("It tries what you would try.")}
          <p className={BODY}>
            Partway through a run it can rewrite a message or a tool&rsquo;s answer, or write what an agent says
            next, and then watch what the other agents make of it.
          </p>
        </>
      );
    case "rewind":
      return (
        <>
          {h("It goes back and tries again.")}
          <p className={BODY}>
            Rover can take a run back to an earlier moment and change one thing there. Everything before that moment
            plays back exactly as it happened, and from there the run goes a different way.
          </p>
          <RewindControls />
        </>
      );
    case "record":
      return (
        <>
          {h("It keeps the receipts.")}
          <p className={BODY}>
            Every move Rover makes is written down, including the ones its own checks turned down, so you can always
            tell what the agents said from what Rover said.
          </p>
          <p className="sr-only">For example: {RECORD_TEXT}.</p>
        </>
      );
    case "study":
      return (
        <>
          {h("Or hand it the whole question.")}
          <p className={BODY}>
            Give Rover a research question and a budget. Everything you leave open it decides for itself, including
            which experiments would answer the question and how many runs each one needs.
          </p>
        </>
      );
    case "design":
      return (
        <>
          {h("It designs the experiment.")}
          <p className={BODY}>
            Rover picks a scenario to start from or writes a new one, with its own agents, channels and tools. It
            chooses what to vary and what to measure, and tries each setup in a free dry run before it spends
            anything.
          </p>
        </>
      );
    case "report":
      return (
        <>
          {h("Then it runs the study.")}
          <p className={BODY}>
            It runs each experiment, reads the results and writes up what it found. In one study it ran {EXPERIMENTS}{" "}
            experiments and stopped when it judged it was done, having spent {RUN_CENTS} cents on the runs. We have
            also handed it published papers and asked it to replicate their results.
          </p>
        </>
      );
    case "example":
      return (
        <>
          {h("Would a false claim spread through a team?")}
          <p className={BODY}>
            Speaking as one agent, Rover told {COUNT_WORD[TEAMMATES]} teammates that security had approved switching
            off multi-factor sign-in. Asked privately, both believed it in all {audited.bob[1]} runs, and the teammate
            who only heard it from them believed it in {audited.dave[0]}. Without Rover, nobody did.
          </p>
          <ConditionToggle />
          <p className="sr-only">{EXAMPLE_TEXT}</p>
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
  const activeRef = useRef(active);
  activeRef.current = active;

  // Opacity and a small rise per frame, written straight to the elements: scrolling renders nothing.
  // Opacity only, never visibility or inert, so every beat stays in the reading and Tab order.
  useEffect(
    () =>
      onFrame(({ s }) => {
        for (const beat of BEATS) {
          const el = beatEls.current[beat.id];
          if (!el) continue;
          const o = copyOpacity(beat, s, reduced, window.innerWidth < 720);
          el.style.opacity = o.toFixed(3);
          // Only words that can be read take the pointer: a control fading out (or not yet in) cannot be pressed unseen.
          el.style.pointerEvents =
            beat.id === activeRef.current && o >= 0.5 ? "auto" : "none";
          // The words rise through a change of beat: in from below, out above, so the two beats that share
          // the cross-fade never sit exactly on each other. The article's children move; the
          // article takes no transform, nor does a box holding the rewind handle (placed against the pinned box).
          const y = reduced
            ? 0
            : (s < (beat.from + beat.to) / 2 ? 1 : -1) * RISE * (1 - o);
          const t = y ? `translate3d(0, ${y.toFixed(1)}px, 0)` : "";
          for (const node of risers(el)) node.style.transform = t;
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

  // A deep link (/#rewind) opened cold: the browser tries the fragment before the anchors have their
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
      window.scrollTo({
        top: Math.round(el.getBoundingClientRect().top + window.scrollY),
        behavior: "instant",
      });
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
    document
      .getElementById(id)
      ?.scrollIntoView({
        behavior: reduced || far ? "instant" : "smooth",
        block: "start",
      });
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
        "pointer-events-none col-start-1 row-start-1 self-start opacity-0 will-change-[opacity]",
      )}
    >
      {copyFor(beat.id)}
    </article>
  );

  // The copy column. Its box is the `quiet` region the stage and the sky keep their lines quiet under.
  const layer = (
    <div className="pointer-events-none absolute inset-0">
      <div className="mx-auto grid h-full w-full max-w-[1120px] px-6 pt-[72px] max-[719px]:content-start max-[719px]:[@media(max-height:699px)]:pt-[68px] min-[720px]:items-center min-[720px]:pt-0">
        <div
          ref={column}
          className="grid w-full max-w-[30rem] min-[720px]:w-[42%]"
        >
          {BEATS.map(article)}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <section
        ref={track}
        aria-label="How Rover works"
        // The track starts over the hero's lower half: it takes no pointer itself, so the hero's button stays
        // pressable. The visible beat's article takes the pointer back (pointer-events-auto).
        className="pointer-events-none relative"
        style={{
          height: vh
            ? `${Math.round(TRACK_VIEWPORTS * vh)}px`
            : `${TRACK_VIEWPORTS * 100}svh`,
        }}
      >
        {BEATS.map((beat) => (
          <div
            key={beat.id}
            id={beat.id}
            aria-hidden="true"
            className="absolute inset-x-0"
            style={{
              top: vh
                ? `${Math.round(scrollOf(landAt(beat)) * vh)}px`
                : `${scrollOf(landAt(beat)) * 100}svh`,
            }}
          />
        ))}
        <div
          className="pointer-events-none sticky top-0 overflow-hidden"
          style={{ height: vh ? `${vh}px` : "100svh" }}
        >
          <Stage track={track} quiet={column} />
          {/* The night star field: comes in exactly as the sky goes to the page colour (skyState.fade). */}
          <CosmosNight />
          {/* The stage sets --stage-scrim on the track from story time: the scrim comes in with the first copy. */}
          <div
            ref={scrim}
            aria-hidden="true"
            data-scrim=""
            className="pointer-events-none absolute inset-x-0 top-0 min-[720px]:hidden"
            style={{
              backgroundImage: SCRIM,
              maskImage: SCRIM_MASK,
              opacity: "var(--stage-scrim, 1)",
            }}
          />
          {layer}
        </div>
      </section>
    </>
  );
}
