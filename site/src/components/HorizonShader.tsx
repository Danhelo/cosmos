// Adapted from 21st.dev "Shader Sky" by radiumcoders: https://21st.dev/@radiumcoders/components/shader-sky
/*
 * The page's one sky. One opaque WebGL canvas, fixed behind everything (z -10), that draws the night
 * sky, its nebula and stars, the dusk on the horizon, and the five line-drawn ridges hung from the
 * horizon. Nothing else on the page draws sky: the world stage's ground canvas lies over it, clear above
 * the horizon and fading in over a long feather below it, so there is one sky at every pixel and no edge
 * between two canvases anywhere.
 *
 * Its state is src/scene/skyState.ts. The stage writes it and calls drawSky() in the same frame it draws
 * the ground. When the stage has not driven it for a moment (it is off screen), this canvas runs its own
 * loop from the hero's scroll (heroSky). Under reduced motion it draws one frame on demand.
 *
 * It always draws the current state, even under the ground: the ground canvas is never fully opaque (far off
 * it thins into this sky by its fog), so a stale frame here would show through it as a second sky. Only the
 * ending, held at the page colour, is drawn once.
 */
import { useEffect, useRef, useState } from "react";

import { createFullscreenGl } from "@/scene/gl";
import { heroSky, heroStep, registerSky, SELF_AFTER_MS, sky } from "@/scene/skyState";

const UNIFORMS = [
  "u_res",
  "u_px",
  "u_time",
  "u_ridgeT",
  "u_horizon",
  "u_lift",
  "u_dusk",
  "u_ridge",
  "u_quiet",
  "u_hush",
  "u_side",
  "u_fade",
  "u_stars",
] as const;

const FRAG = `
// The star and noise hashes need more than 16 bits; mediump only where highp does not exist.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
// Device pixels per CSS pixel, so stars and lines keep their size on any screen.
uniform float u_px;
uniform float u_time;
// The ridges' drift clock.
uniform float u_ridgeT;
// The horizon, as a share of the height from the bottom (may lie far outside 0..1).
uniform float u_horizon;
// The camera's lift, eased: nearer ridges sink below the horizon as it rises.
uniform float u_lift;
uniform float u_dusk;
// 0..1 how much of the ridges shows.
uniform float u_ridge;
// The copy column in device px (x, y from the bottom, w, h); stars and ridge lines go quiet under it.
uniform vec4 u_quiet;
uniform float u_hush;
uniform float u_side;
// 0..1 the ending: the sky goes to the page colour.
uniform float u_fade;
// The stars' and nebula's vertical shift, CSS px (up is positive).
uniform float u_stars;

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
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / u_res;
  vec2 css = fc / u_px;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y);
  float lift = u_lift;
  float dusk = u_dusk;

  float horizon = u_horizon;
  float sy = uv.y - horizon;
  float alt = max(sy, 0.0);
  // The glow sits right of centre; on a narrow screen it stays inside the frame.
  float gx = min(0.17 * aspect, 0.32);
  // Narrower on a portrait screen, so the far edges stay cool there too.
  float gdx = (p.x - gx) * max(1.0, 0.85 / aspect);

  // The copy column, feathered over about 48 px so it is never a box.
  float fe = 48.0 * u_px;
  vec2 qa = smoothstep(u_quiet.xy - fe, u_quiet.xy + fe * 0.25, fc)
    * (1.0 - smoothstep(u_quiet.xy + u_quiet.zw - fe * 0.25, u_quiet.xy + u_quiet.zw + fe, fc));
  float quiet = qa.x * qa.y * step(1.0, u_quiet.z) * u_hush;
  float side = u_side * step(1.0, u_quiet.z)
    * (1.0 - smoothstep(u_quiet.x + u_quiet.z - 40.0 * u_px, u_quiet.x + u_quiet.z + 160.0 * u_px, fc.x));

  // Sky: zenith navy easing into a lighter blue near the horizon.
  vec3 zenith = vec3(0.027, 0.039, 0.078);
  vec3 low = vec3(0.066, 0.094, 0.208);
  vec3 col = mix(low, zenith, 1.0 - exp(-alt * 3.4));

  // Nebula: domain-warped fbm, blue toward violet, riding with the stars.
  float ys = (css.y - u_stars) / max(u_res.y / u_px, 1.0);
  vec2 q = vec2(p.x, ys) * 1.55 + vec2(u_time * 0.004, 0.0);
  float n = fbm(q + 0.7 * vec2(fbm(q * 1.6 + 3.1), fbm(q * 1.6 + 8.4)));
  float neb = smoothstep(0.36, 0.86, n);
  vec3 nebCol = mix(vec3(0.13, 0.21, 0.56), vec3(0.34, 0.22, 0.60), fbm(q * 0.7 + 11.0));
  col += nebCol * neb * neb * mix(0.26, 0.38, lift) * smoothstep(0.02, 0.3, alt) * (1.0 - 0.5 * quiet);

  // Dusk: a wide ember wash and a narrow amber band hugging the horizon.
  vec2 gd = vec2(gdx * 0.7, sy * 2.6);
  float wash = exp(-dot(gd, gd) * 7.5);
  float band = exp(-alt * 13.0) * exp(-gdx * gdx * 1.1);
  vec3 amber = vec3(0.961, 0.776, 0.42);
  vec3 ember = vec3(0.92, 0.43, 0.13);
  vec3 mauve = vec3(0.30, 0.22, 0.44);
  col *= 1.0 - 0.55 * wash * dusk;
  col += (mauve * exp(-alt * 4.5) * exp(-gdx * gdx * 0.4) * 0.07 + ember * wash * 0.22 + amber * band * 0.40) * dusk;

  // Stars, dimmed by the air near the horizon, drowned by the glow, quiet under the copy.
  vec2 sfc = css - vec2(0.0, u_stars);
  vec3 st = stars(sfc, 23.0, 0.0, 0.62, 0.0, u_time) * 0.75
    + stars(sfc + 11.5, 67.0, 41.0, 0.6, 1.0, u_time) * 1.3;
  float clear = smoothstep(0.0, 0.2, alt) * (1.0 - 0.8 * dusk * wash) * (1.0 - 0.85 * quiet);
  col += st * clear * mix(0.85, 1.15, lift);

  // Below the horizon, where the ridges have gone: the haze of the far land easing into the land's dark, the
  // same dark the ground canvas paints (worldShader.ts zenith * 1.1). The ground canvas is transparent far
  // off (its fog), so this is the one colour the distance ever has.
  vec3 land = zenith * 1.1;
  col = mix(col, land, (1.0 - u_ridge) * smoothstep(0.0, 0.2, -sy));

  // Terrain, far to near, hung from the horizon.
  if (u_ridge > 0.002) {
    vec3 lineCool = vec3(0.686, 0.765, 1.0);
    float warmth = exp(-gdx * gdx * 2.2) * dusk;
    float px = 1.0 / u_res.y;
    float aa = 0.75 / u_px;
    float widen = pow(max(1.0, 1.3 / aspect), 0.7);
    for (int i = 0; i < 5; i++) {
      float fi = float(i);
      float k = fi / 4.0;
      float base = horizon - 0.03 - k * k * 0.25 - lift * k * 0.55;
      float amp = mix(0.05, 0.13, k);
      float freq = mix(3.0, 1.0, k) * widen;
      float shift = u_ridgeT * mix(0.004, 0.034, k * k) + fi * 17.3;
      float seed = fi * 31.7;
      float r = dune(p.x * freq + shift, seed);
      float r2 = dune((p.x + px) * freq + shift, seed);
      float slope = (r2 - r) * amp / px;
      float h = base + amp * r;
      float d = (uv.y - h) / sqrt(1.0 + slope * slope) * u_res.y / u_px;
      vec3 fill = vec3(0.020, 0.028, 0.058);
      fill = mix(fill, vec3(0.050, 0.068, 0.150), (1.0 - k) * 0.55);
      fill += ember * warmth * (1.0 - k) * (1.0 - k) * 0.07;
      col = mix(col, fill, (1.0 - smoothstep(-aa, aa, d)) * u_ridge);
      vec3 lineCol = mix(lineCool, amber, warmth * 0.85);
      float strength = mix(0.20, 0.42, k);
      float half_w = mix(0.5, 0.7, k);
      float line = 1.0 - smoothstep(half_w - aa, half_w + aa, abs(d));
      float bloom = exp(-abs(d) / mix(3.0, 6.0, k)) * 0.08;
      col += lineCol * (line + bloom) * strength * u_ridge * (1.0 - 0.8 * quiet) * (1.0 - 0.4 * side);
    }
  }

  // A light vignette (the ground canvas has the same one).
  vec2 vg = uv - 0.5;
  col *= 1.0 - dot(vg, vg) * 0.22;

  // Triangular dither of one 8-bit step, from whole pixel coordinates wrapped to keep them small.
  vec2 dp = mod(floor(fc), 1024.0);
  col += (hash21(dp) + hash21(dp + 71.3) - 1.0) * (1.0 / 255.0) * (1.0 - u_fade);

  // The ending: the page colour, exactly (no dither), so the footer's own background meets it unseen.
  col = mix(col, zenith, u_fade);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/** The most device pixels the canvas may have; a larger window is drawn at a lower scale and stretched. */
const MAX_PIXELS = 2_200_000;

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

/** The page-colour veil over the fallback sky: it follows sky.fade, as the shader's sky does. */
const VEIL_ID = "sky-fallback-veil";

/**
 * Without WebGL the fallback sky is a still picture, so the ending's fade is a veil of the page colour over it:
 * the stage writes sky.fade each frame and calls drawSky, and past the track (Start, cosmos) it is whole.
 * Returns the cleanup.
 */
function fallbackFade() {
  const set = () => {
    const el = document.getElementById(VEIL_ID);
    if (!el) return;
    const vh = window.innerHeight || 1;
    const y = window.scrollY;
    const fade = y < sky.hero.top + sky.hero.height ? 0 : y + vh > sky.end ? 1 : sky.fade;
    el.style.opacity = fade.toFixed(3);
  };
  const unregister = registerSky(set);
  window.addEventListener("scroll", set, { passive: true });
  set();
  return () => {
    unregister();
    window.removeEventListener("scroll", set);
  };
}

/**
 * The page's sky, mounted once (App.tsx): fixed, full viewport, opaque, behind everything.
 */
export function HorizonShader() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduce = mqReduce.matches;
    let raf = 0;
    let last = performance.now();
    // The last state drawn, so a frame that would draw the same still picture is skipped.
    let drawnKey = "";
    let dirty = true;

    const engine = createFullscreenGl(canvas, FRAG, UNIFORMS, {
      onLost: () => setFailed(true),
      onRestored: () => {
        setFailed(false);
        dirty = true;
        draw();
      },
    });
    setFailed(engine === null);
    if (!engine) return fallbackFade();

    const fit = () => {
      const w = canvas.parentElement?.clientWidth ?? 1;
      const h = canvas.parentElement?.clientHeight ?? 1;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      engine.setQuality(Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, w * h * dpr * dpr))));
      dirty = true;
    };

    const draw = () => {
      if (!engine.usable) return;
      const ps = engine.pixelScale;
      const H = canvas.height / ps;
      const q = sky.quiet;
      // A still frame (reduced motion, or the ending held at the page colour) is drawn once.
      const key = sky.fade >= 1 ? "end" : reduce ? JSON.stringify(sky) : "";
      if (key && key === drawnKey && !dirty) return;
      drawnKey = key;
      dirty = false;
      engine.draw((g, u) => {
        g.uniform2f(u.u_res, canvas.width, canvas.height);
        g.uniform1f(u.u_px, ps);
        g.uniform1f(u.u_time, sky.time);
        g.uniform1f(u.u_ridgeT, sky.ridgeT);
        g.uniform1f(u.u_horizon, sky.horizon);
        g.uniform1f(u.u_lift, sky.lift);
        g.uniform1f(u.u_dusk, sky.dusk);
        g.uniform1f(u.u_ridge, sky.ridge);
        g.uniform4f(u.u_quiet, q.x * ps, (H - q.y - q.h) * ps, q.w * ps, q.h * ps);
        g.uniform1f(u.u_hush, sky.hush);
        g.uniform1f(u.u_side, sky.side);
        g.uniform1f(u.u_fade, sky.fade);
        g.uniform1f(u.u_stars, sky.stars);
      });
    };
    const unregister = registerSky(draw);

    // Its own loop, only while the stage is not driving: the hero's sky from the scroll.
    const tick = (now: number) => {
      raf = 0;
      const dt = Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      if (now - sky.drivenAt >= SELF_AFTER_MS) {
        const vh = window.innerHeight || 1;
        const y = window.scrollY;
        const heroShown = y < sky.hero.top + sky.hero.height;
        const moving = heroStep(dt, y, reduce);
        // Past the hero the last state the stage wrote stands (the ending, at the page colour).
        if (heroShown) heroSky(y, vh);
        // Below the journey's track (Start, cosmos, the footer) the sky is the page colour, even on a cold
        // deep link where the stage never ran.
        else if (y + vh > sky.end) {
          sky.fade = 1;
          sky.ridge = 0;
        }
        if (!reduce) {
          sky.time += dt;
          sky.ridgeT += dt;
        }
        if (heroShown || moving || dirty || sky.fade < 1) draw();
      }
      if (!reduce && document.visibilityState === "visible") raf = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!raf && document.visibilityState === "visible") {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    const onReduce = () => {
      reduce = mqReduce.matches;
      dirty = true;
      wake();
    };
    const onScroll = () => wake();
    mqReduce.addEventListener("change", onReduce);
    document.addEventListener("visibilitychange", onScroll);
    window.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => {
      fit();
      engine.resize();
      dirty = true;
      draw();
    });
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    fit();
    heroSky(window.scrollY, window.innerHeight || 1);
    draw();
    wake();

    return () => {
      cancelAnimationFrame(raf);
      unregister();
      ro.disconnect();
      mqReduce.removeEventListener("change", onReduce);
      document.removeEventListener("visibilitychange", onScroll);
      window.removeEventListener("scroll", onScroll);
      engine.destroy();
    };
  }, []);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-bg">
      <canvas ref={canvasRef} className={failed ? "hidden" : "absolute inset-0 size-full"} />
      {failed && <Fallback horizon={sky.hero.h0} />}
      {failed && <div id={VEIL_ID} className="absolute inset-0 bg-bg" style={{ opacity: 0 }} />}
    </div>
  );
}
