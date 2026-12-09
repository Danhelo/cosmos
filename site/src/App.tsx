import { useRef } from "react";

import { HorizonShader } from "./components/HorizonShader";
import { Nav } from "./components/Nav";
import { StarField } from "./components/StarField";
import { Cosmos } from "./sections/Cosmos";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { Journey } from "./sections/Journey";
import { Start } from "./sections/Start";
import { HERO_OVERLAP, START_OVERLAP, START_OVERLAP_PHONE } from "./scene/story";

export function App() {
  // The cosmos frame: the stars thin out behind it, so its fine lines stay sharp.
  const frame = useRef<HTMLDivElement>(null);
  return (
    <>
      {/* The page's one sky: fixed behind everything; the hero sits on it and the stage's ground lies over it. */}
      <HorizonShader />
      {/* First in the Tab order, before the bar and the hero. */}
      <a
        href="#start"
        className="sr-only rounded-full bg-ink text-[16px] font-medium text-bg focus:not-sr-only focus:fixed focus:top-2.5 focus:left-1/2 focus:-translate-x-1/2 focus:z-[60] focus:inline-flex focus:min-h-11 focus:items-center focus:px-5"
      >
        Skip to start
      </a>
      <Nav />
      <main>
        <Hero />
        {/* The journey starts over the hero's foot (story.ts HERO_OVERLAP of its height, min 640px), so the
            stage is already pinned while the hero's lower half leaves; its ground stays clear until TAKEOVER. */}
        <div style={{ marginTop: `calc(max(640px, 100svh) * -${HERO_OVERLAP})` }}>
          <Journey />
        </div>
        {/* One star field behind Start and cosmos, with no mask at either end: it meets the pinned box's field
            (CosmosNight) as bare points on the same page-coloured sky, so there is no line where they meet. It
            runs only while on screen and stands still under reduced motion (StarField). */}
        {/* Start rises START_OVERLAP of a viewport into the track's last screen, so its headline arrives as the
            night finishes (story.ts: the sky reaches the page colour before then). Its star field still begins
            at the track's foot, where the pinned box's field ends. */}
        {/* On a phone it rises further (START_OVERLAP_PHONE), so no screen of bare sky opens after the example. */}
        <div
          className="relative isolate mt-[calc(var(--start-rise)*-100svh)] min-[720px]:mt-[calc(var(--start-rise-wide)*-100svh)]"
          style={{ "--start-rise": START_OVERLAP_PHONE, "--start-rise-wide": START_OVERLAP } as React.CSSProperties}
        >
          <div className="absolute inset-x-0 bottom-0 -z-10 top-[calc(var(--start-rise)*100svh)] min-[720px]:top-[calc(var(--start-rise-wide)*100svh)]">
            <StarField quiet={frame} />
          </div>
          <Start />
          <Cosmos frameRef={frame} />
        </div>
      </main>
      <Footer />
    </>
  );
}
