import { HorizonShader } from "./components/HorizonShader";
import { Nav } from "./components/Nav";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { Journey } from "./sections/Journey";

export function App() {
  return (
    <>
      {/* The page's one sky: fixed behind everything; the hero sits on it and the stage's ground lies over it. */}
      <HorizonShader />
      <Nav />
      <main>
        <Hero />
        {/* The journey starts over the hero's foot (24% of its height, min 640px), so the stage is already
            pinned while the hero's last quarter leaves; its ground stays clear until then. */}
        <div style={{ marginTop: "calc(max(640px, 100svh) * -0.24)" }}>
          <Journey />
        </div>
      </main>
      <Footer />
    </>
  );
}
