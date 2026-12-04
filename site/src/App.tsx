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
        <Journey />
        <Cosmos />
      </main>
      <Footer />
    </>
  );
}
