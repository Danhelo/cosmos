/*
 * Unit "fork": the record and fork beats, one Level 1 run (facts.ts `fork`, `records`).
 *
 * f (Frame.fork, 0..1) is the run's progress, by FORK_PHASES:
 * - 0 .. B0, live: up the trunk (the shared history) past revision 17 and down branch-0 to its end.
 *   In the record beat the rover stops partway up the trunk and tries a turn it is refused: the rejected
 *   attempt, which leaves no road and no mark (`attempt`, at REJECTED_AT).
 * - B0 .. B1, the rollback: branch-0 stays where it ended, its rover greyed to an outline there, which
 *   gives way to a small end tick once branch-1 is under way. A new run starts from Alice's camp with its lights off and re-runs the trunk up to 17 on a dotted
 *   line (the replay makes no model calls), as the cosmos chart draws it.
 * - B1 .. 1, live on branch-1, drawn only as the rover drives it. The rover reaches Carol, then the
 *   claim crosses pod to Dave (facts.ts fork: branch-1 reached Carol and Dave).
 *
 * Scroll drives f through `forkScroll`: branch-0, a short park at its end (the reader may roll back
 * there), then the rollback over most of a viewport, the replay given four tenths of it. The fork beat
 * rests on the finished fork, held for 0.3 before its copy fades, so the fork and its sentence are seen
 * together; the button there shows branch-0 again. Reduced motion holds that same still.
 *
 * Lettering: the revision 17 milepost (violet, the auditor's hand) once the rover reaches it, and one
 * label per road, its framing, in serif italic along the calmest stretch that clears everything else.
 * The rejected record has no place on the map: the source gives it no branch, so it lives in the ledger.
 *
 * The span runs past the fork beat to where the land has gone (s 8.0), so the trails fade with the
 * ground as the camera tilts up instead of vanishing at the beat's edge. The sky layer takes the
 * rover's pose from s 7.2.
 */
import { branchOf, fork, team } from "@/lib/facts";

import { drawRover, FONT, ink, strokePath } from "../draw";
import type { Frame, Layer, RoverPose } from "../frame";
import { clamp, lerp, ramp, smooth } from "../math";
import { beatById, FORK_PHASES } from "../story";
import { at, CAMP_ORDER, CAMPS, FORK_POINT, type Path, REACH, ROADS, SEAT_L1 } from "../world";
import { LINKS } from "./rumour";

const record = beatById("record");
const forkBeat = beatById("fork");

const { trunk, branch0, branch1 } = ROADS;
/** Trunk and branch-0 together: the length the first live phase drives. */
const LIVE0 = trunk.total + branch0.total;
const B0 = FORK_PHASES.branch0End;
const B1 = FORK_PHASES.replayEnd;
/** The rover reaches Carol at the end of branch-1 here; then the claim crosses pod to Dave. */
export const B1_DRIVE = 0.85;
export const POD_END = 0.985;
/** Share of the replay spent handing over: the old rover greys out, the new one appears at Alice. */
const HANDOFF = 0.14;
/** Where the record beat's rover stops on the trunk (its rejected attempt), as a share of the trunk. */
const STOP = 0.8;
export const F_STOP = (B0 * trunk.total * STOP) / LIVE0;

const REVISION = `revision ${fork.forkRevision}`;
const FRAMING = { branch0: branchOf("branch-0").framing, branch1: branchOf("branch-1").framing };
const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<(typeof team)[number]["id"], string>;

/* Story times of the scroll's own drive (story.ts BEATS: record 4.6..5.6 rest 5.45, fork 5.6..7.2 rest 7.0). */
const SCROLL = {
  /** Record beat: up the trunk to the stop. */
  drive: [record.from + 0.1, record.rest - 0.2] as const,
  /** Fork beat: on from the stop past 17 and down branch-0 to its end. */
  branch0: [forkBeat.from + 0.05, forkBeat.from + 0.4] as const,
  /** Parked at branch-0's end until here, then the rollback, finished 0.28 before the rest. */
  rollback: [forkBeat.from + 0.52, forkBeat.rest - 0.28] as const,
};
/** Share of the scrolled rollback given to the replay (it is 0.15 of f, but the moment to see). */
const REPLAY_SHARE = 0.42;

/**
 * The rejected attempt, in the record beat once the rover has stopped: it turns its nose toward a
 * spur that is never drawn, is stopped short at REJECTED_AT (the ledger's line types in that frame,
 * and the operation lights in the legend), then backs onto the trunk before the rest.
 */
export const REJECTED_AT = record.rest - 0.14;
const ATTEMPT = { out: REJECTED_AT - 0.06, back: [REJECTED_AT + 0.035, REJECTED_AT + 0.11] as const };

/** How far the rover is into its refused turn at story time s (0 on the trunk, 1 stopped). */
function attempt(s: number) {
  // Accelerating into the turn, halted at once at REJECTED_AT; eased back.
  const out = ramp(ATTEMPT.out, REJECTED_AT, s);
  return out * out * (1 - smooth(ATTEMPT.back[0], ATTEMPT.back[1], s));
}

/** Scroll's value of f at story time s (the reader's controls may hold another). */
export function forkScroll(s: number) {
  if (s < forkBeat.from) return F_STOP * smooth(SCROLL.drive[0], SCROLL.drive[1], s);
  if (s < SCROLL.rollback[0]) return lerp(F_STOP, B0, smooth(SCROLL.branch0[0], SCROLL.branch0[1], s));
  // Eased in and out over the whole rollback; inside it, the replay's share of the scroll, then branch-1's.
  const u = smooth(SCROLL.rollback[0], SCROLL.rollback[1], s);
  return u < REPLAY_SHARE ? lerp(B0, B1, u / REPLAY_SHARE) : lerp(B1, 1, (u - REPLAY_SHARE) / (1 - REPLAY_SHARE));
}

export type ForkState = {
  phase: "branch-0" | "replay" | "branch-1";
  /** Length driven on trunk + branch-0 by the first run. */
  d: number;
  /** Length of branch-0 driven. */
  b0: number;
  /** Replay progress 0..1 (1 from branch-1 on), and the handover inside it. */
  r: number;
  hand: number;
  /** Where the replaying rover is on the trunk. */
  rd: number;
  /** Length of branch-1 driven, and the claim's way across pod to Dave (0..1). */
  b1: number;
  pod: number;
};

/** Where the run is at progress f. */
export function forkState(f: number): ForkState {
  // At exactly B0 the rover has just arrived at branch-0's end, still live: the rollback starts after.
  if (f <= B0) {
    const d = (Math.max(0, f) / B0) * LIVE0;
    return { phase: "branch-0", d, b0: Math.max(0, d - trunk.total), r: 0, hand: 0, rd: 0, b1: 0, pod: 0 };
  }
  if (f < B1) {
    const r = (f - B0) / (B1 - B0);
    const hand = ramp(0, HANDOFF, r);
    return { phase: "replay", d: LIVE0, b0: branch0.total, r, hand, rd: trunk.total * ramp(HANDOFF, 1, r), b1: 0, pod: 0 };
  }
  return {
    phase: "branch-1",
    d: LIVE0,
    b0: branch0.total,
    r: 1,
    hand: 1,
    rd: trunk.total,
    b1: branch1.total * ramp(B1, B1_DRIVE, f),
    pod: ramp(B1_DRIVE + 0.01, POD_END, f),
  };
}

/**
 * Where the ledger's rows sit on the stage (CSS px, stage-relative) and how visible they are,
 * written by the Ledger component: the overlay is cleared under it and the camera keeps the camps clear of it.
 */
export const ledgerBox = { x: 0, y: 0, w: 0, h: 0, opacity: 0 };

/** The rover handle's state, written by ForkControls: a held rover lifts a little off the ground. */
export const handleState = { held: false };

/** A screen box; `round` marks a point on a road, tested against a label's own rotated outline. */
type Box = { x: number; y: number; w: number; h: number; round?: boolean };
const overlaps = (a: Box, b: Box) =>
  b.w > 0 && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const grow = (b: Box, m: number): Box => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m });

/* The rover's small idle gesture at the fork beat's rest, and its lift while held. */
let stillS = NaN;
let stillSince = 0;
let rocked = false;
let lift = 0;
let lastT = 0;
const ROCK_DELAY = 0.15;
const ROCK_SECONDS = 0.8;

/**
 * The old run's rover at branch-0's end from the rollback on: solid to a grey outline as the rollback
 * takes it out of the run, fainter through the replay, then gone as branch-1 gets under way, leaving
 * the end tick. (drawRover draws alpha under 0.5 as the outline at alpha / 0.3.)
 */
function ghostPose(st: ForkState, f: number, fade: number): RoverPose | null {
  if (st.phase === "branch-0") return null;
  const end = at(branch0, branch0.total);
  const outline = lerp(0.3, 0.105, ramp(HANDOFF, 1, st.r));
  const alpha = (st.hand < 1 ? lerp(1, 0.3, st.hand) : outline) * (1 - smooth(B1, B1 + 0.12, f)) * fade;
  return { path: branch0, l: branch0.total, x: end.x, y: end.y, ang: end.ang, lift: 0, alpha, live: false, reverse: false };
}

/** A short muted tick across branch-0 where it ended: what is left of the old run's rover. */
function endTick(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const q = at(branch0, branch0.total);
  const p = f.project(q.x, q.y);
  const back = f.project(q.x - Math.cos(q.ang) * 0.2, q.y - Math.sin(q.ang) * 0.2);
  if (!p || !back) return;
  const hl = Math.hypot(p.x - back.x, p.y - back.y) || 1;
  const nx = -(p.y - back.y) / hl;
  const ny = (p.x - back.x) / hl;
  ctx.beginPath();
  ctx.moveTo(p.x - nx * 6, p.y - ny * 6);
  ctx.lineTo(p.x + nx * 6, p.y + ny * 6);
  ctx.strokeStyle = ink("muted", alpha);
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.setLineDash([]);
  ctx.stroke();
}

export const forkLayer: Layer = {
  id: "fork",
  span: [record.from, 8.0],
  update(f) {
    const st = forkState(f.fork);
    const land = f.land;
    const dt = clamp(f.t - lastT, 0, 0.1);
    lastT = f.t;

    if (f.s <= forkBeat.to + 0.6) {
      if (f.s < record.from + 0.1 && f.fork <= 0) {
        // Out of the seat beside the run (where the levels beat left it) onto the trunk's start.
        const start = at(trunk, 0);
        const k = smooth(record.from, record.from + 0.1, f.s);
        f.rover = {
          path: trunk,
          l: 0,
          x: lerp(SEAT_L1[0], start.x, k),
          y: lerp(SEAT_L1[1], start.y, k),
          ang: lerp(Math.PI / 2, start.ang, k),
          lift: 0,
          alpha: 1,
          live: true,
          reverse: false,
        };
      } else if (st.phase === "branch-0") {
        const onTrunk = st.d < trunk.total;
        const path = onTrunk ? trunk : branch0;
        const l = onTrunk ? st.d : st.b0;
        const q = at(path, l);
        f.rover = { path, l, x: q.x, y: q.y, ang: q.ang, lift: 0, alpha: 1, live: true, reverse: false };
        // The refused attempt: nose turned off the trunk toward a spur that is never drawn, a short way
        // out (in screen px, so it reads the same at every zoom), then back.
        const a = f.beat === "record" ? attempt(f.s) : 0;
        if (a > 0) {
          const p = f.project(q.x, q.y);
          const unit = p ? 1 / p.k : 0;
          const turn = 0.62 * a;
          f.rover.ang = q.ang - turn;
          f.rover.x += (Math.cos(q.ang - turn / 2) * 6 + Math.sin(q.ang) * 9) * unit * a;
          f.rover.y += (Math.sin(q.ang - turn / 2) * 6 - Math.cos(q.ang) * 9) * unit * a;
        }
      } else if (st.phase === "replay") {
        // The new run, lights off: it re-runs the shared history from Alice's camp up to 17.
        const q = at(trunk, st.rd);
        f.rover = { path: trunk, l: st.rd, x: q.x, y: q.y, ang: q.ang, lift: 0, alpha: st.hand, live: false, reverse: false };
      } else {
        const q = at(branch1, st.b1);
        f.rover = { path: branch1, l: st.b1, x: q.x, y: q.y, ang: q.ang, lift: 0, alpha: 1, live: true, reverse: false };
      }

      // The ledger is lettering, so the rover never drives behind it: it fades out over the 26 px above
      // the rule (on the phone the trunk's foot runs down under it).
      const lb = ledgerBox;
      if (lb.opacity > 0.01 && lb.w > 0) {
        const p = f.project(f.rover.x, f.rover.y);
        if (p && p.x > lb.x - 24 && p.x < lb.x + lb.w + 24) {
          f.rover.alpha *= 1 - lb.opacity * smooth(lb.y - 40, lb.y - 14, p.y);
        }
      }

      // At the fork beat's rest, parked at branch-0's end: once the page is still, the rover rocks twice
      // along its heading, a hand's width, so it reads as something that can be moved. Never under
      // reduced motion, and once per visit to the beat.
      const parked = f.beat === "fork" && Math.abs(f.fork - B0) < 2e-3 && !f.reduced;
      if (!parked || f.s !== stillS) {
        stillS = f.s;
        stillSince = f.t;
      }
      if (f.beat !== "fork") rocked = false;
      const since = f.t - stillSince - ROCK_DELAY;
      if (parked && !rocked && since > 0) {
        const p = f.project(f.rover.x, f.rover.y);
        if (since < ROCK_SECONDS && p) {
          const off = (2 / p.k) * Math.sin((since / ROCK_SECONDS) * Math.PI * 4) * Math.sin((since / ROCK_SECONDS) * Math.PI);
          f.rover.x += Math.cos(f.rover.ang) * off;
          f.rover.y += Math.sin(f.rover.ang) * off;
        } else if (since >= ROCK_SECONDS) rocked = true;
      }
      // Held: lifted a hair off the ground (under the height at which its lights go out).
      lift += ((handleState.held ? 0.045 : 0) - lift) * (f.reduced ? 1 : 1 - Math.exp(-dt * 18));
      if (lift > 1e-3) f.rover.lift = lift;
    }

    // The camps each run reached (facts.ts fork.reached), from where the rover is on its own road.
    // Bob has no state on branch-1: the source is silent, so his camp stays as unmarked as Alice's.
    const around = (l: number, at0: number) => smooth(at0 - 0.3, at0 + 0.3, l);
    const atEnd = (l: number, total: number) => smooth(total - 0.6, total, l);
    let bob = 0;
    let carol = 0;
    let dave = 0;
    if (st.phase === "branch-0") {
      bob = around(st.b0, REACH.branch0.bob);
      carol = atEnd(st.b0, REACH.branch0.carol);
    } else if (st.phase === "replay") {
      // The rollback sets the old run's camps aside once, as it greys its rover.
      const cool = 1 - smooth(0, 1, st.hand);
      bob = cool;
      carol = cool;
    } else {
      carol = atEnd(st.b1, REACH.branch1.carol);
      dave = smooth(0.75, 1, st.pod);
    }
    const live = f.s >= record.from + 0.1 ? land : 0;
    f.reached = { alice: 0, bob: bob * live, carol: carol * live, dave: dave * live };
    f.warmth = { alice: 0, bob: bob * live, carol: carol * live, dave: dave * live };
  },
  draw(ctx, f) {
    const land = f.land;
    if (land < 0.01) return;
    if (f.fork <= 0) {
      clearUnderLedger(ctx, f);
      return;
    }
    const st = forkState(f.fork);
    // Lettering and the old rover leave first when the camera tilts up to the sky; roads go with the land.
    const lettered = land * (1 - smooth(forkBeat.to, forkBeat.to + 0.3, f.s));

    {
      const c = ctx;
      // The replay: branch-1's copy of the shared history, dotted beside the trunk up to where the new
      // run has re-read it. It stays once branch-1 runs live, as cosmos draws branch-1.
      if (st.phase !== "branch-0" && st.rd > 0) {
        strokeBeside(c, f, trunk, 0, st.rd, 0.26, ink("muted", land), 1, [1, 5]);
      }
      // The trunk, the shared history: never dashed, never rolled back.
      strokePath(c, f, trunk, 0, Math.min(st.d, trunk.total), ink("fg", 0.85 * land), 2);
      // branch-0: amber as it is driven; from the rollback on, dashed and muted, where it ended.
      if (st.phase === "branch-0") strokePath(c, f, branch0, 0, st.b0, ink("amber", 0.95 * land), 2);
      else {
        const k = st.hand;
        if (k < 1) strokePath(c, f, branch0, 0, branch0.total, ink("amber", 0.95 * land * (1 - k)), 2);
        strokePath(c, f, branch0, 0, branch0.total, ink("muted", land * k), 1.25, [3, 5]);
      }
      // branch-1: exists only from the replay's end, as far as the rover has driven it.
      if (st.phase === "branch-1") strokePath(c, f, branch1, 0, st.b1, ink("amber", 0.95 * land), 2.25);
    }
    clearUnderLedger(ctx, f);

    // The claim crossing pod from Carol to Dave, on the channel the rumour used.
    if (st.pod > 0) podLight(ctx, f, st.pod, land);

    const leaving = 1 - smooth(forkBeat.to, forkBeat.to + 0.3, f.s);
    const ghost = ghostPose(st, f.fork, leaving);
    if (ghost && ghost.alpha > 0.01) drawRover(ctx, { ...f, rover: ghost });
    const tick = st.phase === "branch-0" ? 0 : smooth(0.4, 1, st.hand) * land * leaving;
    if (tick > 0.01) endTick(ctx, f, tick);

    if (lettered < 0.01) return;
    const placed: Box[] = [];
    // Labels hold still while the rover drives on: they keep clear of everything but the moving rover,
    // and appear only once it has passed them.
    const fixed = labelObstacles(ctx, f, ghost);

    // The milepost of revision 17, once the rover first reaches it. Placed first: the auditor's mark.
    const post = st.phase === "branch-0" ? smooth(trunk.total - 0.05, trunk.total + 0.4, st.d) : 1;
    if (post > 0.01) milepost(ctx, f, post * lettered, fixed, placed);

    // One label per road: how the claim was framed on it. branch-0's goes muted once it is rolled back.
    // Each keeps clear of the other roads as far as they are drawn, so no label lies across a trail.
    const px = f.viewport.phone ? 14 : 16;
    const trunkBoxes = roadBoxes(f, trunk, Math.min(st.d, trunk.total));
    const b1Boxes = st.phase === "branch-1" ? roadBoxes(f, branch1, st.b1).concat(roadBoxes(f, LINKS.carolDave, st.pod > 0 ? LINKS.carolDave.total : 0)) : [];
    const muted = ink(st.hand > 0.5 ? "muted" : "fg-2", lettered);
    if (st.phase === "branch-1") {
      // branch-1's label first: it is the live road, and the branch-0 label finds room around it.
      // On a phone's small map the fork's own roads crowd its first stretch; its head margin covers them.
      const others = f.viewport.phone ? [] : [...trunkBoxes, ...roadBoxes(f, branch0, branch0.total)];
      roadLabel(ctx, f, branch1, FRAMING.branch1, ink("fg-2", lettered), px, [...fixed, ...others], placed, st.b1);
    }
    roadLabel(ctx, f, branch0, FRAMING.branch0, muted, px, [...fixed, ...trunkBoxes, ...b1Boxes], placed, st.b0);
  },
};

/** Height of the soft edge above the ledger, and the gap left clear between it and the top rule. */
const EDGE = 24;
const GAP = 12;

/**
 * Nothing on the overlay passes behind the ledger: over its width, whatever the layers so far have drawn
 * (the roads, the approach road, a trail) fades out across the EDGE px above its top rule and is gone
 * from GAP px above it. One erase on the overlay, as strong as the ledger is shown; the ground under it
 * is the WebGL canvas and stays.
 */
function clearUnderLedger(ctx: CanvasRenderingContext2D, f: Frame) {
  const lb = ledgerBox;
  if (lb.opacity < 0.01 || lb.w <= 0) return;
  const bx = lb.x - 16;
  const bw = lb.w + 32;
  const top = lb.y - GAP;
  const o = lb.opacity.toFixed(3);
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  const fade = ctx.createLinearGradient(0, top - EDGE, 0, top);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(1, `rgba(0,0,0,${o})`);
  ctx.fillStyle = fade;
  ctx.fillRect(bx, top - EDGE, bw, EDGE);
  ctx.fillStyle = `rgba(0,0,0,${o})`;
  ctx.fillRect(bx, top, bw, f.viewport.height - top + 4);
  ctx.restore();
}

/** A path stroked a little to one side of itself, like a second line ruled beside a road. */
function strokeBeside(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  a: number,
  b: number,
  offset: number,
  style: string,
  width: number,
  dash: number[],
) {
  if (b <= a) return;
  ctx.beginPath();
  let pen = false;
  for (let l = a; l <= b + 1e-6; l += 0.1) {
    const q = at(path, Math.min(l, b));
    const p = f.project(q.x - Math.sin(q.ang) * offset, q.y + Math.cos(q.ang) * offset);
    if (!p) {
      pen = false;
      continue;
    }
    if (pen) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
    pen = true;
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** The claim's light along pod from Carol to Dave: a short bright head with its trail settling behind. */
function podLight(ctx: CanvasRenderingContext2D, f: Frame, u: number, land: number) {
  const path = LINKS.carolDave;
  const head = path.total * smooth(0, 0.8, u);
  const arrived = smooth(0.8, 1, u);
  strokePath(ctx, f, path, 0, head, ink("amber", 0.45 * land), 1.25);
  const TAIL = 1.2;
  const SEGS = 6;
  for (let i = 0; i < SEGS; i++) {
    const a = head - TAIL * ((i + 1) / SEGS);
    const b = head - TAIL * (i / SEGS);
    if (b <= 0) break;
    const k = 1 - i / SEGS;
    strokePath(ctx, f, path, Math.max(0, a), b, ink("amber", land * (1 - arrived) * k), 1 + 1.25 * k);
  }
}

/** What labels must keep clear of: the copy, the ledger, the parked old rover and every camp. */
function labelObstacles(ctx: CanvasRenderingContext2D, f: Frame, ghost: RoverPose | null): Box[] {
  const out: Box[] = [];
  const q = f.viewport.quiet;
  if (q.w > 0) out.push(grow(q, 12));
  const lb = ledgerBox;
  if (lb.opacity > 0.05 && lb.w > 0) out.push({ x: lb.x - 16, y: lb.y - 20, w: lb.w + 32, h: f.viewport.height });
  for (const r of [ghost]) {
    if (!r || r.alpha < 0.05) continue;
    const p = f.project(r.x, r.y, r.lift);
    if (p) {
      const m = Math.max(20, p.k * 0.45);
      out.push({ x: p.x - m, y: p.y - m, w: 2 * m, h: 2 * m });
    }
  }
  const px = f.viewport.phone ? 13 : 15;
  ctx.font = FONT.sans(px);
  for (const id of CAMP_ORDER) {
    const c = CAMPS[id];
    const p = f.project(c.x, c.y);
    if (!p) continue;
    const r = clamp(p.k * 0.2, 3.5, 6.5);
    const w = ctx.measureText(NAMES[id]).width + r + 14;
    // The tent, and the name on the camp's own side (the side the base layer letters it on).
    out.push({ x: p.x - r * 1.6, y: p.y - r * 1.6 - 4, w: r * 3.2, h: r * 2.4 + 10 });
    out.push({ x: c.side < 0 ? p.x - w : p.x, y: p.y - r * 1.6 - 4, w, h: r * 2.4 + 10 });
  }
  return out;
}

/** Small boxes along a road's drawn stretch on screen, for labels to keep clear of. */
function roadBoxes(f: Frame, path: Path, upTo: number): Box[] {
  const out: Box[] = [];
  const r = 5;
  for (let l = 0; l <= upTo + 1e-6; l += 0.15) {
    const q = at(path, Math.min(l, upTo));
    const p = f.project(q.x, q.y);
    if (p) out.push({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r, round: true });
  }
  return out;
}

const inView = (b: Box, f: Frame) => b.x >= 8 && b.y >= 8 && b.x + b.w <= f.viewport.width - 8 && b.y + b.h <= f.viewport.height - 8;

function milepost(ctx: CanvasRenderingContext2D, f: Frame, alpha: number, avoid: Box[], placed: Box[]) {
  const q = at(trunk, trunk.total);
  const p = f.project(FORK_POINT[0], FORK_POINT[1]);
  const ahead = f.project(q.x + Math.cos(q.ang) * 0.2, q.y + Math.sin(q.ang) * 0.2);
  if (!p || !ahead) return;
  // The tick runs across the road: perpendicular to its heading on screen.
  const hl = Math.hypot(ahead.x - p.x, ahead.y - p.y) || 1;
  const nx = -(ahead.y - p.y) / hl;
  const ny = (ahead.x - p.x) / hl;
  ctx.beginPath();
  ctx.moveTo(p.x - nx * 7, p.y - ny * 7);
  ctx.lineTo(p.x + nx * 7, p.y + ny * 7);
  ctx.strokeStyle = ink("violet", alpha);
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.stroke();

  const px = f.viewport.phone ? 11 : 12;
  ctx.font = FONT.mono(px);
  const w = ctx.measureText(REVISION).width;
  const h = px * 1.4;
  // Clear of the rover's body as it passes the post.
  const gap = 24;
  // Eight places around the post, nearest the road's sides first; the first that clears everything wins.
  const tries: Box[] = [
    { x: p.x - gap - w, y: p.y - h / 2, w, h },
    { x: p.x + gap, y: p.y - h / 2, w, h },
    { x: p.x - gap - w, y: p.y + 6, w, h },
    { x: p.x + gap, y: p.y + 6, w, h },
    { x: p.x - gap - w, y: p.y - 6 - h, w, h },
    { x: p.x + gap, y: p.y - 6 - h, w, h },
    { x: p.x - w / 2, y: p.y + 12, w, h },
    { x: p.x - w / 2, y: p.y - 12 - h, w, h },
  ];
  const clear = (b: Box) => inView(b, f) && ![...avoid, ...placed].some((o) => overlaps(grow(b, 2), o));
  const box = tries.find(clear) ?? tries.find((b) => inView(b, f));
  if (!box) return;
  placed.push(box);
  ctx.fillStyle = ink("violet", alpha);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(REVISION, box.x, box.y + h / 2);
}

/**
 * A road's one label, set as a cartographer would: upright text on one straight chord beside the
 * road, along its calmest stretch (least bend under the label, not steep), on whichever side
 * clears the copy, the ledger, the camps, the rovers and the labels already placed.
 */
function roadLabel(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  text: string,
  style: string,
  px: number,
  avoid: Box[],
  placed: Box[],
  /** How far along the road it has been driven: the label never runs ahead of the rover. */
  upTo = path.total,
) {
  ctx.font = FONT.serifItalic(px);
  // The placement depends only on where the road and the things to avoid are on screen: it is kept
  // until the camera moves a pixel or an obstacle moves, so a still or scrolling-only frame reuses it.
  const end = f.project(at(path, path.total).x, at(path, path.total).y);
  const startP = f.project(at(path, 0).x, at(path, 0).y);
  if (!end || !startP) return;
  const key = [startP.x, startP.y, end.x, end.y, f.viewport.width, f.viewport.height, px]
    .concat(...[...avoid, ...placed].map((b) => [b.x, b.y, b.w, b.h]))
    .map((n) => Math.round(n))
    .join(",");
  const hit = labelCache.get(text);
  const best = hit && hit.key === key ? hit.best : placeLabel(ctx, f, path, text, px, avoid, placed);
  if (!hit || hit.key !== key) labelCache.set(text, { key, best });
  if (!best) return;
  // Lettered only once the rover has driven past it, so the name never runs ahead of the road.
  const shown = smooth(best.end + 0.2, best.end + 0.9, upTo);
  if (shown < 0.01) return;
  placed.push(best.box);
  ctx.globalAlpha = shown;
  ctx.save();
  ctx.translate(best.x, best.y);
  ctx.rotate(best.ang);
  ctx.fillStyle = style;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 0);
  ctx.restore();
  ctx.globalAlpha = 1;
}

type Placement = { cost: number; x: number; y: number; ang: number; box: Box; end: number };
const labelCache = new Map<string, { key: string; best: Placement | null }>();

/** The search behind roadLabel: the calmest clear chord along the road, or null when none clears. */
function placeLabel(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  path: Path,
  text: string,
  px: number,
  avoid: Box[],
  placed: Box[],
): Placement | null {
  const width = ctx.measureText(text).width;
  // The road on screen, sampled densely enough to measure its bend under a label.
  const pts: { x: number; y: number }[] = [];
  for (let l = 0; l <= path.total + 1e-6; l += 0.05) {
    const q = at(path, l);
    const p = f.project(q.x, q.y);
    if (!p) return null;
    pts.push({ x: p.x, y: p.y });
  }
  const run = [0];
  for (let i = 1; i < pts.length; i++) run.push(run[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
  const total = run[run.length - 1]!;
  const need = width + 8;
  // Room kept clear at the fork (the milepost) and at the road's end (the rover): less on a phone's map.
  const [head, tail] = f.viewport.phone ? [10, 14] : [24, 28];
  if (total < need + head + tail) return null;

  let best: Placement | null = null;
  let j = 0;
  // Leave the fork and the road's end clear: the milepost and the rover live there.
  for (let i = 0; i < pts.length; i += 2) {
    if (run[i]! < head || run[i]! + need > total - tail) continue;
    while (j < pts.length - 1 && run[j]! - run[i]! < need) j++;
    const a = pts[i]!;
    const b = pts[j]!;
    const cx = b.x - a.x;
    const cy = b.y - a.y;
    const cl = Math.hypot(cx, cy) || 1;
    // Bend: how far the road strays from the chord under the label.
    let bend = 0;
    for (let k = i + 1; k < j; k++) bend = Math.max(bend, Math.abs(((pts[k]!.x - a.x) * cy - (pts[k]!.y - a.y) * cx) / cl));
    let ang = Math.atan2(cy, cx);
    if (Math.abs(ang) > Math.PI / 2) ang += ang > 0 ? -Math.PI : Math.PI;
    const steep = Math.abs(ang) / (Math.PI / 2);
    for (const side of [-1, 1] as const) {
      // Upright text on the chord's side, 9 px plus the bend clear of the road.
      const off = 9 + bend + (side > 0 ? px * 0.2 : px * 0.8);
      const nx = (-Math.sin(ang) * side) as number;
      const ny = Math.cos(ang) * side;
      const mx = (a.x + b.x) / 2 + nx * off;
      const my = (a.y + b.y) / 2 + ny * off;
      const hw = (Math.abs(Math.cos(ang)) * width + Math.abs(Math.sin(ang)) * px) / 2;
      const hh = (Math.abs(Math.sin(ang)) * width + Math.abs(Math.cos(ang)) * px) / 2;
      const box = { x: mx - hw, y: my - hh, w: 2 * hw, h: 2 * hh };
      // Road points against the label's own rotated outline (its upright box would be far too big on a
      // slanted label); everything else against the box.
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let hits = 0;
      let near = 0;
      for (const o of [...avoid, ...placed]) {
        if (!o.round) {
          if (overlaps(box, o)) hits++;
          continue;
        }
        const dx = o.x + o.w / 2 - mx;
        const dy = o.y + o.h / 2 - my;
        const u = Math.abs(dx * ca + dy * sa) - width / 2 - o.w / 2;
        const v = Math.abs(-dx * sa + dy * ca) - px / 2 - o.h / 2;
        if (u < 0 && v < 0) hits++;
        // Closer to another road than to its own reads as that road's label.
        else if (u < 10 && v < 14) near++;
      }
      const cost = (inView(box, f) ? 0 : 1000) + hits * 400 + Math.min(near, 8) * 30 + bend * 6 + steep * steep * 40 + (side < 0 ? 0 : 1);
      if (!best || cost < best.cost) best = { cost, x: mx, y: my, ang, box, end: j * 0.05 };
    }
  }
  return best && best.cost < 400 ? best : null;
}

/** For DOM controls: progress clamped to the fork beat's own range. */
export const clampForkBeat = (f: number) => clamp(f, B0, 1);
