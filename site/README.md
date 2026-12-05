# Rover landing page

The landing page for Rover, the automated auditor for multi-agent evaluations. It reads like a devtool page:
the value line, the problem in a researcher's own terms, what Rover does, one audit with its real numbers, why
the evidence can be trusted, how to start, and cosmos, where a team reads the runs. This folder is self-contained: its own `package.json`, no imports from the rest of the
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

The page, top to bottom: `Hero` (the value line), then `Journey`, one pinned world of about ten viewports in
six beats: `problem` (agents work in teams, evals test them one at a time), `rover` (what Rover is), `claim`,
`spread` and `rewind` (one audit, worked through: the planted claim, who adopted it with and without Rover, the
rollback), `record` (every touch is recorded), ending in the night. Then two ordinary sections, `Start` (clone, set up and the
scripted run, as a terminal that scrolls inside itself on a phone) and `Cosmos`, and the `Footer`. The track starts over the hero's lower half
(`story.ts` `HERO_OVERLAP`) and the stage takes over at `TAKEOVER`, so the camps come in straight after the
hero's words.

- `src/lib/facts.ts`: every fact, number, name and command on the page, with its sources (including the plain
  words for authors and two operations, and build-time checks such as the thirteen operations). The scene and the
  copy read from here and nowhere else. Do not add a number that is not in those sources.
- `src/lib/links.ts`: the outbound links.
- `src/styles/index.css`: the colour and font tokens (the cosmos dark theme, `@theme static`, so canvas code can
  read them at runtime). Components use token colours only.
- `src/sections/`: `Hero` (the name, one line, one button over the sky), `Journey` (the pinned world and its copy
  column, one article per beat; the words are final and checked against `facts.ts` at build time), `Start` (the
  commands that run a first audit, as a terminal), `Cosmos` (an ordinary section: a quiet frame of a run in
  cosmos and its upload line), `Footer` (the project links).
- `src/components/HorizonShader.tsx`: the page's one sky, a fixed opaque WebGL canvas behind everything. Its state
  is `src/scene/skyState.ts`: the stage writes it and draws it in the same frame as the ground; off the stage it
  follows the hero's scroll itself, and below the track (`sky.end`, written by Journey) it is the page colour.
- `src/scene/`: the one world the journey happens in.
  - `Stage.tsx`: the stage, one WebGL ground (`gl.ts`, `worldShader.ts`: ground only, premultiplied, clear above
    the horizon, its fog drawn as transparency so far off the sky canvas shows through) under a 2D overlay, its
    loop, and `fitMap`, which keeps the map in the room the copy leaves. `fitPlan` (camera.ts) says which camps
    to fit at each moment and blends two sets across a change, so the framing never jumps. Each pixel has one
    sky: the sky canvas always draws, and the ground only adds over it with alpha, coming in over a soft feather
    below the horizon, so no straight edge can appear where the two meet. To check, multiply the ground's colour
    by red, build, sweep `hero` and the first viewport, and run `scripts/edges.py <dir> red`.
  - `story.ts`: story time (one unit is one viewport of scroll), the six beats and their rests, the named
    `MOMENTS` every layer times itself by (including the night exit after the record copy), the copy windows
    (at each change of beat the words cross-fade over a few pixels of scroll, so no position
    shows the map without words; the record copy leaves with its picture as Start rises), `START_OVERLAP` (Start rises into the track's last
    screen, so its headline arrives as the night ends), `turnAt` (one round of the team's turns) and
    `tracksL` (the rover's tracks).
  - `world.ts`: the valley in ground units: the camps, the two channel roads (Alice only on the upper one, Dave
    only on the lower one, across the ravine and its bridge), the approach, the fork and the tracks.
  - `camera.ts`: one camera; its pose is a monotone cubic through `POSE_KEYS`, holding still for 0.1 either side
    of every rest. On phone the picture sits under the copy.
  - `frame.ts`: the per-frame contract between the stage and the layers (camps, lights, roads and how much of
    each is drawn, rover, the fork's progress, the boxes the DOM follows).
  - `draw.ts`: the shared marks, drawn from frame state only: `drawCamp` (tent, lantern, rim, flicker, bench
    lamp, stones (a ring on desktop, a countable row under the tent on phone), and the name, which never moves and turns Rover violet with the rim), `drawLight` and `lightColour` (team
    white, claim amber, Rover violet), `drawRoads`, `drawRover`, and the token colours (`ink`).
  - `fallbackGround.ts`: the contour map drawn on the 2D overlay when WebGL is not available.
  - `beats/`: the layers, run in order every frame (`index.ts`): `base` (defaults, roads, camps, lights),
    `imagine` and `worry` (together the `problem` beat: the camps light, one round of turns, Carol alone on the
    test bench, then the ghost paths of what a team does that a one-agent test never shows), `arrive` (the
    `rover` beat: the beams, the switchbacks, the park), `claim` (Rover takes Alice's voice: the violet rim and
    name, and her next light, amber with a violet core), `spread` (who adopted it, with the toggle), `rewind`
    (the fork), `tracks` (the `record` beat: the rover backs up its tracks, facing the way it came; each notch
    lifts into a card of this run's record in Plex Mono, beside the map on desktop and in the frame's empty foot
    on phone), and `night` (the world's exit after the record copy: the camera rises, the land darkens, the sky
    goes to the page colour). The fork's marker is a small flag, with no number.
  - `CosmosNight.tsx`: the star field in the pinned box, in by the same value the sky fades by.
  - `copy/`: the DOM controls that sit in or beside the copy column: `ConditionToggle` (Without Rover /
    With Rover) and `RewindControls` (the rewind button and the handle on the rover).
  - `store.ts`, `hooks.ts`: the reader's controls shared by the DOM and the loop; `typography.ts`: the copy's type.
- `src/components/`: the sky, the star field, the nav and the button.
- `src/figures/Terminal.tsx`: real commands as a terminal block, each line a button that copies it (never the
  `$`); on a narrow screen a long line wraps at a space, hanging under its first word.
- `scripts/`: the checks below (`layoutcheck.cjs`, `sweep.cjs`, `edges.py`). They need Playwright, and Pillow
  and NumPy for `edges.py`, none of which is a dependency of the site.
- `shots/` (gitignored): screenshots, and the cut files (`shots/old-src2/`, `shots/old-src3/`).

## 21st.dev components

Adapted to this project's tokens, each keeping its header comment:

- Shader Sky by radiumcoders, in `src/components/HorizonShader.tsx` (its ground colour below the horizon is the
  one `src/scene/worldShader.ts` paints): https://21st.dev/@radiumcoders/components/shader-sky
- Gravity Stars by educalvolpz, in `src/components/StarField.tsx` (the night and the Start and cosmos sections):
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
   spring-loaded playhead with `role="slider"` keyboard behaviour: reference for the handle in
   `src/scene/copy/RewindControls.tsx`.

Not to use: Sticky Content Wrapper (id 26064) and Story scroll (id 12461), which bring GSAP; the neon isoline
and glowing contour backgrounds (ids 35927, 46722); CelestialOrrery (id 7999); Orbital Hero Section (id 23953),
because rings and orbits are cut.

## Checks before a change ships

- `npm run build` passes.
- No horizontal scroll at 390 px.
- The copy column: on phone it sits on top and stays within 36% of the height (42% on screens under 700px tall;
  the scrim behind it) with the map in the room below, on desktop it is a 42% column, vertically centred. Two beats' copy never show together (one fades out before the
  next fades in), and nothing in a beat leaves the viewport:
  `node scripts/layoutcheck.cjs <port> 390 844` and `... 1440 900` (add `reduced` for reduced motion) against
  `npx vite preview --port <port>` (the script loads `/?probe`, a hook in `Stage.tsx` that leaves each frame's camp boxes on
  `window.__roverProbe`) sweep story time and fail on overlapping visible articles, an article or its controls
  off screen, sideways scroll, a wordless frame between the first copy and the record's exit (bar the hand-over at each boundary), phone copy past its share, or camp names
  that leave the frame, run under the copy or touch.
- Two WebGL contexts in all (the sky and the stage's ground; the star field is 2D), and the stage's loop stops
  once the track is off screen and in a hidden tab.
- One sky: the ground canvas never draws sky, and it comes in over its whole area, never behind an edge. Tint
  the ground's output red (`gl_FragColor` at the end of `worldShader.ts`) for a moment, run
  `PORT=<port> node scripts/sweep.cjs <dir> 1440 900 hero` and `... end` (and at 390 844), and
  `python3 scripts/edges.py <dir> red` must find no row that jumps over 90% of its width; then remove the tint.
  (`StarField.tsx`'s own star tints are colours, not this check.)
- The camera never pops: it is one curve, and only a jump of more than a viewport (an anchor) may snap.
- Every beat anchor (`#problem` to `#record`) lands on its beat's rest with the copy fully shown, also
  when the page is opened cold on it (`Journey.tsx` jumps there once the anchors are placed) and when it comes
  back from the back/forward cache. `#start` and `#cosmos` are ordinary sections, and opened cold the sky
  behind them is the page colour.
- With `prefers-reduced-motion`, there is no loop: each beat is one complete still (once the night rises, the night),
  and each shader draws one frame. The team's lights sit at mid-road.
- Without WebGL, the sky falls back to a CSS gradient and the overlay still draws the map, roads, camps and names.
- Every beat's copy stays in the reading order (opacity only, never `inert` or `visibility`), so a screen reader
  reads every beat; only the visible beat takes the pointer, and Tab into a hidden beat scrolls to it first.
  Every fact drawn on a canvas is also in the DOM.
- One unit of length for the journey: story time, the anchors, the track and the pinned box are all in
  `innerHeight` (never `svh`), so they agree on iOS Safari with its toolbars hidden.
