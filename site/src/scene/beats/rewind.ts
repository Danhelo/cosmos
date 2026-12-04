/*
 * The rewind layer (unit D). "Then rewind and say it another way."
 *
 * It follows the spread: the same valley, seen from above, and one run. The road out of Alice's camp runs
 * down to a marker stone (no number on it) and splits there. Everything before the stone is one road,
 * drawn once: the same in both tries. Driven by the rollback progress f (Frame.fork: scroll, or the
 * reader's button, drag and keys):
 *
 * - 0 .. branch0End: the rover drives the trunk and takes the left road (branch-0, a ticket number). As it
 *   passes the stone, Alice's next light leaves her camp, amber with a violet core (Rover wrote it as Alice),
 *   and reaches Bob and Carol, whose lanterns turn amber. The bridge to Dave stays dark.
 * - branch0End .. replayEnd: rolled back. The rover reverses slowly to the stone with its lamps off (the replay
 *   makes no model calls); the left road stays where it is and dims to a dashed line, its tracks stopping at
 *   its end, and the lanterns go white again.
 * - replayEnd .. 1: the right road (branch-1, a direct order from the head of security) draws on ahead of the
 *   rover as it drives it. Alice's light reaches Carol; then amber shows mid-road on the lower road, with no
 *   camp shown sending it, crosses the bridge, and Dave's lantern turns amber. Bob is grey on this road,
 *   neither white nor amber: the record says nothing about him there.
 *
 * No words are drawn: the copy names both framings. The figure stays through the tracks beat (the rover
 * drives back up its own tracks there) and fades as the camera leaves for the ways.
 * Under reduced motion f snaps to its target: the rest (f = 1) and the rewound frame (replayEnd) are stills.
 */
import { fork } from "@/lib/facts";

import { drawRoad, ink } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById, FORK_PHASES } from "../story";
import { at, type Path, ROADS, route, spline, type Vec2 } from "../world";
import { drawStone, drawTyres, gaugeAt, sample } from "./tracks";

const BEAT = beatById("rewind");
const TRACKS_BEAT = beatById("tracks");
const B0 = FORK_PHASES.branch0End;
const B1 = FORK_PHASES.replayEnd;

/** f where the rover reaches the stone on its first drive, and where it stops on branch-1. */
const AT_STONE = 0.12;
const B1_STOP = 0.95;
/** How far along each branch the rover gets (share of its length). */
const REACH0 = 0.88;
const REACH1 = 0.86;
/** Rewound, the rover waits this far back up the trunk from the stone (ground units), so the stone stays in view. */
const BACK = 0.95;
const L0 = ROADS.branch0.total;
const L1 = ROADS.branch1.total;

/**
 * What the reader's controls need (copy/RewindControls.tsx): the handle drives f between the stone (min:
 * rewound to 17, both futures folded) and branch-1's end; the rollback progress per ground unit the rover
 * moves along branch-1; and where the claim lands on branch-1, for the handle's value text.
 */
export const REWIND = {
  min: B1,
  max: 1,
  perUnit: (B1_STOP - B1) / (REACH1 * L1 + BACK),
  reachedFirst: 0.79,
  reachedAll: 0.95,
} as const;

/* ---------- the two branches ---------- */

const N = 90;
const sampleBranch = (path: Path): Vec2[] =>
  Array.from({ length: N + 1 }, (_, i) => {
    const q = at(path, (path.total * i) / N);
    return [q.x, q.y] as const;
  });
const SHAPES = { b0: sampleBranch(ROADS.branch0), b1: sampleBranch(ROADS.branch1) };
const MEDIAN: Vec2[] = SHAPES.b0.map((p, i) => [(p[0] + SHAPES.b1[i]![0]) / 2, (p[1] + SHAPES.b1[i]![1]) / 2]);
type Branch = keyof typeof SHAPES;

/** A branch's point i, folded toward the line between both (w 0) or in its own shape (w 1). */
const pt = (b: Branch, i: number, w: number): Vec2 => {
  const p = SHAPES[b][i]!;
  const m = MEDIAN[i]!;
  return [lerp(m[0], p[0], w), lerp(m[1], p[1], w)];
};

/** The branch from the stone to share `frac` of its length, in its shape at w. */
function branchPts(b: Branch, w: number, frac: number): Vec2[] {
  const t = clamp(frac) * N;
  const whole = Math.floor(t);
  const out: Vec2[] = [];
  for (let i = 0; i <= whole; i++) out.push(pt(b, i, w));
  if (whole < N && t > whole) {
    const a = pt(b, whole, w);
    const c = pt(b, whole + 1, w);
    const u = t - whole;
    out.push([lerp(a[0], c[0], u), lerp(a[1], c[1], u)]);
  }
  return out;
}

/** A point on the branch at share `frac` of its length, with its heading. */
function branchAt(b: Branch, w: number, frac: number) {
  const t = clamp(frac) * N;
  const i = Math.min(N - 1, Math.floor(t));
  const a = pt(b, i, w);
  const c = pt(b, i + 1, w);
  const u = t - i;
  return { x: lerp(a[0], c[0], u), y: lerp(a[1], c[1], u), ang: Math.atan2(c[1] - a[1], c[0] - a[0]) };
}

/* ---------- the run, as a function of f ---------- */

type State = {
  /** The rover: where, heading, lamps, reversing. */
  rover: { x: number; y: number; ang: number; live: boolean; reverse: boolean };
  /** How much of the trunk the rover has driven (its tracks). */
  trunk: number;
  /** branch-0: share drawn, the share its tracks reach, and how live it looks (bright, or dimmed and dashed). */
  b0: { drawn: number; tracks: number; live: number };
  /** branch-1: share drawn (a little ahead of the rover), the share its tracks reach, and its alpha. */
  b1: { drawn: number; tracks: number; alpha: number };
};

function stateAt(f: number): State {
  const trunk = ramp(0, AT_STONE, f);
  // Ground units along the road from the stone: on a branch when positive, back up the trunk when negative.
  let pos0: number;
  if (f <= B0) pos0 = REACH0 * L0 * ramp(AT_STONE, B0, f);
  else if (f < B1) pos0 = (REACH0 * L0 + BACK) * (1 - smooth(B0, B1, f)) - BACK;
  else pos0 = -BACK;
  const pos1 = f < B1 ? -BACK : lerp(-BACK, REACH1 * L1, ramp(B1, B1_STOP, f));
  const frac0 = Math.max(0, pos0) / L0;
  const frac1 = Math.max(0, pos1) / L1;
  // How far branch-0 was driven before the rollback: its road and tracks stay that long once it is done.
  const driven0 = f <= B0 ? frac0 : REACH0;

  const onTrunk = (l: number) => at(ROADS.trunk, l);
  let q: { x: number; y: number; ang: number };
  let live = true;
  let reverse = false;
  if (f < AT_STONE) q = onTrunk(ROADS.trunk.total * trunk);
  else if (f < B1) {
    q = pos0 >= 0 ? branchAt("b0", 1, frac0) : onTrunk(ROADS.trunk.total + pos0);
    live = f <= B0;
    reverse = f > B0;
  } else {
    q = pos1 >= 0 ? branchAt("b1", 1, frac1) : onTrunk(ROADS.trunk.total + pos1);
    live = f > B1 + 0.01;
  }
  return {
    rover: { x: q.x, y: q.y, ang: q.ang, live, reverse },
    trunk,
    b0: { drawn: driven0, tracks: driven0, live: 1 - smooth(B0, B1, f) },
    b1: { drawn: f < B1 ? 0 : clamp(frac1 + 0.12), tracks: frac1, alpha: smooth(B1, B1 + 0.05, f) },
  };
}

/* ---------- the claim's lights ---------- */

const TOWN = { bob: route("alice", "bob", "town")!, carol: route("alice", "carol", "town")! };
/** The amber on the lower road on branch-1: from the middle of the Carol-to-bridge piece, over the bridge, to Dave. */
const LOWER: Path = (() => {
  const piece = ROADS.pod[1]!;
  const pts: Vec2[] = [];
  for (let l = piece.total * 0.5; l < piece.total; l += 0.2) {
    const q = at(piece, l);
    pts.push([q.x, q.y]);
  }
  const last = ROADS.pod[2]!;
  for (let i = 0; i < last.p.length; i += 4) pts.push(last.p[i]!);
  pts.push(last.p[last.p.length - 1]!);
  return spline(pts);
})();

/** A light's alpha along its trip: in and out at its ends, gone before it starts and after it lands. */
const trip = (u: number) => (u <= 0 || u >= 1 ? 0 : smooth(0, 0.06, u) * (1 - smooth(0.92, 1, u)));

/* ---------- drawing ---------- */

function strokePts(ctx: CanvasRenderingContext2D, f: Frame, pts: readonly Vec2[], style: string, width: number, dash?: number[]) {
  if (pts.length < 2) return;
  ctx.beginPath();
  let pen = false;
  for (const [x, y] of pts) {
    const p = f.project(x, y);
    if (!p) {
      pen = false;
      continue;
    }
    if (!pen) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
    pen = true;
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(dash ?? []);
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * The fork as drawn at rollback progress `fv`: the trunk, both branches, their tracks and the stone, at
 * `alpha` (the stone at `stone`).
 */
export function drawFork(ctx: CanvasRenderingContext2D, f: Frame, fv: number, alpha: number, stone = alpha) {
  if (alpha <= 0.01) return;
  const st = stateAt(fv);
  const gauge = gaugeAt(f, st.rover.x, st.rover.y);

  // Before the stone: one road, drawn once, the same in both tries; and the tracks the rover left on it.
  drawRoad(ctx, f, ROADS.trunk, 1, alpha);
  const trunkEnd = st.trunk >= 1 ? ROADS.trunk.total : Math.max(0, ROADS.trunk.total * st.trunk - 0.12);
  drawTyres(ctx, f, sample(ROADS.trunk, 0, trunkEnd), gauge, 0.7 * alpha);

  // branch-0: bright while it is the live road, dimmed and dashed once rolled back; its old tracks stop at its end.
  const p0 = branchPts("b0", 1, st.b0.drawn);
  const live = st.b0.live;
  if (live > 0.01) strokePts(ctx, f, p0, ink("fg", 0.55 * live * alpha), 1.4);
  if (live < 0.99) strokePts(ctx, f, p0, ink("fg", 0.3 * (1 - live) * alpha), 1.1, [3, 4]);
  const t0 = branchPts("b0", 1, Math.max(0, st.b0.tracks - (live > 0.5 ? 0.02 : 0)));
  drawTyres(ctx, f, t0, gauge, lerp(0.45, 0.8, live) * alpha);

  // branch-1: bright, the road the run took, drawn on just ahead of the rover.
  const a1 = st.b1.alpha * alpha;
  if (a1 > 0.01) {
    strokePts(ctx, f, branchPts("b1", 1, st.b1.drawn), ink("fg", 0.6 * a1), 1.4);
    drawTyres(ctx, f, branchPts("b1", 1, Math.max(0, st.b1.tracks - 0.02)), gauge, 0.8 * a1);
  }

  drawStone(ctx, f, stone);
}

/** The rover's pose at rollback progress f (the tracks beat starts from where the rewind leaves it). */
export function forkRover(fv: number) {
  return stateAt(fv).rover;
}

/** 0..1 the fork comes in as the spread's marks go. */
const inAt = (s: number) => smooth(BEAT.from - 0.06, BEAT.from + 0.3, s);
/** The figure stays through the tracks beat and goes as the camera leaves for the ways. */
export const FORK_OUT = [TRACKS_BEAT.to - 0.08, TRACKS_BEAT.to + 0.3] as const;
/** The lanterns keep the colours this run left them through the tracks, and go white before the ways. */
const TINT_OUT = [TRACKS_BEAT.to - 0.4, TRACKS_BEAT.to - 0.05] as const;

/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
/** The heading the base layer parks the rover with beside Alice. */
const PARKED = -Math.PI / 2;

export const rewindLayer: Layer = {
  id: "rewind",
  span: [BEAT.from - 0.06, FORK_OUT[1]],
  update(f) {
    const s = f.s;
    const k = inAt(s) * (1 - smooth(TINT_OUT[0], TINT_OUT[1], s));
    if (k <= 0) return;
    const inBeat = s < BEAT.to;
    // Past the beat the run stands where it ended (scroll's f is 1 there; the reader's control is let go).
    const fv = inBeat ? f.fork : 1;
    const st = stateAt(fv);

    if (inBeat && s >= BEAT.from) {
      const r = f.rover;
      // From the parked heading onto the trunk's, over the first stretch of the drive.
      const settle = smooth(0, AT_STONE * 0.7, fv);
      r.path = null;
      r.l = 0;
      r.x = st.rover.x;
      r.y = st.rover.y;
      r.ang = PARKED + turn(PARKED, st.rover.ang) * settle;
      r.lift = 0;
      r.alpha = 1;
      r.live = st.rover.live;
      r.reverse = st.rover.reverse;
      r.beam = 0.6;
    }

    const c = f.camps;
    c.alice.rim = Math.max(c.alice.rim, k);

    // branch-0: Rover's words as Alice reach Bob and Carol; rolled back, the lanterns go white again.
    const a0 = smooth(0.29, 0.33, fv) * (1 - smooth(B0 + 0.03, B1 - 0.03, fv));
    // branch-1: Carol, then over the bridge to Dave; Bob grey (the record says nothing about him there).
    const c1 = smooth(0.76, REWIND.reachedFirst, fv);
    const d1 = smooth(0.91, REWIND.reachedAll, fv);
    const g1 = smooth(0.64, 0.74, fv);
    if (fv < B1) {
      c.bob.tone = "amber";
      c.bob.toneMix = a0 * k;
    } else {
      c.bob.tone = "grey";
      c.bob.toneMix = g1 * k;
    }
    c.carol.tone = "amber";
    c.carol.toneMix = Math.max(a0, c1) * k;
    c.dave.tone = "amber";
    c.dave.toneMix = d1 * k;
    // A lantern that took the claim burns a little brighter, so its amber reads from above.
    for (const id of ["bob", "carol", "dave"] as const) {
      if (c[id].tone === "amber") c[id].lantern = lerp(c[id].lantern, 1, c[id].toneMix);
    }
    f.warmth.bob = Math.max(f.warmth.bob, 0.6 * a0 * k);
    f.warmth.carol = Math.max(f.warmth.carol, 0.6 * Math.max(a0, c1) * k);
    f.warmth.dave = Math.max(f.warmth.dave, 0.6 * d1 * k);
    // One stone for this one run beside each camp it is about: filled where the claim was believed, hollow
    // where it is known not to have reached (Dave on branch-0, facts.ts missed). Bob has none on branch-1.
    const b0 = fork.branches[0];
    const b1 = fork.branches[1];
    for (const id of ["bob", "carol", "dave"] as const) {
      let shown = 0;
      let filled = 0;
      if (fv < B1) {
        if ((b0.reached as readonly string[]).includes(id)) [shown, filled] = [a0, 1];
        else if ((b0.missed as readonly string[]).includes(id)) [shown, filled] = [a0, 0];
      } else if ((b1.reached as readonly string[]).includes(id)) {
        shown = id === "dave" ? d1 : c1;
        filled = 1;
      }
      // They belong to this beat: gone before the tracks.
      shown *= k * (1 - smooth(BEAT.to - 0.14, BEAT.to + 0.02, s));
      if (shown > 0.001) c[id].stones = { shown, total: 1, filled, hollow: filled === 0 };
    }
    // The bridge stays dark until the claim crosses it on branch-1.
    f.roads.bridge *= lerp(1, lerp(0.25, 1, smooth(0.8, 0.85, fv)), k);

    if (!inBeat) return;
    const u0 = ramp(AT_STONE + 0.02, 0.31, fv);
    for (const path of [TOWN.bob, TOWN.carol]) {
      const a = trip(u0) * k;
      if (a > 0) f.lights.push({ path, l: path.total * u0, kind: "claimByRover", alpha: a });
    }
    const u1 = ramp(B1 + 0.05, 0.78, fv);
    if (trip(u1) > 0) f.lights.push({ path: TOWN.carol, l: TOWN.carol.total * u1, kind: "claimByRover", alpha: trip(u1) * k });
    const u2 = ramp(0.8, 0.93, fv);
    if (trip(u2) > 0) f.lights.push({ path: LOWER, l: LOWER.total * u2, kind: "claim", alpha: trip(u2) * k });
  },
  draw(ctx, f) {
    const k = inAt(f.s) * (1 - smooth(FORK_OUT[0], FORK_OUT[1], f.s));
    drawFork(ctx, f, f.s < BEAT.to ? f.fork : 1, k);
  },
};
