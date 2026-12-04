# Rover landing page

The landing page for Rover, the automated auditor for multi-agent evaluations, ending at cosmos, where a team
reads the runs. This folder is self-contained: its own `package.json`, no imports from the rest of the
repository, and nothing else in the repository depends on it.

Vite, React 18, TypeScript and Tailwind v4. Animation is `motion`; the two shaders are raw WebGL.

## Commands

```bash
npm ci
npm run dev      # dev server
npm run build    # type-check, then build to dist/
```

`npm run preview` serves the built `dist/`.

## Where things live

- `src/lib/facts.ts`: every fact and number on the page, with its sources. A figure reads from here and
  nowhere else. Do not add a number that is not in those sources.
- `src/lib/links.ts`: the outbound links.
- `src/styles/index.css`: the colour and font tokens (the cosmos dark theme). Components use token colours only.
- `src/sections/`: `Hero`, `Journey` (the road and its five stops), `Cosmos`, `Footer`.
- `src/figures/`: one figure per stop.
- `src/components/`: the horizon shader, the star field, the road, the rover, the nav and the small UI kit.

## 21st.dev components

Adapted to this project's tokens:

- Shader Sky by radiumcoders, in `src/components/HorizonShader.tsx`:
  https://21st.dev/@radiumcoders/components/shader-sky
- Gravity Stars by educalvolpz, in `src/components/StarField.tsx`:
  https://21st.dev/@educalvolpz/components/gravity-stars

Followed as a pattern, with the code written here:

- Along path by motion.dev, for the rover on the road (`src/sections/Journey.tsx`, `src/components/Rover.tsx`):
  https://21st.dev/@motiondotdev/components/motion-along-path
- Svg follow scroll by reuno-ui, for the drawn trail (`src/components/Road.tsx`):
  https://21st.dev/@reuno-ui/components/svg-follow-scroll

Named as the reference, but their code could not be fetched, so these files are written from scratch:

- Segmented Control by ddoemonn (`src/components/ui/Segmented.tsx`):
  https://21st.dev/@ddoemonn/components/segmented-control
- Interfaces Button by jshguo (`src/components/ui/Button.tsx`):
  https://21st.dev/@jshguo/components/interfaces-button

## Checks before a change ships

- `npm run build` passes.
- No horizontal scroll at 390 px.
- With `prefers-reduced-motion`, the rover parks and each shader draws one still frame.
- Without WebGL, the hero falls back to a CSS gradient.
