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
  - `beats/`: one layer per beat (base, rumour, levels, fork, sky), run in order every frame.
  - `copy/`: the DOM controls and lists that sit in or beside the copy column (the rumour toggle, the
    levels, the operations, the ledger, the rollback button and the rover handle, L2).
  - `store.ts`, `hooks.ts`: the reader's controls shared by the DOM and the loop; `typography.ts`: the copy's type.
- `src/components/`: the horizon shader, the star field, the nav and the button.
- `src/figures/Command.tsx`: a command that copies on press.

## 21st.dev components

Adapted to this project's tokens:

- Shader Sky by radiumcoders, in `src/components/HorizonShader.tsx` (and the world shader's sky):
  https://21st.dev/@radiumcoders/components/shader-sky
- Gravity Stars by educalvolpz, in `src/components/StarField.tsx`:
  https://21st.dev/@educalvolpz/components/gravity-stars

Named as the reference, but their code could not be fetched, so these files are written from scratch:

- Interfaces Button by jshguo (`src/components/ui/Button.tsx`):
  https://21st.dev/@jshguo/components/interfaces-button

Patterns to fetch and adapt when the 21st.dev quota allows (the code here follows the idea only):

- Scroll 01 (id 18041), for the pinned track and its anchors (`src/sections/Journey.tsx`):
  https://21st.dev/@felipemenezes098/components/scroll-01
- Scroll-Linked Video Scrubber (id 19344), for story time scrubbed by scroll (`src/scene/Stage.tsx`):
  https://21st.dev/@pulkitxm/components/scroll-linked-video-scrubber
- Topographic Lines (id 47562), for the contour ground (`src/scene/worldShader.ts`):
  https://21st.dev/@infiniterraetincelle/components/topographic-lines
- Filmstrip Scrub (id 29384), for the rover handle's drag along the road (`src/scene/copy/ForkControls.tsx`):
  https://21st.dev/@rmahammad/components/filmstrip-scrub

## Checks before a change ships

- `npm run build` passes.
- No horizontal scroll at 390 px.
- One world stage: two WebGL contexts in all (the hero's and the world's; the star field is 2D), and the
  stage's loop stops once the track is off screen and in a hidden tab.
- Every anchor (`#team` to `#l2`) lands on its beat's rest with the copy fully shown.
- With `prefers-reduced-motion`, there is no loop: each beat is one complete still, and each shader draws one frame.
- Without WebGL, the hero falls back to a CSS gradient and the overlay still draws the map, roads, camps and labels.
- Only the visible beat's controls take focus; every fact drawn on a canvas is also in the DOM.
