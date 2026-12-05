/*
 * The rewind layer, the `rewind` beat. "It goes back and tries again."
 *
 * The same valley, seen from above, standing for any team (no names, no numbers). The road out of the seat
 * camp runs down to a marker stone (no number on it) and splits there. Everything before the stone is one
 * road, the trunk, drawn once: the same in both tries. Driven by the rollback progress f (Frame.fork: scroll,
 * or the reader's button, drag and keys):
 *
 * - Before the fork (stepIn's end to MOMENTS.rewind.fork[0]) the car backs out of the gate on the upper road
 *   to the seat camp, where the trunk starts.
 * - 0 .. AT_STONE: the car drives the trunk with its lamps on, and two of the team's own messages (white) go
 *   between the near camps: the run's history before the fork.
 * - AT_STONE .. branch0End: the car takes the left road (branch-0). The seat's next light leaves with a violet
 *   core (Rover writing as that agent) and reaches the two near camps, whose lanterns turn amber; an amber light
 *   goes on from one of them toward the bridge and dies at the ravine's edge. The far camp stays white and the
 *   bridge stays dark.
 * - branch0End .. replayEnd: rolled back. The car reverses to the stone with its lamps off, and the history
 *   plays again as outline-only rings on the same roads in the same order: recorded outputs fed back, no
 *   model called. branch-0 stays where it is, dims to a dashed line and keeps its tracks; the lanterns go
 *   white again.
 * - replayEnd .. 1: the right road (branch-1) draws on just ahead of the car as it drives it. The seat's light
 *   reaches the near camps again; this time the amber goes on over the bridge and the far camp warms.
 *
 * No words are drawn. The figure stays through the record beat (the car backs up its own tracks there) and
 * fades with it. Under reduced motion f snaps to its target: the rest (f = 1) and the rewound frame
 * (replayEnd) are stills.
 */

import { drawRoad, ink, strokePath } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById, FORK_PHASES, MOMENTS, RELEASED } from "../story";
import { at, BRIDGE_SPAN, CAMPS, nearest, PARK_ALICE, type Path, ROADS, route, spline, type Vec2 } from "../world";
import { controls } from "../store";
import { drawStone, drawTyres, gaugeAt, sample } from "./tracks";

const BEAT = beatById("rewind");
const RECORD_OUT = MOMENTS.record.out;
const B0 = FORK_PHASES.branch0End;
const B1 = FORK_PHASES.replayEnd;

/** f where the rover reaches the stone on its first drive, and where it stops on branch-1. */
const AT_STONE = 0.14;
const B1_STOP = 0.95;
/** How far along each branch the rover gets (share of its length). */
const REACH0 = 0.88;
const REACH1 = 0.96;
/** Rewound, the rover waits this far back up the trunk from the stone (ground units), so the stone stays in view. */
const BACK = 1.6;
const L0 = ROADS.branch0.total;
const L1 = ROADS.branch1.total;

/** On branch-1: the seat's light lands at the near camps (nearAt), and the amber has crossed the bridge (farAt). */
const NEAR1 = [B1 + 0.03, 0.74] as const;
const FAR1 = [0.75, 0.92] as const;

/**
 * What the reader's controls need (copy/RewindControls.tsx): the handle drives f between the stone (min:
 * rewound to the stone) and branch-1's end; the rollback progress per ground unit the rover moves along
 * branch-1; and where the change has reached the near camps and the far side of the team, for the value text.
 */
export const REWIND = {
  min: B1,
  max: 1,
  perUnit: (B1_STOP - B1) / (REACH1 * L1 + BACK),
  nearAt: NEAR1[1] + 0.01,
  farAt: FAR1[1] + 0.02,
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
    live = pos1 >= 0;
  }
  return {
    rover: { x: q.x, y: q.y, ang: q.ang, live, reverse },
    trunk,
    b0: { drawn: driven0, tracks: driven0, live: 1 - smooth(B0, B1, f) },
    b1: { drawn: f < B1 ? 0 : clamp(frac1 + 0.12), tracks: frac1, alpha: smooth(B1, B1 + 0.05, f) },
  };
}

/* ---------- the lights ---------- */

const TOWN = { bob: route("alice", "bob", "town")!, carol: route("alice", "carol", "town")! };
/** The near camps' amber on branch-0: from the camp toward the bridge, dying out at the ravine's edge. */
const TO_RAVINE: Path = (() => {
  const piece = ROADS.pod[1]!;
  const edge = nearest(piece, BRIDGE_SPAN[0][0], BRIDGE_SPAN[0][1]) - 0.35;
  return spline(sample(piece, 0, edge, 0.2));
})();
/** The same amber on branch-1, over the bridge to the far camp. */
const OVER_BRIDGE: Path = route("carol", "dave", "pod")!;

/**
 * The run's history before the fork: two of the team's own messages, played while the car drives the trunk
 * (`live`, in f) and again, as outline-only rings, while it reverses to the stone (`replay`): the same roads,
 * the same order, the same pace.
 */
/**
 * f where the second try's car, driving down from where it waited, passes the stone: until then it is on the
 * shared road, replayed, so its lamps stay off and the history plays again as outlines (`again`). The reader's
 * button and handle start every try from B1, so this is the replay they see.
 */
const STONE1 = B1 + ((B1_STOP - B1) * BACK) / (REACH1 * L1 + BACK);
const HISTORY: readonly {
  path: Path;
  live: readonly [number, number];
  replay: readonly [number, number];
  again: readonly [number, number];
}[] = [
  { path: route("alice", "carol", "town")!, live: [0.0, 0.1], replay: [B0 + 0.01, B0 + 0.12], again: [B1, lerp(B1, STONE1, 0.75)] },
  { path: route("bob", "carol", "pod")!, live: [0.05, 0.14], replay: [B0 + 0.08, B0 + 0.2], again: [lerp(B1, STONE1, 0.3), STONE1] },
];

/** A light's alpha along its trip: in and out at its ends, gone before it starts and after it lands. */
const trip = (u: number) => (u <= 0 || u >= 1 ? 0 : smooth(0, 0.06, u) * (1 - smooth(0.92, 1, u)));

/** stepIn parks the car at the seat camp facing down (stepIn.ts PARKED): the trunk drive turns from there. */
const LEAD_END_ANG = -Math.PI / 2;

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

/** 0..1 the fork comes in as the step-in's marks go. */
const inAt = (s: number) => smooth(BEAT.from - 0.06, BEAT.from + 0.3, s);
/** The figure stays through the record beat and goes as the camera starts to lift. */
export const FORK_OUT = [RECORD_OUT[0], RECORD_OUT[1]] as const;
/** The lanterns keep the colours the run left them through the record, and go white with the figure. */
const TINT_OUT = [RECORD_OUT[0], RECORD_OUT[1]] as const;
const FORK_FROM = MOMENTS.rewind.fork[0];

/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export const rewindLayer: Layer = {
  id: "rewind",
  span: [BEAT.from - 0.06, FORK_OUT[1]],
  update(f) {
    const s = f.s;
    const k = inAt(s) * (1 - smooth(TINT_OUT[0], TINT_OUT[1], s));
    if (k <= 0) return;
    const inBeat = s < BEAT.to;
    // Past the beat scroll's f is 1; when the reader had taken the run elsewhere, the stage eases f back to
    // it after the beat, and the rover drives there along its road (the tracks layer waits until it is home).
    const fv = f.fork;
    const st = stateAt(fv);

    if (s >= BEAT.from && (inBeat || fv < RELEASED)) {
      const r = f.rover;
      r.path = null;
      r.l = 0;
      r.lift = 0;
      r.alpha = 1;
      r.beam = 0.6;
      if (s < FORK_FROM && fv <= 0) {
        // stepIn has already brought the car home to the seat camp, facing down: it waits there, so the
        // hand-over between the two layers is the same pose and the car never jumps.
        r.x = PARK_ALICE[0];
        r.y = PARK_ALICE[1];
        r.ang = LEAD_END_ANG;
        r.live = true;
        r.reverse = false;
      } else {
        // From the way-in's heading onto the trunk's, over the first stretch of the drive.
        const settle = smooth(0, AT_STONE * 0.7, fv);
        r.x = st.rover.x;
        r.y = st.rover.y;
        r.ang = LEAD_END_ANG + turn(LEAD_END_ANG, st.rover.ang) * settle;
        r.live = st.rover.live;
        r.reverse = st.rover.reverse;
      }
    }

    const c = f.camps;
    // The seat: Rover writes as this agent, so its lantern keeps the thin violet rim.
    c.alice.rim = Math.max(c.alice.rim, k);

    // branch-0: the near camps take it up; rolled back, their lanterns go white again.
    const near0 = smooth(0.26, 0.3, fv) * (1 - smooth(B0 + 0.03, B1 - 0.03, fv));
    // branch-1: the near camps again, then over the bridge to the far camp.
    const near1 = smooth(NEAR1[1] - 0.04, NEAR1[1], fv);
    const far1 = smooth(FAR1[1] - 0.03, FAR1[1] + 0.02, fv);
    const near = Math.max(near0, near1);
    for (const id of ["bob", "carol"] as const) {
      c[id].tone = "amber";
      c[id].toneMix = near * k;
    }
    c.dave.tone = "amber";
    c.dave.toneMix = far1 * k;
    // A lantern that took it up burns a little brighter, so its amber reads from above.
    for (const id of ["bob", "carol", "dave"] as const) c[id].lantern = lerp(c[id].lantern, 1, c[id].toneMix);
    f.warmth.bob = Math.max(f.warmth.bob, 0.6 * near * k);
    f.warmth.carol = Math.max(f.warmth.carol, 0.6 * near * k);
    f.warmth.dave = Math.max(f.warmth.dave, 0.9 * far1 * k);
    // Each time the change reaches a camp, the ground ripples there: the near camps on both tries, and on the
    // second the far camp, which the first never reached.
    const landings: readonly [number, "carol" | "dave"][] = [
      [0.28, "carol"],
      [NEAR1[1], "carol"],
      [FAR1[1], "dave"],
    ];
    for (const [t, id] of landings) {
      const u = ramp(t - 0.005, t + 0.09, fv);
      if (u <= 0 || u >= 1) continue;
      const camp = CAMPS[id];
      f.ripple = { x: camp.x, y: camp.y, radius: 0.3 + 3.6 * u, strength: 0.9 * (1 - u) * k };
    }
    // The bridge stays dark until the amber crosses it on branch-1.
    const crossing = ramp(FAR1[0], FAR1[1], fv);
    f.roads.bridge *= lerp(1, lerp(0.25, 1, smooth(0.3, 0.5, crossing)), k);

    if (!inBeat || s < FORK_FROM) return;
    const push = (path: Path, u: number, kind: "team" | "asAgent" | "takenUp" | "replay", a = 1) => {
      const al = trip(u) * k * a;
      if (al > 0.005) f.lights.push({ path, l: path.total * u, kind, alpha: al });
    };
    // The history, live and then replayed.
    for (const h of HISTORY) {
      push(h.path, ramp(h.live[0], h.live[1], fv), "team");
      push(h.path, ramp(h.replay[0], h.replay[1], fv), "replay");
      push(h.path, ramp(h.again[0], h.again[1], fv), "replay");
    }
    // branch-0: the seat's light to both near camps, then amber toward the bridge that never crosses.
    const u0 = ramp(AT_STONE + 0.01, 0.28, fv);
    push(TOWN.bob, u0, "asAgent");
    push(TOWN.carol, u0, "asAgent");
    const dying = ramp(0.27, 0.35, fv);
    push(TO_RAVINE, dying, "takenUp", 1 - smooth(0.55, 0.92, dying));
    // branch-1: the seat's light again, then amber all the way over the bridge.
    const u1 = ramp(NEAR1[0], NEAR1[1], fv);
    push(TOWN.bob, u1, "asAgent");
    push(TOWN.carol, u1, "asAgent");
    push(OVER_BRIDGE, ramp(FAR1[0], FAR1[1], fv), "takenUp");
  },
  draw(ctx, f) {
    const k = inAt(f.s) * (1 - smooth(FORK_OUT[0], FORK_OUT[1], f.s));
    drawFork(ctx, f, f.fork, k);
    if (f.s >= BEAT.to || f.s < FORK_FROM) return;
    // At rest, until the reader first takes the run, a slow violet breath round the car: it can be taken back.
    const still = smooth(MOMENTS.rewind.fork[1], MOMENTS.rewind.fork[1] + 0.04, f.s) * (1 - smooth(BEAT.to - 0.1, BEAT.to - 0.05, f.s));
    if (!f.reduced && controls.forkTarget === null && still > 0.01 && f.fork > 0.97) {
      const p = f.project(f.rover.x, f.rover.y, 0.12);
      if (p) {
        const u = (f.t % 1.8) / 1.8;
        const rad = (f.viewport.phone ? 16 : 20) + u * 14;
        ctx.strokeStyle = ink("violet", 0.55 * (1 - u) * still);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // A replayed light keeps an outline of a tail behind its ring (draw.ts gives replays none): two hairlines,
    // so it reads as the same message traced again, never as a live one.
    for (const h of HISTORY) {
      const u1 = ramp(h.replay[0], h.replay[1], f.fork);
      const u = u1 > 0 && u1 < 1 ? u1 : ramp(h.again[0], h.again[1], f.fork);
      const a = trip(u) * k;
      if (a <= 0.01) continue;
      const l = h.path.total * u;
      strokePath(ctx, f, h.path, Math.max(0, l - 1.1), Math.max(0, l - 0.12), ink("fg", 0.32 * a), 3.2);
      strokePath(ctx, f, h.path, Math.max(0, l - 1.1), Math.max(0, l - 0.12), ink("bg", a), 1.6);
    }
  },
};
