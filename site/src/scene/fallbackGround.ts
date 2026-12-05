/*
 * The map without WebGL. When the stage cannot get a WebGL context, the overlay draws the same contour
 * lines the shader would: the shader's hash, noise, fbm and ground (src/scene/worldShader.ts) ported to
 * JS with the same constants, sampled once on a grid and traced into ground-space polylines with
 * marching squares. Each frame looking down onto the map projects and strokes them; sky views draw
 * nothing (the stage's CSS gradient shows). Warmth and the rumour's front have no fallback: the tallies
 * and the filled camps carry those facts.
 *
 * Pattern reference: 21st.dev "Topographic Lines" by infiniterraetincelle, id 47562,
 * https://21st.dev/@infiniterraetincelle/components/topographic-lines, to fetch and adapt when the
 * quota allows. The code here is written from scratch.
 */
import { ink } from "./draw";
import type { Frame } from "./frame";
import { RAVINE, RAVINE_WIDTH } from "./world";

const f32 = Math.fround;
const fract = (x: number) => f32(x - Math.floor(x));

/**
 * The shader's hash, in 32-bit float steps like the GPU's highp: it multiplies coordinates into the
 * thousands and keeps the fraction, so a 64-bit result would be a different (equally random) terrain.
 */
function hash(x: number, y: number) {
  let px = fract(f32(f32(x) * f32(123.34)));
  let py = fract(f32(f32(y) * f32(456.21)));
  const d = f32(f32(px * f32(px + f32(45.32))) + f32(py * f32(py + f32(45.32))));
  px = f32(px + d);
  py = f32(py + d);
  return fract(f32(px * py));
}

function noise(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a + (d - c - b + a) * ux) * uy;
}

function fbm(x: number, y: number) {
  let v = 0;
  let a = 0.5;
  for (let i = 0; i < 5; i++) {
    v += a * noise(x, y);
    // GLSL mat2(1.6,1.2,-1.2,1.6) * p (column-major)
    const nx = f32(f32(1.6) * x - f32(1.2) * y);
    const ny = f32(f32(1.2) * x + f32(1.6) * y);
    x = nx;
    y = ny;
    a *= 0.5;
  }
  return v;
}

/** Distance from (x, y) to the ravine's centre line (worldShader.ts ravine). */
function ravine(x: number, y: number) {
  let d = Infinity;
  for (let i = 1; i < RAVINE.length; i++) {
    const [ax, ay] = RAVINE[i - 1]!;
    const [bx, by] = RAVINE[i]!;
    const px = x - ax;
    const py = y - ay;
    const dx = bx - ax;
    const dy = by - ay;
    const h = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
    d = Math.min(d, Math.hypot(px - dx * h, py - dy * h));
  }
  return d;
}

/** The shader's ground height at (x, y): the fbm, a broad basin under the camps and the ravine's trough. */
export function ground(x: number, y: number) {
  const h = fbm(f32(f32(x * f32(0.075)) + f32(3.1)), f32(f32(y * f32(0.075)) + f32(7.7)));
  const bx = x / 10;
  const by = (y - 7) / 9;
  const basin = Math.exp(-(bx * bx + by * by));
  const rv = ravine(x, y) / RAVINE_WIDTH;
  return h - 0.16 * basin - 0.3 * Math.exp(-rv * rv);
}

/** The shader draws a line wherever ground * 26 crosses a whole number; every fifth is heavier. */
const SCALE = 26;
const GRID = { nx: 200, ny: 140, x0: -22, x1: 22, y0: -10, y1: 30 } as const;
const MAX_LEVELS = 14;

type Contour = { major: boolean; lines: Float32Array[] };

let contours: Contour[] | null = null;

/** Marching squares over the grid at each level; segments are chained into polylines. */
function trace(): Contour[] {
  const { nx, ny, x0, x1, y0, y1 } = GRID;
  const dx = (x1 - x0) / (nx - 1);
  const dy = (y1 - y0) / (ny - 1);
  const v = new Float32Array(nx * ny);
  let lo = Infinity;
  let hi = -Infinity;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const n = ground(x0 + i * dx, y0 + j * dy) * SCALE;
      v[j * nx + i] = n;
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
  }
  // The whole-number levels inside the range, at most MAX_LEVELS of them around the middle.
  const levels: number[] = [];
  for (let n = Math.ceil(lo); n <= Math.floor(hi); n++) levels.push(n);
  while (levels.length > MAX_LEVELS) (levels.length % 2 ? levels.shift() : levels.pop());

  const out: Contour[] = [];
  for (const level of levels) {
    // Edge crossings keyed by edge id, so the two cells sharing an edge share the point.
    const point = (a: number, b: number, ax: number, ay: number, bx: number, by: number): [number, number] => {
      const t = (level - a) / (b - a || 1e-6);
      return [x0 + (ax + (bx - ax) * t) * dx, y0 + (ay + (by - ay) * t) * dy];
    };
    const next = new Map<string, string[]>();
    const pts = new Map<string, [number, number]>();
    const link = (k1: string, p1: [number, number], k2: string, p2: [number, number]) => {
      pts.set(k1, p1);
      pts.set(k2, p2);
      (next.get(k1) ?? next.set(k1, []).get(k1)!).push(k2);
      (next.get(k2) ?? next.set(k2, []).get(k2)!).push(k1);
    };
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = v[j * nx + i]!;
        const b = v[j * nx + i + 1]!;
        const c = v[(j + 1) * nx + i + 1]!;
        const d = v[(j + 1) * nx + i]!;
        const code = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
        if (code === 0 || code === 15) continue;
        // Edges: bottom (a-b), right (b-c), top (d-c), left (a-d).
        const E = {
          b: [`h${i},${j}`, () => point(a, b, i, j, i + 1, j)] as const,
          r: [`v${i + 1},${j}`, () => point(b, c, i + 1, j, i + 1, j + 1)] as const,
          t: [`h${i},${j + 1}`, () => point(d, c, i, j + 1, i + 1, j + 1)] as const,
          l: [`v${i},${j}`, () => point(a, d, i, j, i, j + 1)] as const,
        };
        const seg = (e1: keyof typeof E, e2: keyof typeof E) => link(E[e1][0], E[e1][1](), E[e2][0], E[e2][1]());
        const mid = (a + b + c + d) / 4 > level;
        switch (code) {
          case 1: case 14: seg("l", "b"); break;
          case 2: case 13: seg("b", "r"); break;
          case 3: case 12: seg("l", "r"); break;
          case 4: case 11: seg("r", "t"); break;
          case 6: case 9: seg("b", "t"); break;
          case 7: case 8: seg("l", "t"); break;
          case 5: if (mid) { seg("l", "t"); seg("b", "r"); } else { seg("l", "b"); seg("r", "t"); } break;
          case 10: if (mid) { seg("l", "b"); seg("r", "t"); } else { seg("l", "t"); seg("b", "r"); } break;
        }
      }
    }
    // Chain: start from open ends first (degree 1), then whatever loops remain.
    const seen = new Set<string>();
    const lines: Float32Array[] = [];
    const walk = (start: string) => {
      const line: number[] = [];
      let prev = "";
      let cur: string | undefined = start;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const p = pts.get(cur)!;
        line.push(p[0], p[1]);
        const n: string[] = next.get(cur) ?? [];
        const to: string | undefined = n.find((k) => k !== prev && !seen.has(k));
        prev = cur;
        cur = to;
      }
      // Close a loop back onto its start.
      if (cur === undefined && (next.get(prev) ?? []).includes(start) && line.length > 4) {
        const p = pts.get(start)!;
        line.push(p[0], p[1]);
      }
      if (line.length >= 4) lines.push(Float32Array.from(line));
    };
    for (const [k, n] of next) if (n.length === 1 && !seen.has(k)) walk(k);
    for (const k of next.keys()) if (!seen.has(k)) walk(k);
    out.push({ major: Math.abs(level % 5) < 0.5, lines });
  }
  return out;
}

/** Traces the contours once; later calls are free. */
export function prepareFallbackGround() {
  contours ??= trace();
}

/**
 * Strokes the contour map onto the overlay when the camera looks down onto the map (pitch above 1),
 * before any layer draws. The shader's ink: fg at 12% in 0.75 px, every fifth line at 18% in 1 px, and
 * nearly silent (10%) under the copy column.
 */
export function drawFallbackGround(ctx: CanvasRenderingContext2D, f: Frame) {
  if (f.cam.pitch <= 1.0) return;
  prepareFallbackGround();
  // The study's plain quiets the lines as the shader does, and the ending's fade takes them with the ground.
  const fadeIn =
    Math.min(1, (f.cam.pitch - 1.0) / 0.3) * (0.6 + 0.4 * f.land) * f.groundIn * (1 - f.fade) * (1 - 0.82 * f.plain);
  if (fadeIn <= 0.001) return;
  const minor = new Path2D();
  const major = new Path2D();
  for (const c of contours!) {
    const path = c.major ? major : minor;
    for (const line of c.lines) {
      let pen = false;
      for (let i = 0; i < line.length; i += 2) {
        const p = f.project(line[i]!, line[i + 1]!);
        if (!p) {
          pen = false;
          continue;
        }
        if (pen) path.lineTo(p.x, p.y);
        else path.moveTo(p.x, p.y);
        pen = true;
      }
    }
  }
  const q = f.viewport.quiet;
  const stroke = (k: number) => {
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = ink("fg", 0.12 * k * fadeIn);
    ctx.stroke(minor);
    ctx.lineWidth = 1;
    ctx.strokeStyle = ink("fg", 0.18 * k * fadeIn);
    ctx.stroke(major);
  };
  ctx.save();
  if (q.w > 0 && q.h > 0) {
    // Outside the column at full strength (even-odd clip: the viewport minus the column), inside at 10%.
    const outside = new Path2D();
    outside.rect(0, 0, f.viewport.width, f.viewport.height);
    outside.rect(q.x, q.y, q.w, q.h);
    ctx.clip(outside, "evenodd");
    stroke(1);
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.rect(q.x, q.y, q.w, q.h);
    ctx.clip();
    stroke(0.1);
  } else stroke(1);
  ctx.restore();
}
