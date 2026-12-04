/*
 * The world stage: one sticky, full-viewport pair of canvases (WebGL ground and sky under a 2D
 * overlay) that every beat draws into. One WebGL context for the whole journey.
 *
 * The handoff: the journey's track starts over the hero's foot (App.tsx pulls it up by the foot's
 * height), and while the two overlap the stage is see-through there and its camera holds its horizon
 * exactly where the hero's horizon is on screen, drawing the hero's ridges with the hero's clock. So
 * the hero's landscape simply goes on below its edge, and once the hero has gone the camera tilts down
 * from that same horizon onto the valley.
 *
 * Time: the camera, the rover and the overlay follow a damped story time (a critically damped spring,
 * about 120 ms), so a notched wheel plays as motion rather than steps; the copy, focus and anchors
 * read the raw value. Jumps of more than a viewport (an anchor link) snap.
 *
 * Loop: runs only while the track is near the viewport, the tab is visible and motion is allowed. Once
 * nothing has moved for a moment it drops to an idle tick of about 18 frames a second, so the night keeps
 * breathing (twinkle, the land's slow drift, the headlights, the fires); scroll, the reader's controls
 * and resizes bring it back to full rate. Only the stage's rows on screen are shaded.
 * Under reduced motion there is no loop: one frame is drawn per scroll, resize or control change,
 * from story time snapped to the current beat's rest (a complete still per beat).
 * Without WebGL, or once its context is lost, the ground canvas is hidden behind a CSS night gradient
 * and the overlay draws the contour map itself, with every road, camp, tally and label.
 */
import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { LAYERS } from "./beats";
import { ledgerBox } from "./beats/fork";
import { type Camera, cameraAt, fovFor, heroLift, horizonAt, landAt, type Lead, pitchForHorizon, project } from "./camera";
import { approachPose } from "./beats/base";
import { drawRover } from "./draw";
import { drawFallbackGround, prepareFallbackGround } from "./fallbackGround";
import type { Frame, Viewport } from "./frame";
import { createFullscreenGl, MAX_DPR } from "./gl";
import { useInViewport, useReduced } from "./hooks";
import { clamp, smooth } from "./math";
import { BEATS, beatAt, forkFromScroll, MOMENTS, STORY_END, stillTime } from "./story";
import { controls, emit, emitFrame, subscribe } from "./store";
import { CAMP_ORDER, CAMPS, FORK_POINT, type Vec2 } from "./world";
import { WORLD_FRAG, WORLD_UNIFORMS } from "./worldShader";

const PHONE = 720;
/**
 * A frame budget: when the median gap between running frames over a window is above this (ms), drop
 * an octave and render at 0.75 scale. Slower than 30 Hz, so a display capped at 30 Hz (iOS Low Power)
 * is not taken for a slow machine. Gaps over WAKE_MS (the first frame after a wake, the idle tick) are
 * not counted. After UPGRADE_WINDOWS windows under FAST_MS, quality comes back, once.
 */
const SLOW_MS = 36;
const FAST_MS = 18;
const WAKE_MS = 50;
const WINDOW = 40;
const UPGRADE_WINDOWS = 3;
/** While nothing moves, the world keeps breathing (twinkle, headlights, fires, the land) at this rate (ms). */
const IDLE_FRAME_MS = 1000 / 18;
/** Story time's spring (rad/s): critically damped, settles in about 120 ms. */
const SPRING = 40;
/** The reader's rollback target is followed with this rate (1/s): about 70 ms behind a finger. */
const FOLLOW = 14;
/** After this long with nothing moving (ms), the loop drops to the idle rate. */
const IDLE_MS = 1200;
/** The hero's dusk foot (HorizonShader.tsx), as a share of its height; App.tsx overlaps the track by it. */
const HERO_FOOT = 0.24;
/** The hero's own constants (Hero.tsx): its lift at exit, the sky kept over the ridge, the clamp. */
const HERO_EXIT = 0.6;
const HERO_CLEAR_SKY = 64;
const HERO_RIDGE_RISE = 0.02;
/** The hero shader's clock starts at its still frame's time. */
const HERO_T0 = 24;
/** Phone: clearance (CSS px) the camps keep from the copy above and the ledger below. */
const PHONE_CLEAR = 20;
/** Clearance (CSS px) a camp's centre keeps above the ledger. */
const LEDGER_CLEAR = 40;
/** Desktop: clearance (CSS px) the camps and the fork keep from the frame's edges and the ledger. */
const DESK_CLEAR = 44;
/** During the tilt the rover never sinks below this screen height (viewport heights under the centre). */
const ROVER_FLOOR = { desktop: -0.36, phone: -0.4 } as const;
/** The points the map must show whole: the four camps and revision 17. */
const MAP_POINTS: readonly Vec2[] = [...CAMP_ORDER.map((id) => [CAMPS[id].x, CAMPS[id].y] as const), FORK_POINT];

type Page = {
  heroTop: number;
  heroH: number;
  /** The hero's resting horizon, as a share of its height from the bottom (Hero.tsx measures the same). */
  h0: number;
  trackTop: number;
};

/** Reads the hero's geometry once per layout, the way Hero.tsx sets its horizon. */
function readPage(track: HTMLElement): Page {
  const y = window.scrollY;
  const trackTop = track.getBoundingClientRect().top + y;
  const hero = document.getElementById("top");
  if (!hero) return { heroTop: 0, heroH: 0, h0: 0.3, trackTop };
  const heroH = hero.offsetHeight;
  const heroTop = hero.getBoundingClientRect().top + y;
  let h0 = 0.3;
  const actions = hero.querySelector<HTMLElement>('a[href="#team"]')?.parentElement ?? null;
  if (actions && heroH > 0) {
    let bottom = actions.offsetHeight;
    let node: HTMLElement | null = actions;
    while (node && node !== hero) {
      bottom += node.offsetTop;
      node = node.offsetParent as HTMLElement | null;
    }
    const room = 1 - (bottom + HERO_CLEAR_SKY) / heroH - HERO_RIDGE_RISE;
    h0 = Math.round(clamp(room, 0.1, 0.3) * 1000) / 1000;
  }
  return { heroTop, heroH, h0, trackTop };
}

/**
 * Keeps the map whole in the room it has. Phone: the copy sits on top, so the camps sit between the
 * copy column and the ledger, zooming out a little when they cannot fit and centred otherwise.
 * Desktop: the camps and revision 17 stay inside the frame and above the ledger when it is shown
 * under them (the record and the fork); the camera moves only as far as it must.
 */
function fitMap(cam: Camera, v: Viewport, weight: number) {
  if (weight <= 0.001) return cam;
  const W = v.width;
  const H = v.height;
  const clear = v.phone ? PHONE_CLEAR : DESK_CLEAR;
  const top = v.phone ? v.quiet.y + v.quiet.h + PHONE_CLEAR : DESK_CLEAR;
  const lb = ledgerBox;
  const ledgerOn = lb.opacity > 0.05 && lb.h > 0;
  let c = cam;
  // Zoom out until the span fits (each pass corrects for the last), then shift once.
  for (let i = 0; i < 6; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    let left = Infinity;
    let right = -Infinity;
    for (const [x, y] of v.phone ? MAP_POINTS.slice(0, 4) : MAP_POINTS) {
      const p = project(c, W, H, x, y);
      if (!p) return cam;
      lo = Math.min(lo, p.y);
      hi = Math.max(hi, p.y);
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
    }
    // The ledger counts only where it lies under the map (on the phone it always spans the width).
    const under = ledgerOn && (v.phone || (lb.x < right + 60 && lb.x + lb.w > left - 60));
    // A camp keeps its whole mark (tent, fire, tally) clear of the ledger: the base layer hides a camp
    // whose centre comes within 24 px of it.
    const bottom = Math.min(H - clear, under ? lb.y - LEDGER_CLEAR : H - clear);
    const span = hi - lo;
    const room = Math.max(40, bottom - top);
    if (span > room + 1 && i < 5) {
      c = { ...c, z: c.z * (1 + (span / room - 1) * weight) };
      continue;
    }
    // Phone: centre the camps in the room. Desktop: only bring back what lies outside it.
    const shift = v.phone ? (top + bottom) / 2 - (lo + hi) / 2 : hi > bottom ? bottom - hi : lo < top ? top - lo : 0;
    c = { ...c, sy: c.sy - (shift / H) * weight };
    break;
  }
  return c;
}

/**
 * During the tilt down onto the valley, the camera keeps the rover in frame: if the keyframed camera
 * would leave it below `floor` (viewport heights under the centre), the camera stands back along the
 * road until it sits there, so the rover drives into Alice's camp in view as the map settles.
 */
function keepRover(cam: Camera, ry: number, floor: number): Camera {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const dy = ry - cam.y;
  const rz = -cam.z;
  const zc = dy * cp - rz * sp;
  if (zc < 0.05) return cam;
  const v = (dy * sp + rz * cp) / zc / cam.fov + cam.sy;
  if (v >= floor) return cam;
  // Solve for the ground distance that puts the rover at the floor: (d sp - z cp) = t fov (d cp + z sp).
  const t = floor - cam.sy;
  const den = sp - t * cam.fov * cp;
  if (den <= 1e-3) return cam;
  const d = (cam.z * cp + t * cam.fov * cam.z * sp) / den;
  return { ...cam, y: ry - d };
}

export function Stage({ track, quiet }: { track: RefObject<HTMLElement | null>; quiet: RefObject<HTMLElement | null> }) {
  const glRef = useRef<HTMLCanvasElement>(null);
  const ovRef = useRef<HTMLCanvasElement>(null);
  const reduced = useReduced();
  // Only while some of the track is on screen (a hair inside, so a track that merely touches the
  // viewport edge, above cosmos, runs no loop). The first frame is drawn on mount.
  const near = useInViewport(track, "-2px 0px");
  const [failed, setFailed] = useState(false);
  /** Draws one frame; true while something is still moving. */
  const drawRef = useRef<(full?: boolean) => boolean>(() => false);

  useEffect(() => {
    const glCanvas = glRef.current;
    const ov = ovRef.current;
    const trackEl = track.current;
    if (!glCanvas || !ov || !trackEl) return;
    const ctx = ov.getContext("2d");
    if (!ctx) return;
    let alive = true;

    const engine = createFullscreenGl(glCanvas, WORLD_FRAG, WORLD_UNIFORMS, {
      extensions: ["OES_standard_derivatives"],
      alpha: true,
      // Never show a dead canvas: hide it at once (not a render later) and let the overlay draw the map.
      onLost: () => {
        glCanvas.style.visibility = "hidden";
        prepareFallbackGround();
        setFailed(true);
        drawRef.current();
      },
      onRestored: () => {
        glCanvas.style.visibility = "";
        setFailed(false);
        drawRef.current();
      },
    });
    setFailed(engine === null);
    // Without WebGL the overlay draws the contour map itself; trace it once, now.
    if (!engine) prepareFallbackGround();

    let viewport: Viewport = { width: 1, height: 1, phone: false, quiet: { x: 0, y: 0, w: 0, h: 0 } };
    let page: Page = { heroTop: 0, heroH: 0, h0: 0.3, trackTop: 0 };
    let octaves = 5;
    // The frame-time check: gaps between running frames (ms), and windows passed fast since a downgrade.
    const gaps = new Float32Array(WINDOW);
    let gapN = 0;
    let fastWindows = 0;
    let upgraded = false;
    // Story time's unit: the track's own height over its length in viewports (Journey.tsx sets it), so
    // the stage and the track can never disagree on what one viewport of scroll is.
    let unit = window.innerHeight || 1;
    // Reused every frame: the camps' uniform and the active layers.
    const campsU = new Float32Array(12);
    const active: (typeof LAYERS)[number][] = [];
    let last = performance.now();
    let clock = 0;
    let ridgeClock = 0;
    let forkShown = 0;
    let scrollCond: 0 | 1 = 0;
    // The damped story time and its velocity, and the hero's own eased lift (replayed here).
    let sd: number | null = null;
    let sv = 0;
    let heroProg = 0;
    let lastScene = NaN;
    let scrim = "";

    const measure = () => {
      const parent = ov.parentElement;
      if (!parent) return;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      ov.width = Math.max(1, Math.round(w * dpr));
      ov.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const q = quiet.current?.getBoundingClientRect();
      const box = parent.getBoundingClientRect();
      viewport = {
        width: w,
        height: h,
        phone: w < PHONE,
        quiet: q ? { x: q.left - box.left, y: q.top - box.top, w: q.width, h: q.height } : { x: 0, y: 0, w: 0, h: 0 },
      };
      page = readPage(trackEl);
      unit = trackEl.offsetHeight > 0 ? trackEl.offsetHeight / (STORY_END + 1) : window.innerHeight || 1;
      engine?.resize();
      lastScene = NaN;
    };

    /** True while the loop is running at full rate (frames between wakes count toward the frame check). */
    let running = false;
    const draw = (full = false): boolean => {
      if (!alive) return false;
      running = full;
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!reduced) clock += dt;
      const W = viewport.width;
      const H = viewport.height;
      const vh = H || window.innerHeight || 1;
      const scrollY = window.scrollY;

      // Story time, unclamped below 0 while the stage slides in under the hero (-1 at the viewport's foot).
      const target = clamp((scrollY - page.trackTop) / unit, -1.5, STORY_END);
      const raw = Math.max(0, target);
      let moving = false;
      if (sd === null || reduced || Math.abs(target - sd) > 1) {
        sd = target;
        sv = 0;
      } else {
        // Exact step of a critically damped spring toward a target held for dt.
        const e = sd - target;
        const k = Math.exp(-SPRING * dt);
        const e1 = (e + (sv + SPRING * e) * dt) * k;
        sv = (sv - SPRING * (sv + SPRING * e) * dt) * k;
        sd = target + e1;
        if (Math.abs(e1) < 2e-4 && Math.abs(sv) < 2e-3) {
          sd = target;
          sv = 0;
        } else moving = true;
      }
      // Under reduced motion each beat is one still, but only once the stage is pinned: while it is still
      // coming in under the hero it shows the hero's own ridges and rover (the lead pose), never the map.
      const sCopy = reduced ? stillTime(raw) : raw;
      const sCam = reduced ? (target < 0 ? target : stillTime(raw)) : sd;
      const s = Math.max(0, sCam);
      const beat = beatAt(s);

      // The reader's controls hold only inside their beats (judged on the raw scroll, as the copy is).
      const rawBeat = beatAt(sCopy).id;
      if (rawBeat !== "record" && rawBeat !== "fork" && controls.forkTarget !== null) controls.forkTarget = null;
      const cond: 0 | 1 = sCopy < MOMENTS.rumourAudited[0] ? 0 : 1;
      if (cond !== scrollCond || rawBeat !== "rumour") {
        scrollCond = cond;
        if (controls.rumour !== null) controls.rumour = null;
      }
      const rumour = controls.rumour ?? cond;
      const forkTarget = controls.forkTarget ?? forkFromScroll(s);
      // Scroll drives f directly (already damped). The reader's target is followed closely, so a drag
      // keeps the rover under the finger and the button's own ease is not smoothed twice.
      if (reduced || controls.forkTarget === null) forkShown = forkTarget;
      else {
        forkShown += (forkTarget - forkShown) * (1 - Math.exp(-FOLLOW * dt));
        if (Math.abs(forkTarget - forkShown) < 1e-3) forkShown = forkTarget;
        else moving = true;
      }

      // The hero, replayed: its eased lift, where its horizon is on screen, and where its foot fades.
      const heroBottom = page.heroTop + page.heroH - scrollY;
      const heroShown = page.heroH > 0 && heroBottom > 0;
      const stageTop = Math.max(0, page.trackTop - scrollY);
      const s0 = page.heroH > 0 ? clamp((page.heroTop + page.heroH - page.trackTop) / unit, 0, 0.5) : 0;
      const heroTarget = reduced ? 0 : HERO_EXIT * clamp((scrollY - page.heroTop) / Math.max(1, page.heroH));
      // The hero eases its progress by 0.14 a frame; the same here, per 60 Hz frame.
      heroProg = reduced ? heroTarget : heroProg + (heroTarget - heroProg) * (1 - Math.pow(0.86, dt * 60));
      if (Math.abs(heroTarget - heroProg) < 5e-4) heroProg = heroTarget;
      else moving = true;
      if (heroShown && !reduced) ridgeClock += dt;

      const phone = W < PHONE;
      const fov = fovFor(phone);
      const heroHorizon = (prog: number, heroTopOnScreen: number) =>
        heroTopOnScreen + page.heroH * (1 - (page.h0 - 1.15 * heroLift(prog)));
      const p0 = pitchForHorizon(heroHorizon(HERO_EXIT, -page.heroH) / vh, fov);
      const lead: Lead = {
        s0,
        p0: page.heroH > 0 ? p0 : 0.05,
        pitch: heroShown ? pitchForHorizon((heroHorizon(heroProg, page.heroTop - scrollY) - stageTop) / vh, fov) : null,
        prog: heroProg + (1 - HERO_EXIT) * smooth(s0, 0.85, sCam),
      };

      const land = landAt(s);
      let cam = cameraAt(sCam, phone, W / Math.max(1, H), lead);
      // The tilt keeps its protagonist: the rover on the approach road stays in frame until it parks.
      if (s < 1.4) {
        const q = approachPose(s);
        cam = keepRover(cam, q.y, phone ? ROVER_FLOOR.phone : ROVER_FLOOR.desktop);
      }
      cam = fitMap(cam, viewport, smooth(0.6, 1, land) * smooth(1.1, 1.5, cam.pitch));
      const sky = horizonAt(sCam, lead);
      const f: Frame = {
        s,
        t: reduced ? 0 : clock,
        reduced,
        beat: beat.id,
        viewport,
        cam,
        project: (x, y, z = 0) => project(cam, W, H, x, y, z),
        land,
        dusk: sky.dusk,
        fork: forkShown,
        rumour,
        rover: { path: null, l: 0, x: 0, y: 0, ang: 0, lift: 0, alpha: 0, live: true, reverse: false },
        warmth: { alice: 0, bob: 0, carol: 0, dave: 0 },
        ripple: { x: 0, y: 0, radius: 0, strength: 0 },
        reached: { alice: 0, bob: 0, carol: 0, dave: 0 },
      };
      active.length = 0;
      for (const layer of LAYERS) if (s >= layer.span[0] && s <= layer.span[1]) active.push(layer);
      for (const layer of active) layer.update?.(f);

      // Weak machines: one octave less and three quarters of the pixels; back once if it runs fast
      // again. Checked before drawing, since the resize clears the canvas and a cleared frame must never
      // be shown. Only gaps between running frames count (not a wake from idle, not the idle tick).
      const gap = dt * 1000;
      if (!reduced && engine && running && gap > 0 && gap < WAKE_MS) {
        gaps[gapN++] = gap;
        if (gapN === WINDOW) {
          gapN = 0;
          const median = Float32Array.from(gaps).sort()[WINDOW >> 1]!;
          if (octaves === 5 && median > SLOW_MS) {
            octaves = 4;
            engine.setQuality(0.75);
            fastWindows = 0;
          } else if (octaves === 4 && !upgraded) {
            fastWindows = median < FAST_MS ? fastWindows + 1 : 0;
            if (fastWindows >= UPGRADE_WINDOWS) {
              octaves = 5;
              upgraded = true;
              engine.setQuality(1);
            }
          }
        }
      }

      const gl = engine && engine.usable ? engine : null;
      if (gl) {
        const ps = gl.pixelScale;
        const q = viewport.quiet;
        // The stage is see-through over the hero's foot: clear at the foot's top, opaque 60% of the way down.
        // Under reduced motion too: the hero rests, its horizon is the one the lead pose holds, and the
        // rover in its foot is the stage's.
        const foot = HERO_FOOT * page.heroH;
        const clearAt = heroBottom - foot;
        const solidAt = heroBottom - 0.4 * foot;
        const toGl = (y: number) => (H - (y - stageTop)) * ps;
        const veil = heroShown ? [toGl(clearAt), toGl(solidAt)] : [1e6, 1e6 - 1];
        // Shade only the stage's rows that are on screen and not clear over the hero's foot: at the top
        // of the page that is the bottom quarter, not the whole canvas under the hero's own shader.
        const rowLo = Math.max(0, toGl(vh));
        const rowHi = Math.min(glCanvas.height, heroShown ? veil[0]! + 2 : glCanvas.height);
        for (let i = 0; i < 4; i++) {
          const id = CAMP_ORDER[i]!;
          campsU[i * 3] = CAMPS[id].x;
          campsU[i * 3 + 1] = CAMPS[id].y;
          campsU[i * 3 + 2] = f.warmth[id];
        }
        // The copy's hush follows the team's copy in (Journey.tsx TEAM_IN), so over the hero's foot the
        // two pictures of one horizon agree.
        const hush = smooth(0.08, 0.45, sCopy);
        gl.draw((g, u) => {
          g.uniform2f(u.u_res, glCanvas.width, glCanvas.height);
          g.uniform1f(u.u_px, ps);
          g.uniform1f(u.u_time, f.t);
          g.uniform3f(u.u_cam, cam.x, cam.y, cam.z);
          g.uniform1f(u.u_pitch, cam.pitch);
          g.uniform1f(u.u_fov, cam.fov);
          g.uniform2f(u.u_shift, cam.sx, cam.sy);
          g.uniform3fv(u.u_camps, campsU);
          g.uniform1f(u.u_dusk, f.dusk);
          g.uniform4f(u.u_ripple, f.ripple.x, f.ripple.y, f.ripple.radius, f.ripple.strength);
          g.uniform4f(u.u_quiet, q.x * ps, (H - q.y - q.h) * ps, q.w * ps, q.h * ps);
          g.uniform1f(u.u_land, f.land);
          g.uniform1f(u.u_octaves, octaves);
          g.uniform1f(u.u_ridgeT, HERO_T0 + ridgeClock);
          g.uniform1f(u.u_lift, sky.lift);
          g.uniform1f(u.u_ridge, sky.ridge);
          g.uniform2f(u.u_veil, veil[0]!, veil[1]!);
          g.uniform1f(u.u_exit, smooth(8.1, 8.45, s));
          g.uniform1f(u.u_hush, hush);
        }, [0, rowLo, glCanvas.width, rowHi - rowLo]);
      }

      ctx.clearRect(0, 0, W, H);
      if (!gl) drawFallbackGround(ctx, f);
      for (const layer of active) layer.draw?.(ctx, f);
      drawRover(ctx, f);

      const r = f.rover;
      const rp = r.alpha > 0.3 ? f.project(r.x, r.y, r.lift) : null;
      const ahead = rp ? f.project(r.x + Math.cos(r.ang) * 0.3, r.y + Math.sin(r.ang) * 0.3, r.lift) : null;
      const hl = rp && ahead ? Math.hypot(ahead.x - rp.x, ahead.y - rp.y) || 1 : 1;
      emitFrame({
        s: sCopy,
        rover:
          rp && ahead ? { x: rp.x, y: rp.y, hx: (ahead.x - rp.x) / hl, hy: (ahead.y - rp.y) / hl, k: rp.k } : null,
      });
      const changed = controls.forkShown !== forkShown || controls.rumourShown !== rumour || controls.s !== sCopy;
      controls.forkShown = forkShown;
      controls.rumourShown = rumour;
      controls.s = sCopy;
      if (changed) emit();

      // Phone: the scrim behind the copy (Journey.tsx) comes in with the first copy, so while the stage is
      // still coming in under the hero it never lays a band of page colour over the hero's landscape.
      const nextScrim = smooth(0.12, 0.36, sCopy).toFixed(3);
      if (nextScrim !== scrim) {
        scrim = nextScrim;
        trackEl.style.setProperty("--stage-scrim", scrim);
      }

      // Still moving: the spring, a follow, or the scene changed. (The hero's ridges and the rest of the
      // world drift on at the idle rate.)
      if (sCam !== lastScene) moving = true;
      lastScene = sCam;
      return moving;
    };
    drawRef.current = draw;

    measure();
    draw();
    const ro = new ResizeObserver(() => {
      measure();
      draw();
    });
    if (ov.parentElement) ro.observe(ov.parentElement);
    ro.observe(trackEl);
    if (quiet.current) ro.observe(quiet.current);
    const hero = document.getElementById("top");
    if (hero) ro.observe(hero);
    // Canvas lettering asks for its faces only when first drawn (the claim's serif italic, the mono):
    // redraw when any face finishes loading, so a still frame never keeps a fallback face.
    const onFonts = () => {
      measure();
      draw();
    };
    document.fonts?.ready.then(onFonts).catch(() => undefined);
    document.fonts?.addEventListener("loadingdone", onFonts);
    return () => {
      alive = false;
      document.fonts?.removeEventListener("loadingdone", onFonts);
      ro.disconnect();
      engine?.destroy();
      drawRef.current = () => false;
    };
  }, [track, quiet, reduced]);

  // The loop: only near the viewport, in a visible tab, with motion allowed. While something moves it
  // draws every frame; once still for IDLE_MS it draws at the idle rate (IDLE_FRAME_MS), so the night
  // keeps breathing (twinkle, the land's slow drift, the headlights, the fires) at little cost. Without
  // the loop (reduced motion, off screen) each scroll or control change draws one frame on demand.
  useEffect(() => {
    let raf = 0;
    let busyAt = 0;
    let drawnAt = 0;
    let hot = false;
    const tick = () => {
      const now = performance.now();
      const idle = now - busyAt >= IDLE_MS;
      if (!idle || now - drawnAt >= IDLE_FRAME_MS - 4) {
        if (drawRef.current(hot && !idle)) busyAt = now;
        hot = !idle;
        drawnAt = now;
      }
      raf = requestAnimationFrame(tick);
    };
    const wake = () => {
      busyAt = performance.now();
      if (!raf && near && !reduced && document.visibilityState === "visible") {
        hot = false;
        raf = requestAnimationFrame(tick);
      }
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => (document.visibilityState === "visible" ? wake() : stop());
    const onScroll = () => {
      if (!near) return;
      if (reduced) drawRef.current();
      else wake();
    };
    // Control changes (a button, a key on the handle) must redraw even when no loop runs.
    const unsubscribe = subscribe(onScroll);
    wake();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [near, reduced]);

  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
      {failed && (
        // Over the hero's foot it fades in from clear, as the shader's own picture does.
        <div className="absolute inset-0 bg-[radial-gradient(120%_60%_at_50%_72%,var(--color-surface-2)_0%,var(--color-bg)_75%)] [mask-image:linear-gradient(to_bottom,transparent,black_24svh)]" />
      )}
      <canvas ref={glRef} className={cn("absolute inset-0 size-full", failed && "hidden")} />
      <canvas ref={ovRef} className="absolute inset-0 size-full touch-pan-y" />
    </div>
  );
}

/** Story time where each beat's anchor sits, for links and the rollback button's scroll. */
export const ANCHORS = Object.fromEntries(BEATS.map((b) => [b.id, b.rest])) as Record<(typeof BEATS)[number]["id"], number>;
