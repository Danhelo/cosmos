/*
 * The world stage: one sticky, full-viewport pair of canvases (the WebGL ground under a 2D overlay) that
 * every beat draws into. One WebGL context for the journey; the page's other one is the sky.
 *
 * One sky: the stage never draws sky. Every frame it draws, it writes the sky's state (skyState.ts) from
 * its own camera (horizon, lift, dusk, ridges, the copy's hush, the ending's fade) and draws the sky in
 * the same frame, so the two can never be a frame apart. The ground is clear above the horizon and comes
 * in over a long feather below it (worldShader.ts), premultiplied. While the stage slides in under the
 * hero its ground is fully clear (groundIn 0): the hero's horizon is the sky canvas's, and only the
 * overlay's thin lines are drawn; at the ending the ground goes clear again (fade 1) as the sky goes to
 * the page colour. So no straight edge between two canvases ever shows.
 *
 * Time: the camera, the rover and the overlay follow a damped story time (a critically damped spring,
 * about 120 ms), so a notched wheel plays as motion rather than steps; the copy, focus and anchors read
 * the raw value. Jumps of more than a viewport (an anchor link) snap.
 *
 * Loop: runs only while the track is near the viewport, the tab is visible and motion is allowed. Once
 * nothing has moved for a moment it drops to an idle tick of about 18 frames a second, so the night keeps
 * breathing; scroll, the reader's controls and resizes bring it back to full rate (and the hero's ridges
 * keep it at full rate while they drift). Only the rows below the horizon are shaded.
 * Under reduced motion there is no loop: one frame is drawn per scroll, resize or control change, from
 * story time snapped to the current beat's rest (a complete still per beat).
 * Without WebGL, or once its context is lost, the ground canvas is hidden, a CSS night gradient comes in
 * under a long top mask, and the overlay draws the contour map itself.
 */
import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { LAYERS } from "./beats";
import {
  type Camera,
  cameraAt,
  type FitPoint,
  fitPlan,
  type FitSet,
  fitWeight,
  fovFor,
  groundInAt,
  horizonAt,
  horizonShare,
  landAt,
  type Lead,
  pitchForHorizon,
  project,
} from "./camera";
import { campExtent, drawRover } from "./draw";
import { drawFallbackGround, prepareFallbackGround } from "./fallbackGround";
import { type Frame, emptyCamp, type Viewport } from "./frame";
import { createFullscreenGl, MAX_DPR } from "./gl";
import { useInViewport, useReduced } from "./hooks";
import { clamp, lerp, smooth } from "./math";
import { drawSky, HERO_EXIT, heroHorizon, heroStep, heroTarget, sky, SKY_T0, starsFor } from "./skyState";
import {
  BEATS,
  COPY_BEATS,
  storyOf,
  TRACK_VIEWPORTS,
  beatAt,
  conditionFromScroll,
  copyWindow,
  forkFromScroll,
  HERO_OVERLAP,
  MOMENTS,
  STORY_END,
  stillTime,
  TAKEOVER,
} from "./story";
import { awake, controls, emit, emitFrame, subscribe } from "./store";
import { CAMP_ORDER, CAMPS, ROADS, type Vec2 } from "./world";
import { setExtraUniforms, WORLD_FRAG, WORLD_UNIFORMS } from "./worldShader";

const PHONE = 720;
/** Each fit set's number, for the growth cache. */
const FIT_KEYS = new Map<FitSet, number>();
/** `?probe` in the URL: each frame's camp boxes are left on window.__roverProbe for scripts/layoutcheck.cjs. */
const PROBE = typeof location !== "undefined" && /[?&]probe\b/.test(location.search);
/**
 * A frame budget: when the median gap between running frames over a window is above this (ms), drop
 * an octave and render at 0.75 scale. Gaps over WAKE_MS are not counted. After UPGRADE_WINDOWS windows
 * under FAST_MS, quality comes back, once.
 */
const SLOW_MS = 36;
const FAST_MS = 18;
const WAKE_MS = 50;
const WINDOW = 40;
const UPGRADE_WINDOWS = 3;
/** While nothing moves, the world keeps breathing at this rate (ms). */
const IDLE_FRAME_MS = 1000 / 18;
/** Story time's spring (rad/s): critically damped, settles in about 120 ms. */
const SPRING = 40;
/** The reader's rollback target is followed with this rate (1/s): about 70 ms behind a finger. */
const FOLLOW = 14;
/** When the reader's value is let go (leaving the beat), the run eases back to scroll's at this rate (1/s). */
const RELEASE = 2.2;
/** After this long with nothing moving (ms), the loop drops to the idle rate. */
const IDLE_MS = 1200;
/**
 * Clearance (CSS px) the map keeps from the copy and the frame's edges, beside and above/below. Desktop: room
 * for the tents, the tools and the rover drawn round the camps. Phone: the room runs nearly edge to edge and each
 * camp's own marks (its tent and lantern) are the padding (draw.ts campExtent), so no lantern's glow is cut.
 */
const CLEAR = { phone: { x: 22, y: 16 }, desktop: { x: 56, y: 54 } } as const;
/** Phone: the map keeps this far above the frame's foot, so no camp sits on the bottom edge. */
const PHONE_FOOT = 40;
/** Desktop: room kept at the top for the nav. */
const NAV_ROOM = 72;
/** The map fills this share of its room at most (it zooms in to it, and out when it cannot fit). */
const FILL = { phone: 1, desktop: 0.95 } as const;
/** It never comes closer than this share of the pose's height (on desktop the valley would read as a close-up). */
const MAX_ZOOM_IN = { phone: 0.45, desktop: 0.5 } as const;
/**
 * Phone: the share of the room's spare height left above the map (0.5 would centre it). The valley is about as wide
 * as it is deep and the phone's room under the copy is half again as tall as it is wide, so the map, which fills the
 * width (camps about 12px from the sides), always leaves some height spare: a little more of it goes below, so the
 * picture reads with the words above it and the land runs on under it.
 */
const PHONE_RISE = 0.36;
/**
 * Phone: screen padding round a point that is not a camp (a bend of the road, the fork's ends), CSS px: room
 * for the rover drawn there and the 56px handle the reader drags it by (RewindControls).
 */
const POINT_PAD = 30;
/** Phone: the same beside such a point: room for a road's end stroke and the car drawn on it (draw.ts drawRover). */
const POINT_SIDE = 18;
/**
 * Phone: the copy's foot moves to the next beat's over this much story time at each change of beat. A taller
 * next copy is reached by the boundary and a shorter one only after it, so the map never runs under words.
 */
const COPY_EASE = 0.25;

/**
 * Phone: the copy box at s. The column stacks every beat's article in one cell, so its height is the tallest
 * article's; the map should sit under the visible beat's own words instead.
 */
function copyBoxAt(col: Viewport["quiet"], heights: readonly number[], s: number): Viewport["quiet"] {
  if (heights.length !== COPY_BEATS.length) return col;
  let i = COPY_BEATS.findIndex((b) => s < b.to);
  if (i < 0) i = COPY_BEATS.length - 1;
  let h = heights[i]!;
  const beat = COPY_BEATS[i]!;
  const prev = heights[i - 1];
  const next = heights[i + 1];
  if (prev !== undefined && prev > h) h = lerp(prev, h, smooth(beat.from, beat.from + COPY_EASE, s));
  if (next !== undefined && next > h) h = lerp(h, next, smooth(beat.to - COPY_EASE, beat.to, s));
  return { ...col, h };
}

/** The padded screen box of the fit points under camera c, and the points' own box; null if one is behind it. */
function fitBox(c: Camera, v: Viewport, points: readonly FitPoint[]) {
  const box = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity };
  const raw = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity };
  for (const pt of points) {
    const p = project(c, v.width, v.height, pt.p[0], pt.p[1]);
    if (!p) return null;
    const e = v.phone
      ? pt.camp
        ? campExtent(true, p.k, pt.camp)
        : // A road's end may run nearer the frame's sides than a camp: the map then fills more of a phone's height.
          { left: POINT_SIDE, right: POINT_SIDE, up: POINT_PAD, down: POINT_PAD }
      : { left: 0, right: 0, up: 0, down: 0 };
    box.l = Math.min(box.l, p.x - e.left);
    box.r = Math.max(box.r, p.x + e.right);
    box.t = Math.min(box.t, p.y - e.up);
    box.b = Math.max(box.b, p.y + e.down);
    raw.l = Math.min(raw.l, p.x);
    raw.r = Math.max(raw.r, p.x);
    raw.t = Math.min(raw.t, p.y);
    raw.b = Math.max(raw.b, p.y);
  }
  return { box, raw };
}

/**
 * Keeps the map whole in the room it has, by weight (0 leaves the camera alone). The room is the stage
 * less the copy column (`viewport.quiet`): below it on phone (from the copy's foot to the frame's foot, edge
 * to edge), right of it on desktop. The camera rises or comes down until the map's points (camera.ts
 * fitPlan), with their padding, fill the room, then shifts its optical centre so they sit in the room's
 * middle. Deterministic from the frame's pose, so it can never drift or pop.
 */
function fitMap(cam: Camera, v: Viewport, weight: number, points: readonly FitPoint[], close?: number) {
  if (weight <= 0.001) return cam;
  const W = v.width;
  const H = v.height;
  const q = v.quiet;
  const cl = v.phone ? CLEAR.phone : CLEAR.desktop;
  const hasCopy = q.w > 1 && q.h > 1;
  let top = v.phone ? (hasCopy ? q.y + q.h + cl.y : cl.y + 60) : NAV_ROOM;
  const bottom = H - (v.phone ? PHONE_FOOT : cl.y);
  const left = !v.phone && hasCopy ? q.x + q.w + cl.x : cl.x;
  const right = W - cl.x;
  if (bottom - top < 80) top = bottom - 80;
  const fill = v.phone ? FILL.phone : FILL.desktop;
  const roomW = Math.max(40, right - left) * fill;
  const roomH = Math.max(40, bottom - top) * fill;
  let c = cam;
  for (let i = 0; i < 8; i++) {
    const fb = fitBox(c, v, points);
    if (!fb) return cam;
    const { box, raw } = fb;
    // The points' own span scales with the height; the padding (names in px) does not.
    const padW = box.r - box.l - (raw.r - raw.l);
    const padH = box.b - box.t - (raw.b - raw.t);
    const zoom = Math.max(
      (raw.r - raw.l) / Math.max(20, roomW - padW),
      (raw.b - raw.t) / Math.max(20, roomH - padH),
    );
    if (Math.abs(zoom - 1) < 0.003) break;
    c = { ...c, z: c.z * clamp(zoom, 0.6, 1.7) };
  }
  const zMin = cam.z * (close ?? (v.phone ? MAX_ZOOM_IN.phone : MAX_ZOOM_IN.desktop));
  c = { ...cam, z: lerp(cam.z, Math.max(zMin, c.z), weight) };
  // Recentre with the weighted height: the padded box's middle onto the room's middle.
  const fb = fitBox(c, v, points);
  if (!fb) return cam;
  const dx = (left + right) / 2 - (fb.box.l + fb.box.r) / 2;
  // Phone: of the height the map leaves spare, a little less above it than below, so it stays close under the copy.
  const boxH = fb.box.b - fb.box.t;
  const above = v.phone ? Math.max(0, bottom - top - boxH) * PHONE_RISE : (bottom - top - boxH) / 2;
  const dy = top + above - fb.box.t;
  return { ...c, sx: c.sx + (dx / H) * weight, sy: c.sy - (dy / H) * weight };
}

/**
 * Desktop: the room beside the copy is a square about half the screen wide, and the valley lies corner to corner in
 * it, so fitted to that room alone the picture is small and the corners above and below the copy stay empty. Once
 * per set and window size this finds how much larger the picture can be drawn, and where, with every fit point (and
 * its marks) inside the frame and clear of the copy, and no road crossing the copy: a zoom about the optical centre
 * and a shift, both in screen terms, measured at the set's still (camera.ts FitSet.rest). Applied the same at every
 * moment of the set, so it moves with the camera and never steps.
 */
const GROW_MAX = 1.5;
/** Desktop padding round a fit point for the grown picture, CSS px: a camp's tent and lantern, or a road's end. */
const GROW_PAD = { camp: { x: 44, up: 52, down: 30 }, point: { x: 26, up: 26, down: 26 } } as const;
/** Clearance from the copy column and from the frame's edges for the grown picture, CSS px. */
const GROW_CLEAR = { copy: 44, edge: 30, bottom: 34 } as const;
/** The roads, as world points, which must not run under the copy. */
const ROAD_SAMPLES: readonly Vec2[] = [...ROADS.town, ...ROADS.pod].flatMap((path) => path.p.filter((_, i) => i % 3 === 0));
const grown = new Map<string, { m: number; tx: number; ty: number }>();
function growFor(set: FitSet, baseOf: () => Camera, v: Viewport, key: string) {
  const hit = grown.get(key);
  if (hit) return hit;
  const base = baseOf();
  const W = v.width;
  const H = v.height;
  const q = v.quiet;
  const cx0 = q.x - GROW_CLEAR.copy;
  const cx1 = q.x + q.w + GROW_CLEAR.copy;
  const cy0 = q.y - GROW_CLEAR.copy;
  const cy1 = q.y + q.h + GROW_CLEAR.copy;
  let best = { m: 1, tx: 0, ty: 0 };
  for (let m = GROW_MAX; m > 1.001; m -= 0.02) {
    const c = { ...base, z: base.z / m };
    const boxes: { l: number; r: number; t: number; b: number }[] = [];
    let behind = false;
    for (const pt of set.pts) {
      const p = project(c, W, H, pt.p[0], pt.p[1]);
      if (!p) {
        behind = true;
        break;
      }
      const pad = pt.camp ? GROW_PAD.camp : GROW_PAD.point;
      boxes.push({ l: p.x - pad.x, r: p.x + pad.x, t: p.y - pad.up, b: p.y + pad.down });
    }
    if (behind) continue;
    const roads = ROAD_SAMPLES.map((g) => project(c, W, H, g[0], g[1])).filter((p): p is NonNullable<typeof p> => !!p);
    const l = Math.min(...boxes.map((b) => b.l));
    const r = Math.max(...boxes.map((b) => b.r));
    const t = Math.min(...boxes.map((b) => b.t));
    const b = Math.max(...boxes.map((b) => b.b));
    // The shifts that keep every box in the frame.
    const txLo = GROW_CLEAR.edge - l;
    const txHi = W - GROW_CLEAR.edge - r;
    const tyLo = NAV_ROOM - t;
    const tyHi = H - GROW_CLEAR.bottom - b;
    if (txLo > txHi || tyLo > tyHi) continue;
    let found: { tx: number; ty: number; d: number } | null = null;
    const step = 6;
    for (let tx = txLo; tx <= txHi; tx += step) {
      for (let ty = tyLo; ty <= tyHi; ty += step) {
        let ok = true;
        for (const bx of boxes) {
          if (bx.r + tx > cx0 && bx.l + tx < cx1 && bx.b + ty > cy0 && bx.t + ty < cy1) {
            ok = false;
            break;
          }
        }
        if (ok) {
          for (const p of roads) {
            const x = p.x + tx;
            const y = p.y + ty;
            if (x > cx0 + 20 && x < cx1 - 20 && y > cy0 + 20 && y < cy1 - 20) {
              ok = false;
              break;
            }
          }
        }
        if (!ok) continue;
        // Of the places it fits, the one nearest the middle of the open room: right of the copy, centred.
        const mx = (l + r) / 2 + tx - (cx1 + W) / 2;
        const my = (t + b) / 2 + ty - (NAV_ROOM + H) / 2;
        const d = mx * mx + my * my;
        if (!found || d < found.d) found = { tx, ty, d };
      }
    }
    if (found) {
      best = { m, tx: found.tx, ty: found.ty };
      break;
    }
  }
  grown.set(key, best);
  return best;
}

/** The fitted camera grown by `g` (growFor), by weight. */
function applyGrow(c: Camera, g: { m: number; tx: number; ty: number }, H: number, weight: number): Camera {
  if (weight <= 0.001 || (g.m === 1 && g.tx === 0 && g.ty === 0)) return c;
  const m = lerp(1, g.m, weight);
  // Zooming about the optical centre moves nothing at the centre; the shift then moves the picture in screen px.
  return { ...c, z: c.z / m, sx: c.sx + (g.tx / H) * weight, sy: c.sy - (g.ty / H) * weight };
}

/** Two cameras blended component by component (the same pose fitted to two sets of points). */
function lerpCamera(a: Camera, b: Camera, t: number): Camera {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    pitch: lerp(a.pitch, b.pitch, t),
    fov: a.fov,
    sx: lerp(a.sx, b.sx, t),
    sy: lerp(a.sy, b.sy, t),
    yaw: lerp(a.yaw ?? 0, b.yaw ?? 0, t),
  };
}

export function Stage({ track, quiet }: { track: RefObject<HTMLElement | null>; quiet: RefObject<HTMLElement | null> }) {
  const glRef = useRef<HTMLCanvasElement>(null);
  const ovRef = useRef<HTMLCanvasElement>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const reduced = useReduced();
  // Only while some of the track is on screen. The first frame is drawn on mount.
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
    if (!engine) prepareFallbackGround();

    let viewport: Viewport = { width: 1, height: 1, phone: false, quiet: { x: 0, y: 0, w: 0, h: 0 } };
    /** The copy column's box, and on phone each beat's article height from the column's top. */
    let column: Viewport["quiet"] = { x: 0, y: 0, w: 0, h: 0 };
    let copyHeights: number[] = [];
    let trackTop = 0;
    let octaves = 5;
    const gaps = new Float32Array(WINDOW);
    let gapN = 0;
    let fastWindows = 0;
    let upgraded = false;
    // Story time's unit: the track's own height over its length in viewports (Journey.tsx sets it).
    let unit = window.innerHeight || 1;
    const campsU = new Float32Array(12);
    const active: (typeof LAYERS)[number][] = [];
    let last = performance.now();
    let clock = 0;
    let forkShown = 0;
    /** The reader's value was let go and the run is still easing back to scroll's. */
    let releasing = false;
    let sd: number | null = null;
    let sv = 0;
    let lastScene = NaN;
    let scrim = "";
    /** The ground was cleared and nothing shaded since: no need to clear it again. */
    let groundClear = false;

    const measure = () => {
      const parent = ov.parentElement;
      if (!parent) return;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      // The overlay's fine lines carry the picture: on a phone it draws at up to 2x (the ground stays at MAX_DPR).
      const dpr = Math.min(window.devicePixelRatio || 1, w < PHONE ? 2 : MAX_DPR);
      ov.width = Math.max(1, Math.round(w * dpr));
      ov.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const q = quiet.current?.getBoundingClientRect();
      const box = parent.getBoundingClientRect();
      column = q ? { x: q.left - box.left, y: q.top - box.top, w: q.width, h: q.height } : { x: 0, y: 0, w: 0, h: 0 };
      copyHeights = q ? Array.from(quiet.current?.children ?? [], (el) => el.getBoundingClientRect().bottom - q.top) : [];
      viewport = { width: w, height: h, phone: w < PHONE, quiet: column };
      trackTop = trackEl.getBoundingClientRect().top + window.scrollY;
      unit = trackEl.offsetHeight > 0 ? trackEl.offsetHeight / TRACK_VIEWPORTS : window.innerHeight || 1;
      if (engine?.resize()) groundClear = false;
      lastScene = NaN;
    };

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
      const vh = window.innerHeight || H || 1;
      const scrollY = window.scrollY;

      // Story time, unclamped below 0 while the stage slides in under the hero (-1 at the viewport's foot).
      const target = clamp(storyOf((scrollY - trackTop) / unit), -1.5, STORY_END);
      const raw = Math.max(0, target);
      let moving = false;
      if (sd === null || reduced || Math.abs(target - sd) > 1) {
        sd = target;
        sv = 0;
      } else {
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
      // Under reduced motion each beat is one still, but only once the stage is pinned.
      // (Below 0 the copy follows the raw scroll: the first copy rides up with the stage into place.)
      const sCopy = reduced ? (target < 0 ? target : stillTime(raw)) : target;
      const sCam = reduced ? (target < 0 ? target : stillTime(raw)) : sd;
      const s = Math.max(0, sCam);
      const beat = beatAt(s);
      if (viewport.phone) viewport.quiet = copyBoxAt(column, copyHeights, Math.max(0, sCopy));

      // The reader's controls hold only inside their beats (judged on the raw scroll, as the copy is).
      const rawBeat = beatAt(sCopy).id;
      if (rawBeat !== "example" && controls.condition !== null) controls.condition = null;
      if (rawBeat !== "rewind" && controls.forkTarget !== null) {
        // Leaving the beat lets go of the reader's value: the run eases from where the reader left it to
        // scroll's, never jumps to it.
        controls.forkTarget = null;
        releasing = !reduced;
      }
      const condition = controls.condition ?? conditionFromScroll(s);
      const forkTarget = controls.forkTarget ?? forkFromScroll(s);
      if (reduced || (controls.forkTarget === null && !releasing)) forkShown = forkTarget;
      else {
        const rate = controls.forkTarget === null ? RELEASE : FOLLOW;
        forkShown += (forkTarget - forkShown) * (1 - Math.exp(-rate * dt));
        if (Math.abs(forkTarget - forkShown) < 1e-3) {
          forkShown = forkTarget;
          releasing = false;
        } else moving = true;
      }

      // The hero, replayed: its eased lift and where its horizon is on screen.
      const hero = sky.hero;
      const heroH = hero.height > 0 ? hero.height : vh;
      const heroShown = scrollY < hero.top + heroH;
      const stageTop = Math.max(0, trackTop - scrollY);
      if (heroStep(dt, scrollY, reduced)) moving = true;
      // Where the hero has fully gone, and the takeover before it (story.ts TAKEOVER): the tilt starts while
      // only the hero's empty lower sky is left. On windows under 640px tall both come later.
      const gone = (hero.top + heroH - trackTop) / unit;
      const s0 = clamp(gone - (HERO_OVERLAP - TAKEOVER), 0, 0.5);
      const takeY = trackTop + s0 * unit;

      const phone = W < PHONE;
      const fov = fovFor(phone);
      // The hero's horizon in px from the viewport's top, at a scroll position and progress.
      const heroPx = (y: number, prog: number) => (1 - heroHorizon(y, vh, prog)) * vh;
      const lead: Lead = {
        s0,
        p0: pitchForHorizon(heroPx(takeY, heroTarget(takeY, reduced)) / vh, fov),
        pitch: heroShown ? pitchForHorizon((heroPx(scrollY, sky.heroProg) - stageTop) / vh, fov) : null,
        prog: sky.heroProg + (1 - HERO_EXIT) * smooth(s0, MOMENTS.problem.tilt[1], sCam),
      };

      const land = landAt(s);
      let cam = cameraAt(sCam, phone, W / Math.max(1, H), lead);
      {
        const plan = fitPlan(s);
        const w = fitWeight(s, phone);
        const fit = (set: FitSet) => {
          const c = fitMap(cam, viewport, w, phone && set.phonePts ? set.phonePts : set.pts, set.close);
          if (phone || !set.grow) return c;
          // The growth is measured once, at the set's still, and then applied at every moment of the set.
          const q = viewport.quiet;
          const key = `${FIT_KEYS.get(set) ?? FIT_KEYS.set(set, FIT_KEYS.size).get(set)}|${W}x${H}|${q.x},${q.y},${q.w},${q.h}`;
          const base = () => fitMap(cameraAt(set.rest, phone, W / Math.max(1, H), lead), viewport, 1, set.pts, set.close);
          return applyGrow(c, growFor(set, base, viewport, key), H, w);
        };
        const a = fit(plan.a);
        cam = plan.mix > 0.001 ? lerpCamera(a, fit(plan.b), plan.mix) : a;
      }
      const hz = horizonAt(sCam, lead);
      const fade = smooth(MOMENTS.study.sky[0], MOMENTS.study.sky[1], s);
      // The ground stays fully clear until the stage is pinned (its top edge would be a straight line).
      const groundIn = stageTop > 0 ? 0 : groundInAt(sCam, lead);

      const f: Frame = {
        s,
        t: reduced ? 0 : clock,
        reduced,
        beat: beat.id,
        viewport,
        cam,
        project: (x, y, z = 0) => project(cam, W, H, x, y, z),
        land,
        condition,
        fork: forkShown,
        rover: { path: null, l: 0, x: 0, y: 0, ang: 0, lift: 0, alpha: 0, live: true, reverse: false, beam: 0 },
        camps: { alice: emptyCamp(), bob: emptyCamp(), carol: emptyCamp(), dave: emptyCamp() },
        lights: [],
        roads: { town: 0, pod: 0, bridge: 0 },
        roadsDrawn: { town: 1, pod: 1, bridge: 1 },
        groundIn,
        // The ending's fade: the study and the night may reshape it in update; the sky, the ground's alpha, the
        // star field and u_fade all read f.fade after the layers have run.
        fade,
        // The study writes it; the ground shader and the fallback map read it.
        plain: 0,
        warmth: { alice: 0, bob: 0, carol: 0, dave: 0 },
        ripple: { x: 0, y: 0, radius: 0, strength: 0 },
        boxes: {},
      };
      active.length = 0;
      for (const layer of LAYERS) if (s >= layer.span[0] && s <= layer.span[1]) active.push(layer);
      for (const layer of active) layer.update?.(f);

      // Weak machines: one octave less and three quarters of the pixels; back once if it runs fast again.
      const gap = dt * 1000;
      if (!reduced && engine && running && gap > 0 && gap < WAKE_MS) {
        gaps[gapN++] = gap;
        if (gapN === WINDOW) {
          gapN = 0;
          const median = Float32Array.from(gaps).sort()[WINDOW >> 1]!;
          if (octaves === 5 && median > SLOW_MS) {
            octaves = 4;
            engine.setQuality(0.75);
            groundClear = false;
            fastWindows = 0;
          } else if (octaves === 4 && !upgraded) {
            fastWindows = median < FAST_MS ? fastWindows + 1 : 0;
            if (fastWindows >= UPGRADE_WINDOWS) {
              octaves = 5;
              upgraded = true;
              engine.setQuality(1);
              groundClear = false;
            }
          }
        }
      }

      // The sky, in this same frame, from this camera.
      const horizon = horizonShare(cam) - stageTop / vh;
      const firstCopy = copyWindow(BEATS[0]!, phone);
      const copyIn = smooth(firstCopy.inA, firstCopy.inB, sCopy);
      const q = viewport.quiet;
      sky.horizon = horizon;
      sky.lift = hz.lift;
      sky.dusk = hz.dusk;
      sky.ridge = hz.ridge;
      sky.quiet = { x: q.x, y: q.y + stageTop, w: q.w, h: q.h };
      sky.hush = copyIn;
      sky.side = phone ? 0 : copyIn;
      sky.fade = f.fade;
      sky.stars = starsFor(horizon, vh, hz.lift);
      if (!reduced) {
        sky.time = SKY_T0 + clock;
        sky.ridgeT = SKY_T0 + clock;
      } else {
        sky.time = SKY_T0;
        sky.ridgeT = SKY_T0;
      }
      sky.drivenAt = now;

      const gl = engine && engine.usable ? engine : null;
      const alpha = groundIn * (1 - f.fade);
      drawSky();
      if (gl) {
        const ps = gl.pixelScale;
        // Shade only the rows on screen that lie below the horizon (the feather starts at the horizon).
        const hb = horizonShare(cam);
        const rowLo = Math.max(0, (H - (vh - stageTop)) * ps);
        const rowHi = Math.min(glCanvas.height, hb * H * ps + 2);
        if (alpha <= 0 || rowHi <= rowLo) {
          if (!groundClear) gl.clear();
          groundClear = true;
        } else {
          groundClear = false;
          for (let i = 0; i < 4; i++) {
            const id = CAMP_ORDER[i]!;
            campsU[i * 3] = CAMPS[id].x;
            campsU[i * 3 + 1] = CAMPS[id].y;
            campsU[i * 3 + 2] = f.warmth[id];
          }
          const r = f.rover;
          gl.draw((g, u) => {
            g.uniform2f(u.u_res, glCanvas.width, glCanvas.height);
            g.uniform1f(u.u_px, ps);
            g.uniform1f(u.u_time, f.t);
            g.uniform3f(u.u_cam, cam.x, cam.y, cam.z);
            g.uniform1f(u.u_pitch, cam.pitch);
            g.uniform1f(u.u_yaw, cam.yaw ?? 0);
            g.uniform1f(u.u_fov, cam.fov);
            g.uniform2f(u.u_shift, cam.sx, cam.sy);
            g.uniform3fv(u.u_camps, campsU);
            g.uniform4f(u.u_ripple, f.ripple.x, f.ripple.y, f.ripple.radius, f.ripple.strength);
            g.uniform4f(u.u_quiet, q.x * ps, (H - q.y - q.h) * ps, q.w * ps, q.h * ps);
            g.uniform1f(u.u_land, f.land);
            g.uniform1f(u.u_octaves, octaves);
            // The ground's hush under the copy goes as the study's words leave, so no edge is left where they were.
            g.uniform1f(u.u_hush, copyIn * (1 - smooth(MOMENTS.study.copyOut[0], MOMENTS.study.copyOut[1] + 0.04, s)));
            g.uniform1f(u.u_groundIn, groundIn);
            g.uniform1f(u.u_fade, f.fade);
            g.uniform4f(u.u_beam, r.x, r.y, r.ang, r.alpha > 0.5 && r.live && r.lift < 0.05 ? r.beam : 0);
            g.uniform1f(u.u_plain, f.plain);
            setExtraUniforms(g, u, f);
          }, [0, rowLo, glCanvas.width, rowHi - rowLo]);
        }
      }
      // Without WebGL: the CSS night comes in with the ground and goes with it.
      if (fallbackRef.current) fallbackRef.current.style.opacity = alpha.toFixed(3);

      ctx.clearRect(0, 0, W, H);
      if (!gl) drawFallbackGround(ctx, f);
      for (const layer of active) layer.draw?.(ctx, f);
      drawRover(ctx, f);

      if (PROBE) {
        (window as unknown as { __roverProbe: unknown }).__roverProbe = {
          s,
          camps: CAMP_ORDER.map((id) => {
            const p = f.project(CAMPS[id].x, CAMPS[id].y);
            const c = f.camps[id];
            return p ? { id, x: p.x, y: p.y, shown: c.shown, lantern: c.lantern, ...campExtent(phone, p.k, id) } : { id };
          }),
          quiet: viewport.quiet,
          boxes: f.boxes,
          fork: forkShown,
          rover: f.project(f.rover.x, f.rover.y),
        };
      }
      const r = f.rover;
      const rp = r.alpha > 0.3 ? f.project(r.x, r.y, r.lift) : null;
      const ahead = rp ? f.project(r.x + Math.cos(r.ang) * 0.3, r.y + Math.sin(r.ang) * 0.3, r.lift) : null;
      const hl = rp && ahead ? Math.hypot(ahead.x - rp.x, ahead.y - rp.y) || 1 : 1;
      emitFrame({
        s: sCopy,
        rover:
          rp && ahead ? { x: rp.x, y: rp.y, hx: (ahead.x - rp.x) / hl, hy: (ahead.y - rp.y) / hl, k: rp.k } : null,
        boxes: f.boxes,
      });
      const changed =
        controls.forkShown !== forkShown ||
        controls.conditionShown !== condition ||
        controls.s !== sCopy;
      controls.forkShown = forkShown;
      controls.conditionShown = condition;
      controls.s = sCopy;
      if (changed) emit();

      // Phone: the scrim behind the copy (Journey.tsx) comes in with the first copy.
      // It goes with the land at the ending, so the night above the cosmos copy is not veiled.
      const nextScrim = (copyIn * (1 - 0.8 * f.fade)).toFixed(3);
      if (nextScrim !== scrim) {
        scrim = nextScrim;
        trackEl.style.setProperty("--stage-scrim", scrim);
      }

      if (sCam !== lastScene || now < awake.until) moving = true;
      lastScene = sCam;
      // The hero's ridges drift: keep the full rate while they are on screen, so they never step.
      if (!reduced && sky.ridge > 0.01 && horizon > -0.4 && horizon < 1.4) moving = true;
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
    const heroEl = document.getElementById("top");
    if (heroEl) ro.observe(heroEl);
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

  // The loop: only near the viewport, in a visible tab, with motion allowed.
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
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {failed && (
        // The CSS night under the overlay's contour map, behind a long top mask so it never shows an edge.
        <div
          ref={fallbackRef}
          className="absolute inset-0 bg-[radial-gradient(120%_60%_at_50%_72%,var(--color-surface-2)_0%,var(--color-bg)_75%)] [mask-image:linear-gradient(to_bottom,transparent,black_30vh)]"
          style={{ opacity: 0 }}
        />
      )}
      <canvas ref={glRef} className={cn("absolute inset-0 size-full", failed && "hidden")} />
      <canvas ref={ovRef} className="absolute inset-0 size-full" />
    </div>
  );
}
