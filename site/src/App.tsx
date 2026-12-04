import { useRef } from "react";

import { HorizonShader } from "./components/HorizonShader";
import { Nav } from "./components/Nav";
import { StarField } from "./components/StarField";
import { Cosmos } from "./sections/Cosmos";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { Journey } from "./sections/Journey";
import { Start } from "./sections/Start";
import { HERO_OVERLAP } from "./scene/story";

export function App() {
  // The cosmos frame: the stars thin out behind it, so its fine lines stay sharp.
  const frame = useRef<HTMLDivElement>(null);
  return (
    <>
      {/* The page's one sky: fixed behind everything; the hero sits on it and the stage's ground lies over it. */}
      <HorizonShader />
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
        <div className="relative isolate">
          <StarField className="-z-10" quiet={frame} />
          <Start />
          <Cosmos frameRef={frame} />
        </div>
      </main>
      <Footer />
    </>
  );
}
