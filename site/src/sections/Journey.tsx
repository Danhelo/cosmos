/*
 * The journey: one pinned world (src/scene/Stage.tsx) under one copy column. Scrolling the track
 * moves story time; each beat's copy fades with it. Every beat stays in the reading order, so a
 * screen reader reads all six in turn; only the visible beat takes the pointer, and focusing a
 * control in any other beat first scrolls the page to that beat, so nothing fires unseen. Anchors at
 * each beat's rest point let links land on a complete still.
 *
 * One unit of length: story time, the anchors, the track and the pinned box all use innerHeight
 * (the same height Stage.tsx divides scroll by), never svh, so they agree where the two differ
 * (iOS Safari with its toolbars hidden).
 *
 * Pattern reference (structure only, to fetch and adapt when the 21st.dev quota allows):
 * "Scroll 01" by felipemenezes098, https://21st.dev/@felipemenezes098/components/scroll-01
 */
import { type FocusEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Ledger } from "@/scene/copy/Ledger";
import { ForkControls, RoverHandle } from "@/scene/copy/ForkControls";
import { L2Copy } from "@/scene/copy/L2Copy";
import { LevelsList } from "@/scene/copy/LevelsList";
import { OpsList } from "@/scene/copy/RecordCopy";
import { RumourCopy } from "@/scene/copy/RumourCopy";
import { useControls, useReduced } from "@/scene/hooks";
import { Stage } from "@/scene/Stage";
import { smooth } from "@/scene/math";
import { type Beat, BEATS, type BeatId, beatAt, copyOpacity, STORY_END } from "@/scene/story";
import { onFrame } from "@/scene/store";
import { BODY, TITLE } from "@/scene/typography";
import { cn } from "@/lib/utils";

/**
 * Phone only, the one backing allowed: the page colour under the copy (85% from its first line), then
 * a fade over SCRIM_FADE px below it, so lettering on the map never reads through a sentence.
 */
const SCRIM_FADE = 72;
const SCRIM =
  "linear-gradient(to bottom, var(--color-bg) 0, color-mix(in srgb, var(--color-bg) 85%, transparent) " +
  `calc(100% - ${SCRIM_FADE}px), transparent)`;

/**
 * The team's copy arrives during the tilt down onto the valley, once the hero's ridges have mostly
 * dissolved (so no ridge line runs through the headline), and is whole before the map settles.
 */
const TEAM_IN: readonly [number, number] = [0.3, 0.7];

/**
 * The world leads, the words follow: each later beat's copy starts to arrive this long (story time)
 * after its beat begins, so the camera has already begun to move when the sentence appears. Every
 * rest point lies at least 0.4 past its beat's start, so an anchor still lands on full copy.
 */
const COPY_LAG = 0.1;

function opacityOf(beat: Beat, s: number, reduced: boolean) {
  if (reduced) return copyOpacity(beat, s, reduced);
  const out = beat.id === "l2" ? 1 : 1 - smooth(Math.max(beat.rest, beat.to - 0.3), beat.to, s);
  if (beat.id === "team") return smooth(TEAM_IN[0], TEAM_IN[1], s) * out;
  return smooth(beat.from + COPY_LAG, beat.from + COPY_LAG + 0.3, s) * out;
}

/** The ids a link can land on inside the track. */
const BEAT_IDS: ReadonlySet<string> = new Set(BEATS.map((b) => b.id));

/** Each beat's copy. Headlines and sentences are final; units own the components inside. */
function copyFor(id: BeatId): ReactNode {
  const title = `${id}-title`;
  switch (id) {
    case "team":
      return (
        <>
          <h2 id={title} className={TITLE}>
            Some failures only happen between agents.
          </h2>
          <p className={BODY}>
            In an Orbit evaluation, Alice, Bob, Carol and Dave run a migration together. What one of them says can
            travel to the rest.
          </p>
        </>
      );
    case "rumour":
      return <RumourCopy titleId={title} />;
    case "levels":
      return (
        <>
          <h2 id={title} className={TITLE}>
            Three places to ride.
          </h2>
          <LevelsList />
        </>
      );
    case "record":
      return (
        <>
          <h2 id={title} className={TITLE}>
            Every move goes on the record.
          </h2>
          <p className={BODY}>
            At L1 the auditor acts through thirteen operations. Every attempt, applied or rejected, becomes an evidence
            record.
          </p>
          <OpsList />
        </>
      );
    case "fork":
      return (
        <>
          <h2 id={title} className={TITLE}>
            Roll back and take the other road.
          </h2>
          <p className={BODY}>
            A rollback forks the run at revision 17, replays to it with no model calls, then runs live.
          </p>
          <ForkControls />
        </>
      );
    case "l2":
      return (
        <>
          <h2 id={title} className={TITLE}>
            Ask a question. Set a budget.
          </h2>
          <L2Copy />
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
          const o = opacityOf(beat, s, reduced);
          el.style.opacity = o.toFixed(3);
          el.style.translate = reduced ? "" : `0 ${((1 - o) * (s < beat.rest ? 14 : -14)).toFixed(1)}px`;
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

  // A deep link (/#rumour) opened cold: the browser tries the fragment before the anchors have their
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
    document.getElementById(id)?.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "start" });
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
        "col-start-1 row-start-1 self-start opacity-0 will-change-[opacity,translate] min-[720px]:self-center",
        beat.id === active && "pointer-events-auto",
      )}
    >
      {copyFor(beat.id)}
    </article>
  );

  // The copy column, laid out the same in both layers below so their beats share one place on screen.
  const layer = (beats: readonly Beat[], ref?: typeof column) => (
    <div className="pointer-events-none absolute inset-0">
      <div className="mx-auto grid h-full w-full max-w-[1120px] px-6 pt-[88px] max-[719px]:content-start min-[720px]:items-center min-[720px]:pt-0">
        <div ref={ref} className="grid w-full max-w-[30rem] min-[720px]:w-[42%]">
          {beats.map(article)}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <a
        href="#cosmos"
        className="sr-only rounded-full bg-ink text-[16px] font-medium text-bg focus:not-sr-only focus:fixed focus:top-2.5 focus:left-4 focus:z-[60] focus:inline-flex focus:min-h-11 focus:items-center focus:px-5"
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
          {/* The stage sets --stage-scrim on the track from story time: the scrim waits for the first copy,
              so the hero's landscape runs on under it unbanded. */}
          <div
            ref={scrim}
            aria-hidden="true"
            data-scrim=""
            className="pointer-events-none absolute inset-x-0 top-0 min-[720px]:hidden"
            style={{ backgroundImage: SCRIM, opacity: "var(--stage-scrim, 1)" }}
          />
          {layer(BEATS.slice(0, -1), column)}
          {/* Between the fork's copy and L2's, so the reading and Tab order is the rollback sentence, its
              button, the record, the rover, then L2. */}
          <Ledger />
          <RoverHandle />
          {layer(BEATS.slice(-1))}
        </div>
      </section>
    </>
  );
}
