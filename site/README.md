# Rover landing page

The landing page for Rover, the automated auditor for multi-agent evaluations, ending at cosmos, where a team
reads the runs. This folder is self-contained: its own `package.json`, no imports from the rest of the
repository, and nothing else in the repository depends on it.

Vite, React 18, TypeScript and Tailwind v4. Animation is `motion` and a scroll-scrubbed canvas stage; the two shaders are raw WebGL.

## Commands

```bash
npm ci
npm run dev      # dev server
npm run build    # type-check, then build to dist/
```

`npm run preview` serves the built `dist/`.

## Where things live

- `src/lib/facts.ts`: every fact and number on the page, with its sources. The scene and the copy read from
  here and nowhere else. Do not add a number that is not in those sources.
- `src/lib/links.ts`: the outbound links.
- `src/styles/index.css`: the colour and font tokens (the cosmos dark theme, `@theme static`, so canvas code can
  read them at runtime). Components use token colours only.
- `src/sections/`: `Hero`, `Journey` (the pinned world and its copy column), `Cosmos`, `Footer`.
- `src/scene/`: the one world the journey happens in.
  - `Stage.tsx`: the stage, one WebGL ground (`gl.ts`, `worldShader.ts`) under a 2D overlay, and its loop.
  - `story.ts`: story time (one unit is one viewport of scroll), the beats and their rest points.
  - `world.ts`, `camera.ts`, `frame.ts`, `draw.ts`, `math.ts`: the valley, the camps and roads, the camera,
    and the drawing helpers.
  - `fallbackGround.ts`: the contour map drawn on the 2D overlay when WebGL is not available.
  - `beats/`: one layer per beat (base, rumour, levels, fork, sky), run in order every frame.
  - `copy/`: the DOM controls and lists that sit in or beside the copy column (the rumour toggle, the
    levels, the operations, the ledger, the rollback button and the rover handle, L2).
  - `store.ts`, `hooks.ts`: the reader's controls shared by the DOM and the loop; `typography.ts`: the copy's type.
- `src/components/`: the horizon shader, the star field, the nav and the button.
- `shots/` (gitignored): `final/` holds the current screenshots, `desktop-NN.png` and `phone-NN.png` at
  0.6-viewport scroll steps, plus `desktop-full.png` and `phone-full.png`.
- `src/figures/Command.tsx`: a command that copies on press.

## 21st.dev components

Adapted to this project's tokens, each keeping its header comment:

- Shader Sky by radiumcoders, in `src/components/HorizonShader.tsx` (also credited in `src/scene/worldShader.ts`,
  whose sky follows it): https://21st.dev/@radiumcoders/components/shader-sky
- Gravity Stars by educalvolpz, in `src/components/StarField.tsx` (the cosmos ending):
  https://21st.dev/@educalvolpz/components/gravity-stars

Named as the reference, but its code could not be fetched, so the file is written from scratch:

- Interfaces Button by jshguo (`src/components/ui/Button.tsx`):
  https://21st.dev/@jshguo/components/interfaces-button

### To fetch next

Code fetching is refused today: the daily quota of 2 is spent until 00:00 UTC. These are the references named
by the directions and judges, to fetch and adapt later, and where each one goes:

1. Scroll 01 by felipemenezes098, id 18041, https://21st.dev/@felipemenezes098/components/scroll-01. The sticky
   stage with stepped copy: `src/sections/Journey.tsx` (copy layer and step opacity). Take the structure, not
   its image swap. It is already named in Journey's header comment.
2. Scroll-Linked Video Scrubber by pulkitxm, id 19344,
   https://21st.dev/@pulkitxm/components/scroll-linked-video-scrubber. Pin-and-scrub progress mapping and a
   clean unpin: `src/scene/hooks.ts` `readStoryTime` and the Stage loop.
3. Topographic Lines by infiniterraetincelle (PrequelUI Animate), id 47562,
   https://21st.dev/@infiniterraetincelle/components/topographic-lines. A Canvas2D marching-squares contour
   map: the no-WebGL ground in `src/scene/fallbackGround.ts`.
4. Filmstrip Scrub by rmahammad, id 29384, https://21st.dev/@rmahammad/components/filmstrip-scrub. A
   spring-loaded playhead with `role="slider"` keyboard behaviour: reference for `RoverHandle` in
   `src/scene/copy/ForkControls.tsx`.

Not to use: Sticky Content Wrapper (id 26064) and Story scroll (id 12461), which bring GSAP; the neon isoline
and glowing contour backgrounds (ids 35927, 46722); CelestialOrrery (id 7999); Orbital Hero Section (id 23953),
because rings and orbits are cut.

## Checks before a change ships

- `npm run build` passes.
- No horizontal scroll at 390 px.
- One world stage: two WebGL contexts in all (the hero's and the world's; the star field is 2D), and the
  stage's loop stops once the track is off screen and in a hidden tab.
- Every anchor (`#team` to `#l2`) lands on its beat's rest with the copy fully shown, also when the page is
  opened cold on it (`Journey.tsx` jumps there once the anchors are placed) and when it comes back from the
  back/forward cache.
- One horizon at the handoff: scrolling from the hero into the journey, frame by frame, never shows two. The
  stage replays the hero's lift with the same time-based ease (`HorizonShader.tsx`, `Stage.tsx`), and the
  hero's land takes no pointer parallax, since the stage carries its ridges on below its edge.
- With `prefers-reduced-motion`, there is no loop: each beat is one complete still, and each shader draws one frame.
- Without WebGL, the hero falls back to a CSS gradient and the overlay still draws the map, roads, camps and labels.
- Every beat's copy stays in the reading order (opacity only, never `inert` or `visibility`), so a screen reader
  reads all six beats; only the visible beat takes the pointer, and Tab into a hidden beat scrolls to it first.
  Every fact drawn on a canvas is also in the DOM.
- One unit of length for the journey: story time, the anchors, the track and the pinned box are all in
  `innerHeight` (never `svh`), so they agree on iOS Safari with its toolbars hidden.
