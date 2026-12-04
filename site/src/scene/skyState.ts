/*
 * The one sky. The page has exactly one sky canvas (src/components/HorizonShader.tsx: fixed, full
 * viewport, opaque, behind everything), and this is its state. There is one writer at a time:
 *
 * - The stage (Stage.tsx) writes it every frame it draws, from its own camera, and then calls drawSky()
 *   in the same animation frame, so the sky and the ground can never be a frame apart.
 * - When the stage has not driven it for SELF_AFTER_MS (the stage is off screen), the sky canvas runs
 *   its own loop and writes the hero's values itself (heroSky), the same function the stage replays for
 *   story time below 0, so the hand-over between the two writers cannot jump.
 *
 * The ground canvas never draws sky: it is transparent above the horizon and fades in over a long feather
 * below it. So at every pixel there is one sky, and no edge between two canvases anywhere.
 *
 * Contract (foundation; owned by unit A, additive changes only).
 */
import { clamp } from "./math";

export type SkyState = {
  /** The horizon, as a share of the viewport height from the bottom. May be far above 1 or below 0. */
  horizon: number;
  /** 0..1 the hero's camera lift, eased (its smoothstep already applied): near ridges sink, nebula drifts. */
  lift: number;
  /** 0..1 the dusk glow on the horizon. */
  dusk: number;
  /** 0..1 how much of the line-drawn ridges hung from the horizon shows. */
  ridge: number;
  /** The copy column in CSS px from the viewport's top-left; stars and ridge lines go quiet under it. */
  quiet: { x: number; y: number; w: number; h: number };
  /** 0..1 how present the copy is (the quiet follows the copy in). */
  hush: number;
  /** 0..1 desktop: the whole copy side (left of the column's right edge) is hushed too. */
  side: number;
  /** 0..1 the ending: at 1 the sky is the page colour (#070a14) and the cosmos star field has taken over. */
  fade: number;
  /** Vertical shift of the stars, CSS px (up is positive), so they ride with the horizon as the camera tilts. */
  stars: number;
  /** Seconds: the twinkle clock and the ridges' drift clock. Advanced by whoever drives. */
  time: number;
  ridgeT: number;
  /** performance.now() of the last frame the stage drove the sky. */
  drivenAt: number;
  /** The hero's geometry (Hero.tsx writes it on layout): its top in page px, height, and resting horizon. */
  hero: { top: number; height: number; /** Share of the hero's height from its bottom. */ h0: number };
  /** The hero's camera progress (0..0.6 while it scrolls away), eased by time; stepped by heroStep. */
  heroProg: number;
  /**
   * The journey's track bottom in page px (Journey.tsx writes it on layout; Infinity until known). Below it
   * (Start, cosmos, the footer) the sky is the page colour whatever the route in (HorizonShader's own loop).
   */
  end: number;
};

/** The hero shader's clock at its still frame (reduced motion shows this frame). */
export const SKY_T0 = 24;
/** The hero's resting horizon when nothing is measured yet. */
export const HORIZON_REST = 0.3;
/** How far the hero's camera has lifted when the hero has fully left the viewport. */
export const HERO_EXIT = 0.6;
/** The stage counts as gone after this long without driving the sky (ms). */
export const SELF_AFTER_MS = 150;
/** How far stars drift as the hero's camera lifts, CSS px at lift 1 (the hero's parallax). */
const STAR_LIFT_PX = 70;

export const sky: SkyState = {
  horizon: HORIZON_REST,
  lift: 0,
  dusk: 1,
  ridge: 1,
  quiet: { x: 0, y: 0, w: 0, h: 0 },
  hush: 0,
  side: 0,
  fade: 0,
  stars: 0,
  time: SKY_T0,
  ridgeT: SKY_T0,
  drivenAt: -Infinity,
  hero: { top: 0, height: 0, h0: HORIZON_REST },
  heroProg: 0,
  end: Infinity,
};

let drawer: (() => void) | null = null;

/** The sky canvas registers its draw; returns the unregister. */
export function registerSky(draw: () => void) {
  drawer = draw;
  return () => {
    if (drawer === draw) drawer = null;
  };
}

/** Draws the sky now from `sky` (the stage calls this in the same frame it draws the ground). */
export function drawSky() {
  drawer?.();
}

/** The hero's smoothstep on its progress. */
export function heroLift(prog: number) {
  const p = clamp(prog);
  return p * p * (3 - 2 * p);
}

/** The hero's progress target at a scroll position: 0 at its top, HERO_EXIT once it has left. */
export function heroTarget(scrollY: number, reduced: boolean) {
  const h = sky.hero;
  if (reduced || h.height <= 0) return 0;
  return HERO_EXIT * clamp((scrollY - h.top) / h.height);
}

/** Eases sky.heroProg toward its target by time (0.14 per 60 Hz frame); true while still moving. */
export function heroStep(dt: number, scrollY: number, reduced: boolean) {
  const target = heroTarget(scrollY, reduced);
  sky.heroProg = reduced ? target : sky.heroProg + (target - sky.heroProg) * (1 - Math.pow(0.86, dt * 60));
  if (Math.abs(target - sky.heroProg) < 5e-4) {
    sky.heroProg = target;
    return false;
  }
  return true;
}

/**
 * Where the hero's horizon is on screen at a scroll position and hero progress, as a share of the
 * viewport from the bottom: the hero's resting horizon, sunk by its lift, measured from the hero's top.
 */
export function heroHorizon(scrollY: number, vh: number, prog: number) {
  const h = sky.hero;
  const height = h.height > 0 ? h.height : vh;
  const fromTop = h.top - scrollY + height * (1 - (h.h0 - 1.15 * heroLift(prog)));
  return 1 - fromTop / Math.max(1, vh);
}

/**
 * The sky as the hero shows it (writes `sky`): its horizon, lift, dusk, ridges, no copy and no fade.
 * The sky canvas uses it when the stage is not driving; the stage uses the same numbers for s < 0.
 */
export function heroSky(scrollY: number, vh: number) {
  const prog = sky.heroProg;
  const lift = heroLift(prog);
  sky.horizon = heroHorizon(scrollY, vh, prog);
  sky.lift = lift;
  sky.dusk = 1 - smoothDusk(prog);
  sky.ridge = 1;
  sky.hush = 0;
  sky.side = 0;
  sky.fade = 0;
  sky.stars = starsFor(sky.horizon, vh, lift);
}

/** The hero's dusk falloff with its progress. */
function smoothDusk(prog: number) {
  const t = clamp(prog / 0.7);
  return t * t * (3 - 2 * t);
}

/**
 * The stars' (and the nebula's) shift: they ride with the horizon, as if fixed to the sky, so the page
 * scrolling the hero away and the camera tilting down carry them up together; less the hero's own
 * parallax with its lift (the ridges sink 1.15 hero heights per unit of lift, the stars only 70 px).
 */
export function starsFor(horizon: number, vh: number, lift: number) {
  const h = sky.hero;
  const height = h.height > 0 ? h.height : vh;
  const rest = 1 - (height * (1 - h.h0)) / Math.max(1, vh);
  return (horizon - rest) * vh + lift * (1.15 * height - STAR_LIFT_PX);
}
