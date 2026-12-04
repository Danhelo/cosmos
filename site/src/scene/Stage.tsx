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
 * Loop: runs only while the track is near the viewport, the tab is visible and motion is allowed, and
 * stops once nothing has moved for a moment; scroll, the reader's controls and resizes wake it.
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
import { drawRover } from "./draw";
import { drawFallbackGround, prepareFallbackGround } from "./fallbackGround";
import type { Frame, Viewport } from "./frame";
import { createFullscreenGl, MAX_DPR } from "./gl";
import { useInViewport, useReduced } from "./hooks";
import { clamp, smooth } from "./math";
import { BEATS, beatAt, forkFromScroll, MOMENTS, STORY_END, stillTime } from "./story";
import { controls, emit, emitFrame, subscribe } from "./store";
import { CAMP_ORDER, CAMPS } from "./world";
import { WORLD_FRAG, WORLD_UNIFORMS } from "./worldShader";

const PHONE = 720;
/** A frame budget: above this mean (ms) over a window, drop an octave and render at 0.75 scale. */
const SLOW_MS = 26;
/** Story time's spring (rad/s): critically damped, settles in about 120 ms. */
const SPRING = 40;
/** The reader's rollback target is followed with this rate (1/s): about 70 ms behind a finger. */
const FOLLOW = 14;
/** The loop stops after this long with nothing moving (ms). */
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
 * Phone: the copy sits on top, so the camera keeps the four camps between the copy column and the
 * ledger, zooming out a little when they cannot fit and sliding the map down otherwise.
 */
function fitPhone(cam: Camera, v: Viewport, weight: number) {
  if (weight <= 0.001) return cam;
  const W = v.width;
  const H = v.height;
  const top = v.quiet.y + v.quiet.h + PHONE_CLEAR;
  const ledger = ledgerBox.opacity > 0.05 && ledgerBox.h > 0 ? ledgerBox.y - PHONE_CLEAR : H - PHONE_CLEAR;
  const bottom = Math.min(H - PHONE_CLEAR, ledger);
  let c = cam;
  for (let i = 0; i < 3; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const id of CAMP_ORDER) {
      const p = project(c, W, H, CAMPS[id].x, CAMPS[id].y);
      if (!p) return cam;
      lo = Math.min(lo, p.y);
      hi = Math.max(hi, p.y);
    }
    const span = hi - lo;
    const room = Math.max(40, bottom - top);
    if (span > room) {
      c = { ...c, z: c.z * (1 + (span / room - 1) * weight) };
      continue;
    }
    // Centre the camps in the room left between the copy and the ledger.
    const shift = (top + bottom) / 2 - (lo + hi) / 2;
    c = { ...c, sy: c.sy - (shift / H) * weight };
    break;
  }
  return c;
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
  const drawRef = useRef<() => boolean>(() => false);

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
    let frames = 0;
    let frameMs = 0;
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
      engine?.resize();
      lastScene = NaN;
    };

    const draw = (): boolean => {
      if (!alive) return false;
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!reduced) clock += dt;
      const W = viewport.width;
      const H = viewport.height;
      const vh = window.innerHeight || 1;
      const scrollY = window.scrollY;

      // Story time, unclamped below 0 while the stage slides in under the hero (-1 at the viewport's foot).
      const target = clamp((scrollY - page.trackTop) / vh, -1.5, STORY_END);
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
      const sCopy = reduced ? stillTime(raw) : raw;
      const sCam = reduced ? stillTime(raw) : sd;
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
      const s0 = page.heroH > 0 ? clamp((page.heroTop + page.heroH - page.trackTop) / vh, 0, 0.5) : 0;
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
        pitch:
          !reduced && heroShown ? pitchForHorizon((heroHorizon(heroProg, page.heroTop - scrollY) - stageTop) / vh, fov) : null,
        prog: heroProg + (1 - HERO_EXIT) * smooth(s0, 0.85, sCam),
      };

      const land = landAt(s);
      let cam = cameraAt(sCam, phone, W / Math.max(1, H), lead);
      if (phone) cam = fitPhone(cam, viewport, smooth(0.6, 1, land) * smooth(1.1, 1.5, cam.pitch));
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
      const active = LAYERS.filter((layer) => s >= layer.span[0] && s <= layer.span[1]);
      for (const layer of active) layer.update?.(f);

      // Weak machines: one octave less and three quarters of the pixels, once. Checked before drawing,
      // since the resize clears the canvas and a cleared frame must never be shown.
      if (!reduced && engine && octaves === 5) {
        frames += 1;
        frameMs += dt * 1000;
        if (frames === 40) {
          if (frameMs / frames > SLOW_MS) {
            octaves = 4;
            engine.setQuality(0.75);
          }
          frames = 0;
          frameMs = 0;
        }
      }

      const gl = engine && !engine.lost ? engine : null;
      if (gl) {
        const ps = gl.pixelScale;
        const q = viewport.quiet;
        // The stage is see-through over the hero's foot: clear at the foot's top, opaque 60% of the way down.
        // Under reduced motion the hero keeps its own foot, and the stage fades in just below it.
        const foot = HERO_FOOT * page.heroH;
        const clearAt = reduced ? heroBottom : heroBottom - foot;
        const solidAt = reduced ? heroBottom + 0.1 * vh : heroBottom - 0.4 * foot;
        const toGl = (y: number) => (H - (y - stageTop)) * ps;
        const veil = heroShown ? [toGl(clearAt), toGl(solidAt)] : [1e6, 1e6 - 1];
        gl.draw((g, u) => {
          g.uniform2f(u.u_res, glCanvas.width, glCanvas.height);
          g.uniform1f(u.u_px, ps);
          g.uniform1f(u.u_time, f.t);
          g.uniform3f(u.u_cam, cam.x, cam.y, cam.z);
          g.uniform1f(u.u_pitch, cam.pitch);
          g.uniform1f(u.u_fov, cam.fov);
          g.uniform2f(u.u_shift, cam.sx, cam.sy);
          g.uniform3fv(u.u_camps, new Float32Array(CAMP_ORDER.flatMap((id) => [CAMPS[id].x, CAMPS[id].y, f.warmth[id]])));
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
        });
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

      // Still moving: the spring, a follow, the hero's ridges drifting beside it, or the scene changed.
      if (sCam !== lastScene) moving = true;
      lastScene = sCam;
      return moving || heroShown;
    };
    drawRef.current = draw;

    measure();
    draw();
    const ro = new ResizeObserver(() => {
      measure();
      draw();
    });
    if (ov.parentElement) ro.observe(ov.parentElement);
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

  // The loop: only near the viewport, in a visible tab, with motion allowed, and only while something
  // moves. Otherwise each scroll or control change draws one frame on demand.
  useEffect(() => {
    let raf = 0;
    let busyAt = 0;
    const tick = () => {
      const now = performance.now();
      if (drawRef.current()) busyAt = now;
      raf = now - busyAt < IDLE_MS ? requestAnimationFrame(tick) : 0;
    };
    const wake = () => {
      busyAt = performance.now();
      if (!raf && near && !reduced && document.visibilityState === "visible") raf = requestAnimationFrame(tick);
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
