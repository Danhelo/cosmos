// Adapted from 21st.dev "Shader Sky" by radiumcoders: https://21st.dev/@radiumcoders/components/shader-sky
import type { MotionValue } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

const VERT = `
attribute vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/**
 * A night sky over layered dunes. Each ridge is a 1D noise profile drawn as a thin
 * line over a dark fill, back to front; nearer ridges sit lower and drift faster.
 * u_progress lifts the camera: the ground sinks out of frame and the dusk glow fades.
 */
const FRAG = `
// The star and noise hashes need more than 16 bits; mediump only where highp does not exist.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_progress;
// Where the horizon rests, as a share of the height from the bottom.
uniform float u_horizon;
uniform vec2 u_mouse;
// Device pixels per CSS pixel, so stars and lines keep their size on any screen.
uniform float u_px;

float hash11(float n) {
  n = fract(n * 0.1031);
  n *= n + 33.33;
  n *= n + n;
  return fract(n);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}

float noise1(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(hash11(i), hash11(i + 1.0), f);
}

// A dune profile, 0..1. Three octaves only: finer detail would shimmer as it drifts.
float dune(float x, float seed) {
  return noise1(x + seed) * 0.64
    + noise1(x * 2.13 + seed * 1.7 + 4.0) * 0.26
    + noise1(x * 4.31 + seed * 2.3 + 9.0) * 0.10;
}

// One layer of point stars on a grid of 'cell' CSS pixels.
vec3 stars(vec2 fc, float cell, float seed, float keep, float glow, float t) {
  vec2 g = fc / cell;
  vec2 id = floor(g) + seed;
  float r = hash21(id);
  if (r > keep) return vec3(0.0);
  // Kept clear of the cell edge so a star and its halo are never cut by it.
  vec2 pos = 0.14 + 0.72 * hash22(id + 7.0);
  float d = length(fract(g) - pos) * cell;
  float mag = pow(hash21(id + 3.0), 5.0);
  float size = mix(0.55, 1.3, mag);
  float core = exp(-d * d / (size * size));
  float halo = glow * mag * 0.10 * exp(-d * d / 7.0);
  float tw = 0.78 + 0.22 * sin(t * (0.5 + 1.9 * hash21(id + 11.0)) + r * 40.0);
  float hue = hash21(id + 19.0);
  vec3 tint = mix(vec3(0.76, 0.84, 1.0), vec3(1.0, 0.9, 0.76), smoothstep(0.55, 1.0, hue));
  return tint * (core * (0.22 + 0.78 * mag) + halo) * tw;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 fc = gl_FragCoord.xy / u_px;
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y);
  vec2 m = u_mouse;

  float pr = clamp(u_progress, 0.0, 1.0);
  float lift = pr * pr * (3.0 - 2.0 * pr);
  float dusk = 1.0 - smoothstep(0.0, 0.7, pr);

  // The land takes no pointer parallax: the world stage draws the same ridges under the hero's foot
  // and carries them on below its edge, and it has no pointer, so a parallax here would split them in two.
  float horizon = u_horizon - lift * 1.15;
  float alt = max(uv.y - horizon, 0.0);
  // The glow sits right of centre; on a narrow screen it stays inside the frame.
  float gx = min(0.17 * aspect, 0.32) - m.x * 0.01;
  // Narrower on a portrait screen, so the far edges stay cool there too.
  float gdx = (p.x - gx) * max(1.0, 0.85 / aspect);

  // Sky: zenith navy easing into a lighter blue near the horizon.
  vec3 zenith = vec3(0.027, 0.039, 0.078);
  vec3 low = vec3(0.066, 0.094, 0.208);
  vec3 col = mix(low, zenith, 1.0 - exp(-alt * 3.4));

  // Nebula: domain-warped fbm, blue toward violet.
  vec2 q = vec2(p.x, uv.y + lift * 0.3) * 1.55 + vec2(u_time * 0.004, 0.0) - m * 0.012;
  float n = fbm(q + 0.7 * vec2(fbm(q * 1.6 + 3.1), fbm(q * 1.6 + 8.4)));
  float neb = smoothstep(0.36, 0.86, n);
  vec3 nebCol = mix(vec3(0.13, 0.21, 0.56), vec3(0.34, 0.22, 0.60), fbm(q * 0.7 + 11.0));
  col += nebCol * neb * neb * mix(0.26, 0.38, lift) * smoothstep(0.02, 0.3, alt);

  // Dusk: a wide ember wash and a narrow amber band hugging the horizon.
  vec2 gd = vec2(gdx * 0.7, (uv.y - horizon) * 2.6);
  float wash = exp(-dot(gd, gd) * 7.5);
  float band = exp(-alt * 13.0) * exp(-gdx * gdx * 1.1);
  vec3 amber = vec3(0.961, 0.776, 0.42);
  vec3 ember = vec3(0.92, 0.43, 0.13);
  vec3 mauve = vec3(0.30, 0.22, 0.44);
  // The warm light takes the place of the blue instead of mixing with it, which would grey it.
  col *= 1.0 - 0.55 * wash * dusk;
  col += (mauve * exp(-alt * 4.5) * exp(-gdx * gdx * 0.4) * 0.07 + ember * wash * 0.22 + amber * band * 0.40) * dusk;

  // Stars, dimmed by the air near the horizon and drowned by the glow.
  vec2 sfc = fc + vec2(-m.x * 7.0, -m.y * 5.0 + lift * 70.0);
  vec3 st = stars(sfc, 23.0, 0.0, 0.62, 0.0, u_time) * 0.75
    + stars(sfc + 11.5, 67.0, 41.0, 0.6, 1.0, u_time) * 1.3;
  float clear = smoothstep(0.0, 0.2, alt) * (1.0 - 0.8 * dusk * wash);
  col += st * clear * mix(0.85, 1.15, lift);

  // Terrain, far to near.
  vec3 lineCool = vec3(0.686, 0.765, 1.0);
  float warmth = exp(-gdx * gdx * 2.2) * dusk;
  float px = 1.0 / u_resolution.y;
  float aa = 0.75 / u_px;
  // More dune per screen width on a narrow screen, so the ridges still roll.
  float widen = pow(max(1.0, 1.3 / aspect), 0.7);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float k = fi / 4.0;
    float base = horizon - 0.03 - k * k * 0.25 - lift * k * 0.55;
    float amp = mix(0.05, 0.13, k);
    float freq = mix(3.0, 1.0, k) * widen;
    float shift = u_time * mix(0.004, 0.034, k * k) + fi * 17.3;
    float seed = fi * 31.7;
    float r = dune(p.x * freq + shift, seed);
    float r2 = dune((p.x + px) * freq + shift, seed);
    float slope = (r2 - r) * amp / px;

    float h = base + amp * r;
    float d = (uv.y - h) / sqrt(1.0 + slope * slope) * u_resolution.y / u_px;

    // Fill: near black, lifted by haze and by the glow on the far ridges.
    vec3 fill = vec3(0.020, 0.028, 0.058);
    fill = mix(fill, vec3(0.050, 0.068, 0.150), (1.0 - k) * 0.55);
    fill += ember * warmth * (1.0 - k) * (1.0 - k) * 0.07;
    col = mix(col, fill, 1.0 - smoothstep(-aa, aa, d));

    // One quiet line per ridge, so the name stays the only bright thing.
    vec3 lineCol = mix(lineCool, amber, warmth * 0.85);
    float strength = mix(0.20, 0.42, k);
    float half_w = mix(0.5, 0.7, k);
    float line = 1.0 - smoothstep(half_w - aa, half_w + aa, abs(d));
    float bloom = exp(-abs(d) / mix(3.0, 6.0, k)) * 0.08;
    col += lineCol * (line + bloom) * strength;
  }

  // A light vignette.
  vec2 vg = uv - 0.5;
  col *= 1.0 - dot(vg, vg) * 0.22;

  // The bottom eases into the page colour here, ahead of the dither, so the seam has no bands
  // and no change of slope at the hero's edge.
  float foot = 1.0 - smoothstep(0.0, 0.24, uv.y);
  col = mix(col, vec3(0.0275, 0.0392, 0.0784), foot * foot * (3.0 - 2.0 * foot));

  // Triangular dither of one 8-bit step, from whole pixel coordinates wrapped to keep them small.
  vec2 dp = mod(floor(gl_FragCoord.xy), 1024.0);
  float dither = hash21(dp) + hash21(dp + 71.3) - 1.0;
  col += dither * (1.0 / 255.0);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const MAX_DPR = 1.5;
// The most device pixels the canvas may have; a larger hero is drawn at a lower scale and stretched.
const MAX_PIXELS = 2_200_000;
// Frame budget. Frames are judged against the display's own interval (the shortest steady gap seen), in
// windows of WINDOW frames, after WARMUP frames that are not counted. Two slow windows in a row
// step the canvas down; at the lowest scale they hold one still frame until the sky is next shown.
const WARMUP = 45;
const WINDOW = 30;
const CADENCE_INDEX = 6;
// A window is slow when its mean gap is this many display intervals, or over SLOW_CAP_MS whatever
// the display (a 30 Hz cap gives a steady 33 ms and is not slow).
const SLOW_RATIO = 1.6;
const SLOW_CAP_MS = 50;
const FAST_RATIO = 1.15;
// Fast windows in a row before the canvas tries the next scale up.
const RECOVER_WINDOWS = 8;
const MIN_QUALITY = 0.5;
/** The horizon's resting height from the bottom, as a share of the hero, when nothing else is given. */
export const HORIZON_REST = 0.3;
// The clock value shown as the one still frame under reduced motion.
const STILL_TIME = 24;

type Horizon = {
  setProgress: (progress: number) => void;
  setHorizon: (horizon: number) => void;
  destroy: () => void;
};

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    if (import.meta.env.DEV) console.warn("HorizonShader: compile failed\n", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Runs the shader on a canvas. Pauses off screen and in hidden tabs, holds one still
 * frame under reduced motion, and recovers from a lost WebGL context. Returns null
 * when WebGL is not available, so the caller can keep its CSS fallback.
 */
function createHorizon(canvas: HTMLCanvasElement, initialProgress: number, initialHorizon: number): Horizon | null {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "default",
  });
  if (!gl) return null;

  let program: WebGLProgram | null = null;
  let vs: WebGLShader | null = null;
  let fs: WebGLShader | null = null;
  let buf: WebGLBuffer | null = null;
  let uResolution: WebGLUniformLocation | null = null;
  let uTime: WebGLUniformLocation | null = null;
  let uProgress: WebGLUniformLocation | null = null;
  let uHorizon: WebGLUniformLocation | null = null;
  let uMouse: WebGLUniformLocation | null = null;
  let uPx: WebGLUniformLocation | null = null;

  // Runs at startup and again after a lost context returns, since that one starts empty.
  const initGl = () => {
    vs = compile(gl, gl.VERTEX_SHADER, VERT);
    fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    program = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !program) return false;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (import.meta.env.DEV) console.warn("HorizonShader: link failed\n", gl.getProgramInfoLog(program));
      return false;
    }
    gl.useProgram(program);

    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    uResolution = gl.getUniformLocation(program, "u_resolution");
    uTime = gl.getUniformLocation(program, "u_time");
    uProgress = gl.getUniformLocation(program, "u_progress");
    uHorizon = gl.getUniformLocation(program, "u_horizon");
    uMouse = gl.getUniformLocation(program, "u_mouse");
    uPx = gl.getUniformLocation(program, "u_px");
    return true;
  };
  if (!initGl()) return null;

  const mouse = { x: 0, y: 0 };
  const targetMouse = { x: 0, y: 0 };
  let progress = initialProgress;
  let shownProgress = initialProgress;
  let horizon = initialHorizon;
  let pixelScale = 1;
  // Lowered when frames run long: 1 is full scale.
  let quality = 1;
  let warmup = WARMUP;
  let windowMs = 0;
  let windowFrames = 0;
  const gaps = new Float32Array(WINDOW);
  // The display's frame interval: the shortest steady gap between two frames seen so far.
  let interval = Infinity;
  let slowWindows = 0;
  let fastWindows = 0;
  // Fast windows needed before stepping up; doubled each time a step up had to be taken back.
  let recoverAfter = RECOVER_WINDOWS;
  let steppedUp = false;
  // Set when even the lowest scale is too slow: the sky then holds still, as under reduced motion,
  // until it is next scrolled into view or the tab is next shown.
  let stalled = false;
  // True when the canvas no longer shows the current state.
  let dirty = true;
  let raf = 0;
  let last = 0;
  // Seconds of motion so far. It only advances while the sky moves, so it resumes where it stopped.
  let clock = 0;
  let destroyed = false;
  let lost = false;
  let onScreen = true;
  let reduce = false;

  const shown = () => onScreen && document.visibilityState !== "hidden";

  // Starts a fresh measurement: the frames after a start or a pause say nothing about the shader.
  const settle = () => {
    warmup = WARMUP;
    windowMs = 0;
    windowFrames = 0;
    slowWindows = 0;
    fastWindows = 0;
  };

  function wake() {
    if (raf || destroyed || lost) return;
    settle();
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  /** Sizes the canvas to its parent; true when the backing store changed. */
  const resize = () => {
    const parent = canvas.parentElement;
    if (!parent) return false;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w <= 0 || h <= 0) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    pixelScale = Math.min(dpr, Math.sqrt(MAX_PIXELS / (w * h))) * quality;
    const width = Math.max(1, Math.floor(w * pixelScale));
    const height = Math.max(1, Math.floor(h * pixelScale));
    // Assigning a size clears the canvas, even the same size.
    if (width === canvas.width && height === canvas.height) return false;
    canvas.width = width;
    canvas.height = height;
    if (!lost) gl.viewport(0, 0, width, height);
    dirty = true;
    return true;
  };

  /** Judges each window of frames against the display's interval and moves the scale to match. */
  function budget(ms: number) {
    if (warmup > 0) {
      warmup -= 1;
      return;
    }
    gaps[windowFrames] = ms;
    windowMs += ms;
    windowFrames += 1;
    if (windowFrames < WINDOW) return;
    const mean = windowMs / windowFrames;
    windowMs = 0;
    windowFrames = 0;
    // A low percentile, not the minimum: the short frame that follows a late one is not the cadence.
    interval = Math.min(interval, gaps.slice().sort()[CADENCE_INDEX]!);

    if (mean > interval * SLOW_RATIO || mean > SLOW_CAP_MS) {
      fastWindows = 0;
      slowWindows += 1;
      if (slowWindows < 2) return;
      slowWindows = 0;
      if (quality > MIN_QUALITY) {
        if (steppedUp) recoverAfter *= 2;
        steppedUp = false;
        quality = Math.max(MIN_QUALITY, quality * 0.75);
        resize();
      } else {
        stalled = true;
      }
      return;
    }

    slowWindows = 0;
    if (quality >= 1 || mean > interval * FAST_RATIO) {
      fastWindows = 0;
      return;
    }
    fastWindows += 1;
    if (fastWindows < recoverAfter) return;
    fastWindows = 0;
    steppedUp = true;
    quality = Math.min(1, quality / 0.75);
    resize();
  }

  function tick(now: number) {
    raf = 0;
    if (destroyed || lost) return;
    const elapsed = Math.max(0, now - last);
    const dt = Math.min(0.1, elapsed / 1000);
    last = now;
    const still = reduce || stalled;
    const live = shown() && !still;
    if (live) {
      clock += dt;
      dirty = true;
      budget(elapsed);
    }

    // Ease the pointer and the altitude so neither ever steps.
    const settling =
      Math.abs(targetMouse.x - mouse.x) + Math.abs(targetMouse.y - mouse.y) > 0.001 ||
      Math.abs(progress - shownProgress) > 0.0005;
    if (settling) {
      mouse.x += (targetMouse.x - mouse.x) * 0.04;
      mouse.y += (targetMouse.y - mouse.y) * 0.04;
      // The altitude eases by time, not by frame (0.14 per 60 Hz frame): the world stage
      // (src/scene/Stage.tsx) replays the same ease to hold its horizon on this one, so the two
      // agree at any frame rate and the handoff never shows two horizons.
      const k = 1 - Math.pow(0.86, dt * 60);
      shownProgress = reduce ? progress : shownProgress + (progress - shownProgress) * k;
      if (Math.abs(progress - shownProgress) < 5e-4) shownProgress = progress;
      dirty = true;
    }

    // Nothing moved since the last frame: leave the canvas as it is.
    if (dirty) {
      gl!.uniform2f(uResolution, canvas.width, canvas.height);
      gl!.uniform1f(uTime, reduce ? STILL_TIME : STILL_TIME + clock);
      gl!.uniform1f(uProgress, shownProgress);
      gl!.uniform1f(uHorizon, horizon);
      gl!.uniform2f(uMouse, still ? 0 : mouse.x, still ? 0 : mouse.y);
      gl!.uniform1f(uPx, pixelScale);
      gl!.drawArrays(gl!.TRIANGLES, 0, 6);
      dirty = false;
    }

    if (live || (settling && shown())) raf = requestAnimationFrame(tick);
  }

  // Resizing cleared the canvas; draw now, not a frame later.
  const redraw = () => {
    if (destroyed || lost) return;
    cancelAnimationFrame(raf);
    raf = 0;
    dirty = true;
    last = performance.now();
    tick(last);
  };

  const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const onReduce = () => {
    reduce = mqReduce.matches;
    dirty = true;
    wake();
  };
  mqReduce.addEventListener("change", onReduce);
  reduce = mqReduce.matches;

  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || reduce || stalled) return;
    targetMouse.x = e.clientX / Math.max(window.innerWidth, 1) - 0.5;
    targetMouse.y = 0.5 - e.clientY / Math.max(window.innerHeight, 1);
    if (shown()) wake();
  };
  window.addEventListener("pointermove", onMove, { passive: true });

  resize();
  const ro = new ResizeObserver(() => {
    if (resize()) redraw();
  });
  if (canvas.parentElement) ro.observe(canvas.parentElement);
  // Coming back into view, or back to the tab, gives a stalled sky another try.
  const io = new IntersectionObserver(([entry]) => {
    const next = entry?.isIntersecting ?? true;
    if (next && !onScreen) stalled = false;
    onScreen = next;
    wake();
  });
  io.observe(canvas);
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") stalled = false;
    wake();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Without preventDefault the browser never restores a lost context.
  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
    cancelAnimationFrame(raf);
    raf = 0;
  };
  const onRestored = () => {
    if (destroyed || !initGl()) return;
    lost = false;
    dirty = true;
    gl.viewport(0, 0, canvas.width, canvas.height);
    wake();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  redraw();

  return {
    setProgress(next) {
      progress = Math.min(1, Math.max(0, next));
      if (shown()) wake();
    },
    setHorizon(next) {
      if (next === horizon) return;
      horizon = next;
      dirty = true;
      if (shown()) wake();
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      io.disconnect();
      mqReduce.removeEventListener("change", onReduce);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buf);
      // Free the GPU context once the canvas has left the page. A canvas still in the page
      // (a Strict Mode replay) keeps it, so the next engine can reuse it.
      const lose = gl.getExtension("WEBGL_lose_context");
      queueMicrotask(() => {
        if (!canvas.isConnected && !gl.isContextLost()) lose?.loseContext();
      });
    },
  };
}

// How far the fallback's first ridge may rise above the horizon, as a share of the height.
const FALLBACK_RISE = 0.05;
// The fallback's ridges, far to near, in a 100 x 100 box stretched over the ground: the crest,
// the fill under it and how strong the crest line is.
const RIDGES = [
  { crest: "M0 19 C12 11 22 12 34 17 S56 25 68 16 S90 11 100 17", fill: "var(--color-surface)", line: 0.55 },
  {
    crest: "M0 31 C14 37 26 33 40 29 S62 22 76 30 S92 36 100 32",
    fill: "color-mix(in srgb, var(--color-surface) 55%, var(--color-bg))",
    line: 0.6,
  },
  { crest: "M0 50 C16 44 30 47 46 52 S70 58 84 50 S96 46 100 47", fill: "var(--color-bg)", line: 0.7 },
  { crest: "M0 74 C18 79 34 78 52 72 S78 66 100 73", fill: "var(--color-bg)", line: 0.8 },
];

function mix(token: string, percent: number) {
  return `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;
}

/**
 * What shows when WebGL is missing: the same picture drawn by the page itself, from its tokens.
 * A sky gradient, a few fixed stars, the dusk glow behind line-drawn ridges at the shader's
 * horizon, and the same eased fade into the page at the bottom.
 */
function Fallback({ horizon }: { horizon: number }) {
  const y = `${((1 - horizon) * 100).toFixed(1)}%`;
  return (
    <>
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: [
            `radial-gradient(70% 30% at 60% ${y}, ${mix("--color-amber-edge", 30)}, transparent 70%)`,
            `linear-gradient(180deg, var(--color-bg) 0%, var(--color-surface) 55%, var(--color-surface-2) ${y})`,
          ].join(", "),
        }}
      />
      <div
        className="absolute inset-x-0 top-0 opacity-40 [mask-image:linear-gradient(to_bottom,black_35%,transparent)]"
        style={{
          height: y,
          // Three lattices with unrelated periods and offsets, so no row or column of stars shows.
          backgroundImage: [
            "radial-gradient(circle at 30% 30%, var(--color-fg) 0px, transparent 1.3px)",
            "radial-gradient(circle at 70% 65%, var(--color-accent) 0px, transparent 1px)",
            "radial-gradient(circle at 55% 20%, var(--color-fg-2) 0px, transparent 0.9px)",
          ].join(", "),
          backgroundSize: "211px 163px, 137px 197px, 89px 113px",
          backgroundPosition: "0 0, 61px 47px, 23px 71px",
        }}
      />
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-x-0 bottom-0 w-full"
        style={{ height: `${((horizon + FALLBACK_RISE) * 100).toFixed(1)}%` }}
      >
        {RIDGES.map((ridge) => (
          <g key={ridge.crest}>
            <path d={`${ridge.crest} V100 H0 Z`} fill={ridge.fill} />
            <path
              d={ridge.crest}
              fill="none"
              stroke="var(--color-line-strong)"
              strokeOpacity={ridge.line}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
      </svg>
      <div
        className="absolute inset-x-0 bottom-0 h-[24%]"
        style={{
          backgroundImage: `linear-gradient(180deg, transparent, ${mix("--color-bg", 19)} 25%, ${mix("--color-bg", 50)} 50%, ${mix("--color-bg", 81)} 75%, var(--color-bg))`,
        }}
      />
    </>
  );
}

/**
 * The hero sky: a horizon at dusk over drifting line-drawn dunes. `progress` (0..1) raises
 * the camera until only the night sky is left; it is a motion value, so scrolling renders nothing.
 * `horizon` is where the ground starts at rest, as a share of the height from the bottom.
 */
export function HorizonShader({
  progress,
  horizon = HORIZON_REST,
  className,
}: {
  progress?: MotionValue<number>;
  horizon?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Horizon | null>(null);
  const horizonRef = useRef(horizon);
  const [failed, setFailed] = useState(false);
  horizonRef.current = horizon;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = createHorizon(canvas, progress?.get() ?? 0, horizonRef.current);
    engineRef.current = engine;
    setFailed(engine === null);
    const stop = engine ? progress?.on("change", (v) => engine.setProgress(v)) : undefined;
    return () => {
      stop?.();
      engine?.destroy();
      engineRef.current = null;
    };
  }, [progress]);

  useEffect(() => {
    engineRef.current?.setHorizon(horizon);
  }, [horizon]);

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden bg-bg", className)}>
      <canvas ref={canvasRef} className={cn("absolute inset-0 size-full", failed && "hidden")} />
      {failed && <Fallback horizon={horizon} />}
    </div>
  );
}
