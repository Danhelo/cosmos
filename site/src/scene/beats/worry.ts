/*
 * The worry layer, the second half of the `problem` beat.
 *
 * First half: the rest of the team goes dark and Carol stands alone under one lamp, like something on a
 * test bench. She glows a steady white. Second half: the lamp lifts away, the team comes back, and one
 * plain white light leaves Alice on the upper road (no amber yet: amber is only ever the claim, and
 * nobody has said it). It stops at the junction before Bob's camp, and three dotted white paths fan out
 * from it, to Bob, to Carol, and down the lower road over the bridge to Dave: where a word passed on could
 * go next. They flicker and never settle.
 *
 * The span reaches into `rover` so the whisper and its ghosts dissolve there (MOMENTS.problem.ghostsOut),
 * before reaching any camp.
 * Under reduced motion the beat's still (its rest) is the second half, held.
 */
import { drawLight, ink, lightColour, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { at, CAMP_ORDER, CAMPS, type Path, ROADS, route, spline, type Vec2 } from "../world";

const BEAT = beatById("problem");
const M = MOMENTS.problem;
const DISSOLVE = M.ghostsOut;

/** What the others fade to while Carol is on the bench. */
const DIM_CAMP = 0.07;
const DIM_ROAD = 0.05;

/** The upper road's first piece: Alice to the junction. */
const ALICE_ROAD = ROADS.town[0]!;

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

/** Lamp on Carol: 0..1 how much of it shows, and how far it has lifted (0 on the bench .. 1 gone up). */
function lamp(s: number) {
  const on = smooth(M.dark[0], M.dark[1], s);
  const lift = smooth(M.lampLifts[0], M.lampLifts[1], s);
  return { alpha: on * (1 - smooth(M.lampLifts[0] + 0.04, M.lampLifts[1], s)), lift };
}

/** How dark the rest of the team is: 1 on the bench, 0 when they are back. */
function bench(s: number) {
  return smooth(M.dark[0], M.dark[1], s) * (1 - smooth(M.lampLifts[0], M.lampLifts[1], s));
}

/** The whisper's progress along Alice's road to the junction, and whether it has left. */
function whisper(s: number) {
  const p = smooth(M.whisper[0], M.whisper[1], s);
  return { l: ALICE_ROAD.total * p, out: s >= M.whisper[0] };
}

/** 1 until the whisper and the ghosts dissolve (MOMENTS.problem.ghostsOut). */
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
          c.lantern = lerp(c.lantern, 1, dark);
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

    const cl = whisper(s);
    if (!cl.out) return;
    const gone = fadeOut(s);
    // Alice's lantern brightens as she speaks.
    const speak = smooth(M.whisper[0] - 0.04, M.whisper[0] + 0.03, s) * (1 - smooth(M.whisper[0] + 0.06, M.whisper[1], s));
    f.camps.alice.lantern = lerp(f.camps.alice.lantern, 1, speak);
    // One white light. Waiting at the junction it breathes a little.
    const wait = smooth(M.whisper[1], M.whisper[1] + 0.05, s);
    const breathe = 1 - 0.18 * wait * (0.5 + 0.5 * Math.sin(f.t * 2.4));
    const alpha = gone * breathe;
    f.lights.push({ path: ALICE_ROAD, l: cl.l, kind: "team", alpha });
  },
  draw(ctx, f) {
    const s = f.s;
    drawLamp(ctx, f, s);
    drawGhosts(ctx, f, s);
  },
};

/** The test-bench lamp over Carol's tent: a small shade on a cord and a tight, soft pool of light. */
function drawLamp(ctx: CanvasRenderingContext2D, f: Frame, s: number) {
  const { alpha, lift } = lamp(s);
  if (alpha <= 0.01) return;
  const c = CAMPS.carol;
  const p = f.project(c.x, c.y);
  if (!p) return;
  const phone = f.viewport.phone;
  const r = phone ? clamp(p.k * 0.24, 5.4, 6.2) : clamp(p.k * 0.3, 6.6, 7.6);
  const a = alpha * clamp(f.camps.carol.shown);
  // The lantern sits at the tent's door; the lamp hangs above the ridge pole.
  const cx = p.x - 0.25 * r;
  const cy = p.y + 0.2 * r;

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
  const hang = 4.6 * r + lift * 7 * r;
  const lx = cx;
  const ly = cy - hang;
  const w = 1.15 * r;
  const h = 0.75 * r;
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
 * The ghosts: dotted paths of where the claim could go next. Each grows out from the junction, wavers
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
  // In white: nothing here is the claim yet.
  for (const g of GHOSTS) {
    const t = f.t + g.seed;
    // How far it reaches: grows in, then wavers and never settles.
    const waver = 0.86 + 0.1 * Math.sin(t * 0.9) + 0.04 * Math.sin(t * 2.3 + 1.1);
    const end = g.path.total * g.reach * grow * waver;
    const a = look.alpha * gone * flicker(f.t, g.seed);
    strokePath(ctx, f, g.path, 0.25, end, ink("fg", 0.8 * a), phone ? 1.25 : 1.4, [2, 4.5]);
    drawLight(ctx, f, { path: g.path, l: end, kind: "team", alpha: 0.55 * gone * flicker(f.t * 1.3, g.seed + 0.5) });
  }
}
