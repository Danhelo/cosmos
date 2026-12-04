// Adapted from 21st.dev "Gravity Stars" by educalvolpz: https://21st.dev/@educalvolpz/components/gravity-stars
import { useReducedMotion } from "motion/react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

type Rgb = [number, number, number];

type Field = {
  destroy: () => void;
  render: () => void;
  resize: () => void;
  /** Viewport coordinates of the mouse, or null when it has left. Resolved against the canvas on the next drawn frame. */
  setPointer: (point: { x: number; y: number } | null) => void;
  /** The canvas or the quiet element may have moved on screen (a scroll, a reflow): measure again before the next frame. */
  invalidateRect: () => void;
  setRunning: (running: boolean) => void;
  setStill: (still: boolean) => void;
};

const MAX_DPR = 1.5;
const TAU = Math.PI * 2;

/** Stars per 1000 x 1000 CSS pixels, so a phone and a desktop get the same sky. */
const DENSITY = 110;
const MIN_COUNT = 40;
const MAX_COUNT = 320;
const STAR_SIZE = 1.1;
/** The sprite's radius over the core's: just enough for a soft edge. No halo: the page has none. */
const GLOW = 1.9;
const TWINKLE = 0.4;
const TWINKLE_RATE = 0.9;
const DRIFT_SPEED = 3;
/** Drift and twinkle are slow, so half the display's rate is enough. */
const MIN_FRAME_MS = 30;

/** How far the pointer reaches, and the most a near star leans toward it, in CSS pixels. */
const POINTER_RANGE = 340;
const LEAN = 22;
/** Per-frame easing of the lean at 60 fps: slow enough to read as weight. */
const LEAN_EASE = 0.045;

/** Inside the quiet element a star keeps this much of its light and of its size, easing in over the feather. */
const QUIET_LIGHT = 0.25;
const QUIET_SIZE = 0.65;
const QUIET_FEATHER = 48;

/** `u ** DEPTH_BIAS` skews the pool towards small, far stars. */
const DEPTH_BIAS = 1.9;
const SPRITE_PX = 64;
const SPRITE_LEVELS = 5;
const SEED = 987_654_321;
const LEHMER_MULTIPLIER = 16_807;
const LEHMER_MODULUS = 2_147_483_647;

const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

/**
 * Reads the page's colour tokens as channels: a hidden probe resolves the cascade,
 * then a 1x1 canvas converts whatever notation came back.
 */
function resolveTokens(names: string[], host: HTMLElement): Rgb[] | null {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.append(probe);
  const resolved = names.map((name) => {
    probe.style.color = `var(${name})`;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = window.getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    const { data } = context.getImageData(0, 0, 1, 1);
    return [data[0], data[1], data[2]] as Rgb;
  });
  probe.remove();
  return resolved;
}

/** Deterministic Lehmer PRNG, so the sky is the same on every visit. */
function createRandom(seed: number) {
  let state = seed % LEHMER_MODULUS || 1;
  return () => {
    state = (state * LEHMER_MULTIPLIER) % LEHMER_MODULUS;
    return state / LEHMER_MODULUS;
  };
}

/** A small disc with a soft, antialiased edge (no halo). Built once per tint and blitted per star. */
function paintSprite(sprite: HTMLCanvasElement, [r, g, b]: Rgb) {
  const context = sprite.getContext("2d");
  if (!context) return;
  const center = SPRITE_PX / 2;
  const gradient = context.createRadialGradient(center, center, 0, center, center, center);
  gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1)`);
  gradient.addColorStop(0.35, `rgba(${r}, ${g}, ${b}, 0.92)`);
  gradient.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.4)`);
  gradient.addColorStop(0.8, `rgba(${r}, ${g}, ${b}, 0.08)`);
  gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  context.clearRect(0, 0, SPRITE_PX, SPRITE_PX);
  context.fillStyle = gradient;
  context.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
}

function createField(
  canvas: HTMLCanvasElement,
  palette: { base: Rgb; cool: Rgb; dim: Rgb },
  quiet: HTMLElement | null,
): Field | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  // One sprite per tint step, from the cool end through the base colour to the dim end. No warm tint:
  // amber is a data colour on this page.
  const sprites: HTMLCanvasElement[] = [];
  for (let level = 0; level < SPRITE_LEVELS; level++) {
    const sprite = document.createElement("canvas");
    sprite.width = SPRITE_PX;
    sprite.height = SPRITE_PX;
    const ramp = level / (SPRITE_LEVELS - 1);
    const end = ramp < 0.5 ? palette.cool : palette.dim;
    const amount = Math.abs(ramp - 0.5) * 1.3;
    paintSprite(sprite, [
      Math.round(mix(palette.base[0], end[0], amount)),
      Math.round(mix(palette.base[1], end[1], amount)),
      Math.round(mix(palette.base[2], end[2], amount)),
    ]);
    sprites.push(sprite);
  }

  const homeX = new Float32Array(MAX_COUNT);
  const homeY = new Float32Array(MAX_COUNT);
  const leanX = new Float32Array(MAX_COUNT);
  const leanY = new Float32Array(MAX_COUNT);
  const driftX = new Float32Array(MAX_COUNT);
  const driftY = new Float32Array(MAX_COUNT);
  const depth = new Float32Array(MAX_COUNT);
  const phase = new Float32Array(MAX_COUNT);
  const rate = new Float32Array(MAX_COUNT);
  const jitter = new Float32Array(MAX_COUNT);
  const seedX = new Float32Array(MAX_COUNT);
  const seedY = new Float32Array(MAX_COUNT);
  const tintLevel = new Uint8Array(MAX_COUNT);

  const random = createRandom(SEED);
  for (let i = 0; i < MAX_COUNT; i++) {
    seedX[i] = random();
    seedY[i] = random();
    const z = random() ** DEPTH_BIAS;
    depth[i] = z;
    phase[i] = random() * TAU;
    rate[i] = TWINKLE_RATE * (0.6 + random() * 0.8);
    jitter[i] = 0.75 + random() * 0.5;
    // Averaging two draws keeps most stars near the neutral base colour.
    tintLevel[i] = Math.min(SPRITE_LEVELS - 1, Math.floor(((random() + random()) / 2) * SPRITE_LEVELS));
    const angle = random() * TAU;
    // Nearer stars drift faster: the parallax that gives the field its depth.
    const magnitude = DRIFT_SPEED * (0.2 + z);
    driftX[i] = Math.cos(angle) * magnitude;
    driftY[i] = Math.sin(angle) * magnitude;
  }

  const startedAt = performance.now();
  let width = 1;
  let height = 1;
  let count = 0;
  let seeded = false;
  let pointerX = 0;
  let pointerY = 0;
  let pointerActive = false;
  let client: { x: number; y: number } | null = null;
  let pointerDirty = false;
  let left = 0;
  let top = 0;
  let rectStale = true;
  // The quiet element's box in canvas coordinates, grown by the feather. Empty when there is none.
  let quietLeft = 0;
  let quietTop = 0;
  let quietRight = 0;
  let quietBottom = 0;
  let stillFrame = 0;

  const measure = (rect: DOMRect) => {
    left = rect.left;
    top = rect.top;
    rectStale = false;
    pointerDirty = true;
    if (!quiet) return;
    const box = quiet.getBoundingClientRect();
    quietLeft = box.left - left - QUIET_FEATHER;
    quietTop = box.top - top - QUIET_FEATHER;
    quietRight = box.right - left + QUIET_FEATHER;
    quietBottom = box.bottom - top + QUIET_FEATHER;
  };
  let still = false;
  let lastFrameAt = startedAt;
  let frame = 0;
  let running = false;
  let destroyed = false;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    measure(rect);
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const previousWidth = width;
    const previousHeight = height;
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const next = Math.round(Math.min(MAX_COUNT, Math.max(MIN_COUNT, (width * height * DENSITY) / 1_000_000)));
    if (!seeded) {
      for (let i = 0; i < MAX_COUNT; i++) {
        homeX[i] = seedX[i] * width;
        homeY[i] = seedY[i] * height;
      }
      seeded = true;
    } else {
      const scaleX = width / previousWidth;
      const scaleY = height / previousHeight;
      for (let i = 0; i < MAX_COUNT; i++) {
        homeX[i] *= scaleX;
        homeY[i] *= scaleY;
      }
    }
    count = next;
  };

  /**
   * Each star eases toward a small offset in the pointer's direction and back to rest
   * when the pointer leaves. Near stars lean further than far ones. Returns true while
   * any star is still moving.
   */
  const step = (delta: number) => {
    const ease = 1 - (1 - LEAN_EASE) ** (delta * 60);
    let moving = false;
    for (let i = 0; i < count; i++) {
      homeX[i] += driftX[i] * delta;
      homeY[i] += driftY[i] * delta;
      if (homeX[i] < 0) homeX[i] += width;
      else if (homeX[i] > width) homeX[i] -= width;
      if (homeY[i] < 0) homeY[i] += height;
      else if (homeY[i] > height) homeY[i] -= height;

      let targetX = 0;
      let targetY = 0;
      if (pointerActive) {
        const dx = pointerX - homeX[i];
        const dy = pointerY - homeY[i];
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < POINTER_RANGE && distance > 0.001) {
          const fall = 1 - distance / POINTER_RANGE;
          // Zero at the pointer itself, so a star under it does not jump from side to side.
          const pull = fall * fall * Math.min(1, distance / 60) * LEAN * (0.25 + depth[i]);
          targetX = (dx / distance) * pull;
          targetY = (dy / distance) * pull;
        }
      }
      leanX[i] += (targetX - leanX[i]) * ease;
      leanY[i] += (targetY - leanY[i]) * ease;
      if (Math.abs(targetX - leanX[i]) + Math.abs(targetY - leanY[i]) > 0.01) moving = true;
    }
    return moving;
  };

  const draw = () => {
    const elapsed = (performance.now() - startedAt) / 1000;
    context.clearRect(0, 0, width, height);
    for (let i = 0; i < count; i++) {
      const z = depth[i];
      // Each star has its own phase and rate, so the field never pulses in unison.
      const wave = still ? Math.sin(phase[i]) : Math.sin(elapsed * rate[i] + phase[i]);
      const alpha = (0.16 + z * 0.74) * (1 - TWINKLE * 0.5 * (1 - wave));
      const x = homeX[i] + leanX[i];
      const y = homeY[i] + leanY[i];
      // 0 outside the quiet box, 1 once the star is a feather's width inside it.
      const inside = Math.min(x - quietLeft, quietRight - x, y - quietTop, quietBottom - y) / QUIET_FEATHER;
      const hush = inside <= 0 ? 0 : inside >= 1 ? 1 : inside * inside * (3 - 2 * inside);
      const light = alpha * mix(1, QUIET_LIGHT, hush);
      if (light <= 0.01) continue;
      const core = STAR_SIZE * (0.45 + z * 1.5) * jitter[i];
      const halo = core * GLOW * mix(1, QUIET_SIZE, hush);
      context.globalAlpha = Math.min(1, light);
      context.drawImage(sprites[tintLevel[i]], x - halo, y - halo, halo * 2, halo * 2);
    }
    context.globalAlpha = 1;
  };

  /** The pointer in canvas coordinates. Runs only on a drawn frame, and only after the mouse or the page moved. */
  const resolvePointer = () => {
    pointerDirty = false;
    if (!client) {
      pointerActive = false;
      return;
    }
    pointerX = client.x - left;
    pointerY = client.y - top;
    pointerActive = pointerX >= 0 && pointerY >= 0 && pointerX <= width && pointerY <= height;
  };

  const tick = () => {
    if (destroyed || !running) return;
    frame = requestAnimationFrame(tick);
    const now = performance.now();
    if (now - lastFrameAt < MIN_FRAME_MS) return;
    if (rectStale) measure(canvas.getBoundingClientRect());
    if (pointerDirty) resolvePointer();
    const delta = Math.min((now - lastFrameAt) / 1000, 0.1);
    lastFrameAt = now;
    step(delta);
    draw();
  };

  resize();

  return {
    destroy: () => {
      destroyed = true;
      running = false;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(stillFrame);
      canvas.width = 0;
      canvas.height = 0;
      for (const sprite of sprites) {
        sprite.width = 0;
        sprite.height = 0;
      }
    },
    render: () => {
      resize();
      draw();
    },
    resize: () => {
      resize();
      if (!running) draw();
    },
    setPointer: (point) => {
      client = point;
      pointerDirty = true;
    },
    invalidateRect: () => {
      rectStale = true;
      // A still sky (reduced motion) has no loop to pick this up, so it redraws once, at most once a frame.
      if (running || destroyed || !quiet || stillFrame) return;
      stillFrame = requestAnimationFrame(() => {
        stillFrame = 0;
        if (destroyed || running) return;
        measure(canvas.getBoundingClientRect());
        draw();
      });
    },
    setRunning: (next) => {
      if (destroyed || running === next) return;
      running = next;
      if (next) {
        rectStale = true;
        lastFrameAt = performance.now();
        frame = requestAnimationFrame(tick);
      } else {
        cancelAnimationFrame(frame);
      }
    },
    setStill: (next) => {
      still = next;
    },
  };
}

/**
 * A quiet starfield for the cosmos section. Stars drift slowly, twinkle, and lean a
 * little toward the pointer. It fills its positioned parent, draws behind the content
 * and takes no pointer events. Behind the `quiet` element the stars thin out, so small
 * text over the sky stays sharp. It runs only while it is on screen, its tab is visible and its
 * parent says it shows (`active`).
 */
export function StarField({
  className,
  quiet,
  active: shown = true,
}: {
  className?: string;
  quiet?: RefObject<HTMLElement | null>;
  /** False while the field is hidden by its parent (opacity 0): the loop stops and scrolls are ignored. */
  active?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef<Field | null>(null);
  const [supported, setSupported] = useState(true);
  const [active, setActive] = useState(false);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const tokens = resolveTokens(["--color-fg", "--color-accent", "--color-fg-2"], host);
    const still = quiet?.current ?? null;
    const field = tokens
      ? createField(canvas, { base: tokens[0], cool: tokens[1], dim: tokens[2] }, still)
      : null;
    fieldRef.current = field;
    setSupported(field !== null);
    if (!field) return;

    const resizer = new ResizeObserver(() => field.resize());
    resizer.observe(canvas);
    if (still) resizer.observe(still);

    let onScreen = false;
    const sync = () => setActive(onScreen && document.visibilityState === "visible");
    // The host fades out at both ends, so the loop stops while only a faded edge is on screen.
    const watcher = new IntersectionObserver(
      (entries) => {
        onScreen = entries.some((entry) => entry.isIntersecting);
        sync();
      },
      { rootMargin: "-10% 0px" },
    );
    watcher.observe(host);
    document.addEventListener("visibilitychange", sync);
    // The canvas is pinned while the content scrolls over it, so both are measured again after a scroll.
    const onScroll = () => {
      if (onScreen && shownRef.current) field.invalidateRect();
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      resizer.disconnect();
      watcher.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("scroll", onScroll);
      field.destroy();
      fieldRef.current = null;
    };
    // The quiet element is read once: it is the same node for the life of the section.
  }, []);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const run = active && shown && !reduceMotion;
    field.setStill(reduceMotion === true);
    field.setRunning(run);
    if (!run) field.render();
  }, [active, shown, reduceMotion, supported]);

  useEffect(() => {
    if (!active || !shown || reduceMotion) return;
    // The field sits behind the content and takes no events itself, so it listens on the window.
    // The handlers only store what happened: the canvas is measured in the frame loop, never here.
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      fieldRef.current?.setPointer({ x: event.clientX, y: event.clientY });
    };
    const onLeave = () => fieldRef.current?.setPointer(null);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      onLeave();
    };
  }, [active, shown, reduceMotion]);

  return (
    <div ref={hostRef} aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-clip", className)}>
      {supported ? (
        // One viewport of sky, pinned while the section scrolls past, so the canvas is never taller than the screen.
        <div className="sticky top-0 h-svh">
          <canvas ref={canvasRef} className="block size-full" />
        </div>
      ) : (
        <div
          className="absolute inset-0 opacity-50"
          style={{
            backgroundImage: [
              "radial-gradient(circle at 30% 30%, var(--color-fg) 0px, transparent 1.2px)",
              "radial-gradient(circle at 70% 65%, var(--color-accent) 0px, transparent 1px)",
            ].join(", "),
            backgroundSize: "131px 131px, 89px 89px",
          }}
        />
      )}
    </div>
  );
}
