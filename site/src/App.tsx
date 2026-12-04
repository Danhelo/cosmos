import { Nav } from "./components/Nav";
import { Cosmos } from "./sections/Cosmos";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { Journey } from "./sections/Journey";

export function App() {
  return (
    <>
      <Nav />
      <main>
        <Hero />
        {/* The journey starts over the hero's dusk foot (24% of its height, min 640px), so the stage can
            carry the hero's horizon on below its edge with no band of empty night between them. */}
        <div style={{ marginTop: "calc(max(640px, 100svh) * -0.24)" }}>
          <Journey />
        </div>
        <Cosmos />
      </main>
      <Footer />
    </>
  );
}
