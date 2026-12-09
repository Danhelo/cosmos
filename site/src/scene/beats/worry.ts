/*
 * The worry layer, the bench half of the `problem` beat.
 *
 * First: the rest of the team is dark and one camp stands alone under a lamp, like something on a test bench.
 * A small white light comes down the lamp's beam to it (the task) and one goes back up (what it did), and that
 * is the whole test. Then the lamp lifts away and the team comes in (imagine.ts). As the round's lights cross,
 * dotted paths fan out from the junction toward the others: where a word passed on could go next. They waver
 * and never reach a camp, and they dissolve as the join begins (MOMENTS.problem.ghostsOut).
 *
 * Under reduced motion the beat's still (its rest) is the team with its ghosts out.
 */
import { drawLight, ink, lightColour, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { at, CAMP_ORDER, CAMPS, type Path, ROADS, route, spline, type Vec2 } from "../world";

const BEAT = beatById("problem");
const M = MOMENTS.problem;
const DISSOLVE = M.ghostsOut;

/** What the others fade to while the single camp is on the bench. */
const DIM_CAMP = 0.07;
const DIM_ROAD = 0.05;

/** A path from points, each pushed sideways by an offset that grows from 0 at the start (a fan). */
function fanned(points: readonly Vec2[], side: number): Path {
  const base = spline(points, 0.12);
  const out: Vec2[] = [];
  for (let i = 0; i < base.p.length; i += 2) {
    const l = base.len[i]!;
    const q = at(base, l);
    const off = side * 0.2 * smooth(0, 1.4, l);
    out.push([q.x - Math.sin(q.ang) * off, q.y + Math.cos(q.ang) * off]);
  }
  out.push(base.p[base.p.length - 1]!);
  return spline(out);
}

const every = (p: Path, n = 3) => p.p.filter((_, i) => i % n === 0 || i === p.p.length - 1);

/**
 * The three ghost paths from the junction, each with how far along it may ever reach: always short of
 * the camp, so a ghost never arrives anywhere.
 */
const GHOSTS: readonly { path: Path; reach: number; seed: number }[] = (() => {
  const toBob = fanned(every(ROADS.town[1]!), -1);
  const toCarol = fanned(every(ROADS.town[2]!), 0.6);
  const carolDave = route("carol", "dave", "pod")!;
  const toDave = fanned([...every(ROADS.town[2]!), ...every(carolDave).slice(1)], -0.6);
  const short = (p: Path, gap: number) => (p.total - gap) / p.total;
  return [
    { path: toBob, reach: short(toBob, 0.5), seed: 0.0 },
    { path: toCarol, reach: short(toCarol, 0.75), seed: 2.1 },
    { path: toDave, reach: short(toDave, 0.85), seed: 4.7 },
  ];
})();

/** A soft, never-settling flicker in 0..1 (a few incommensurate sines; still under reduced motion). */
function flicker(t: number, seed: number) {
  const n = Math.sin(t * 5.3 + seed * 7.1) * 0.5 + Math.sin(t * 8.9 + seed * 3.3) * 0.3 + Math.sin(t * 2.2 + seed) * 0.2;
  return clamp(0.62 + 0.38 * n);
}

/** The lamp over the single camp: 0..1 how much of it shows, and how far it has lifted (0 on the bench .. 1 gone up). */
function lamp(s: number) {
  const on = smooth(M.single.lit, M.single.lit + M.campLitSpan, s);
  const lift = smooth(M.lampLifts[0], M.lampLifts[1], s);
  return { alpha: on * (1 - smooth(M.lampLifts[0] + 0.04, M.lampLifts[1], s)), lift };
}

/** How dark the rest of the team is: 1 on the bench, 0 when they are back. */
function bench(s: number) {
  return 1 - smooth(M.lampLifts[0], M.lampLifts[1], s);
}

/** 1 until the ghosts dissolve (MOMENTS.problem.ghostsOut). */
const fadeOut = (s: number) => 1 - smooth(DISSOLVE[0], DISSOLVE[1], s);

export const worryLayer: Layer = {
  id: "worry",
  span: [BEAT.from, DISSOLVE[1]],
  update(f) {
    const s = f.s;
    const dark = bench(s);
    if (dark > 0) {
      for (const id of CAMP_ORDER) {
        const c = f.camps[id];
        if (id === "carol") {
          c.lantern = lerp(c.lantern, 0.72, dark);
          c.toneMix = 0;
          c.spot = lamp(s).alpha;
        } else {
          c.shown = lerp(c.shown, c.shown * DIM_CAMP, dark);
          c.lantern = lerp(c.lantern, c.lantern * DIM_CAMP, dark);
        }
      }
      f.roads.town = lerp(f.roads.town, DIM_ROAD, dark);
      f.roads.pod = lerp(f.roads.pod, DIM_ROAD, dark);
      // The plank is drawn by length, not alpha: it simply goes while the rest is dark.
      f.roads.bridge = lerp(f.roads.bridge, 0, dark);
    }

    // The test: the camp's lantern answers as the task reaches it, and flares as its answer goes.
    const S = M.single;
    const took = smooth(S.ask[1] - 0.03, S.ask[1], s) * (1 - smooth(S.answer[0] + 0.04, S.answer[1], s));
    f.camps.carol.lantern = lerp(f.camps.carol.lantern, 1, took);
  },
  draw(ctx, f) {
    const s = f.s;
    drawLamp(ctx, f, s);
    drawTest(ctx, f, s);
    drawGhosts(ctx, f, s);
  },
};

/** Where the lamp and the camp's lantern are on screen (the lamp hangs above the ridge pole and lifts away). */
function lampAt(f: Frame, s: number) {
  const { alpha, lift } = lamp(s);
  const c = CAMPS.carol;
  const p = f.project(c.x, c.y);
  if (!p) return null;
  const phone = f.viewport.phone;
  const r = phone ? clamp(p.k * 0.3, 7, 8.4) : clamp(p.k * 0.36, 8.6, 10.4);
  // The lantern at the tent's door is placed by the camp's own unit (draw.ts campUnit), not the lamp's.
  const u = phone ? clamp(p.k * 0.26, 5.6, 15) : clamp(p.k * 0.3, 6.8, 18);
  const cx = p.x - 0.25 * u;
  const cy = p.y + 0.2 * u;
  const hang = 5.4 * r + lift * 7 * r;
  const h = 0.75 * r;
  return { p, r, cx, cy, lx: cx, ly: cy - hang, h, alpha, lift, bulb: { x: cx, y: cy - hang + h + 1.2 } };
}

/**
 * The test itself: a small white light comes down the lamp's beam to the camp, and after a moment one goes back
 * up to the lamp. Each leaves a short fading streak behind it, so a still frame shows which way it goes.
 */
function drawTest(ctx: CanvasRenderingContext2D, f: Frame, s: number) {
  const S = M.single;
  if (s < S.ask[0] || s > S.answer[1] + 0.02) return;
  const g = lampAt(f, s);
  if (!g || g.alpha <= 0.01) return;
  const top = { x: g.bulb.x, y: g.bulb.y + 3 };
  const foot = { x: g.cx, y: g.cy - 4 };
  const one = (u: number, down: boolean) => {
    if (u <= 0 || u >= 1) return;
    const e = u * u * (3 - 2 * u);
    const a0 = down ? top : foot;
    const a1 = down ? foot : top;
    const x = lerp(a0.x, a1.x, e);
    const y = lerp(a0.y, a1.y, e);
    const fade = smooth(0, 0.12, u) * (1 - smooth(0.88, 1, u)) * g.alpha;
    const tail = Math.min(0.18, e);
    const tx = lerp(a0.x, a1.x, e - tail);
    const ty = lerp(a0.y, a1.y, e - tail);
    const grad = ctx.createLinearGradient(tx, ty, x, y);
    grad.addColorStop(0, ink("fg", 0));
    grad.addColorStop(1, ink("fg", 0.45 * fade));
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(x, y);
    ctx.stroke();
    const rr = f.viewport.phone ? 2.8 : 3.2;
    ctx.beginPath();
    ctx.arc(x, y, rr * 2.6, 0, Math.PI * 2);
    ctx.fillStyle = ink("fg", 0.12 * fade);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, rr, 0, Math.PI * 2);
    ctx.fillStyle = ink("fg", fade);
    ctx.fill();
  };
  one(ramp(S.ask[0], S.ask[1], s), true);
  one(ramp(S.answer[0], S.answer[1], s), false);
}

/** The test-bench lamp over the single camp's tent: a small shade on a cord and a tight, soft pool of light. */
function drawLamp(ctx: CanvasRenderingContext2D, f: Frame, s: number) {
  const geo = lampAt(f, s);
  if (!geo || geo.alpha <= 0.01) return;
  const { p, r, cx, cy, alpha, lift } = geo;
  const a = alpha * clamp(f.camps.carol.shown);

  // The pool: a soft radial light on the ground, brightest under the tent. Lighter blend so it lifts
  // what is under it rather than covering it.
  const poolR = clamp(p.k * 1.25, 34, 64) * (1 + 0.25 * lift);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, poolR);
  g.addColorStop(0, ink("fg", 0.18 * a));
  g.addColorStop(0.45, ink("fg", 0.085 * a));
  g.addColorStop(0.8, ink("fg", 0.018 * a));
  g.addColorStop(1, ink("fg", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, poolR, 0, Math.PI * 2);
  ctx.fill();

  // The lamp: a shade with a bulb under it, on a cord that runs up out of the picture. It lifts away.
  const { lx, ly, h } = geo;
  const w = 1.15 * r;
  // A faint cone from the shade down to the pool.
  const cone = ctx.createLinearGradient(lx, ly, lx, cy);
  cone.addColorStop(0, ink("fg", 0.07 * a));
  cone.addColorStop(1, ink("fg", 0));
  ctx.fillStyle = cone;
  ctx.beginPath();
  ctx.moveTo(lx - w * 0.9, ly + h);
  ctx.lineTo(lx + w * 0.9, ly + h);
  ctx.lineTo(lx + poolR * 0.55, cy);
  ctx.lineTo(lx - poolR * 0.55, cy);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = a;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(lx, ly - 3 * r);
  ctx.lineTo(lx, ly);
  ctx.strokeStyle = ink("fg", 0.35);
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(lx - w * 0.3, ly);
  ctx.lineTo(lx + w * 0.3, ly);
  ctx.lineTo(lx + w, ly + h);
  ctx.lineTo(lx - w, ly + h);
  ctx.closePath();
  ctx.fillStyle = ink("bg");
  ctx.fill();
  ctx.strokeStyle = ink("fg", 0.9);
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(lx, ly + h + 1.2, 1.6, 0, Math.PI * 2);
  ctx.fillStyle = ink("fg");
  ctx.fill();
  ctx.restore();
}

/**
 * The ghosts: dotted paths of where a word could go next. Each grows out from the junction, wavers
 * in how far it reaches and flickers, and none ever reaches a camp. A dim ghost light rides each tip.
 */
function drawGhosts(ctx: CanvasRenderingContext2D, f: Frame, s: number) {
  if (s < M.ghosts[0]) return;
  // Out by the beat's rest (the reduced-motion still), then they keep wavering.
  const grow = smooth(M.ghosts[0] - 0.02, BEAT.rest + 0.02, s);
  const gone = fadeOut(s);
  if (grow <= 0.001 || gone <= 0.001) return;
  const look = lightColour("ghost");
  const phone = f.viewport.phone;
  for (const g of GHOSTS) {
    const t = f.t + g.seed;
    // How far it reaches: grows in, then wavers and never settles.
    const waver = 0.86 + 0.1 * Math.sin(t * 0.9) + 0.04 * Math.sin(t * 2.3 + 1.1);
    const end = g.path.total * g.reach * grow * waver;
    const a = look.alpha * gone * flicker(f.t, g.seed);
    strokePath(ctx, f, g.path, 0.25, end, ink("fg", 0.8 * a), phone ? 1.25 : 1.4, [2, 4.5]);
    drawLight(ctx, f, { path: g.path, l: end, kind: "ghost", alpha: 1.6 * gone * flicker(f.t * 1.3, g.seed + 0.5) });
  }
}
