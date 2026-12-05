/*
 * The night layer: the world's exit, under the record beat's copy, which holds throughout (MOMENTS.night).
 *
 * - The camera rises (camera.ts pose keys), the land darkens (camera.ts landAt), and the world's ground goes
 *   clear as the sky goes to the page colour (Stage sets both from MOMENTS.night.sky, the same value as
 *   skyState.fade). The star field comes in by that same value (CosmosNight.tsx).
 * - As the record's marks go (MOMENTS.record.out), the run the reader followed stays a moment longer as a
 *   figure of fine lines: the trunk from Alice's camp, branch-0 faded and dashed, branch-1 bright, the stone,
 *   and the camps as points in the colours the rewind left them (Carol and Dave amber, Bob grey, Alice with
 *   Rover's violet ring). It fades with the land, so the night's rest is the plain night: page-coloured sky
 *   and stars, nothing else.
 *
 * Under reduced motion the still is the rest (story.stillTime snaps to MOMENTS.night.rest): the plain night.
 */
import { fork } from "@/lib/facts";

import { ink, strokePath } from "../draw";
import type { Layer } from "../frame";
import { clamp, smooth } from "../math";
import { MOMENTS, STORY_END } from "../story";
import { TRACKS_HOME } from "./tracks";
import { CAMP_ORDER, type CampId, CAMPS, FORK_POINT, nearest, PARK_ALICE, ROADS } from "../world";

const M = MOMENTS.night;
/** Where the layer starts: just before the rise. */
const START = M.rise[0] - 0.05;
/** The figure takes over from the rewind's drawing exactly as that goes (rewind.ts FORK_OUT is record.out). */
const TAKE_OVER = MOMENTS.record.out;
/** The figure fades with the land, and is gone before the night's rest. */
const FIG_OUT = [M.darken[0] + 0.1, M.sky[1] - 0.03] as const;
/** The camps' points take over from the tents as the land darkens. */
const POINTS: readonly [number, number] = [M.darken[0], M.darken[0] + 0.25];

/** 0..1 how much of the figure shows at s. */
const figureAt = (s: number) => smooth(TAKE_OVER[0], TAKE_OVER[1], s) * (1 - smooth(FIG_OUT[0], FIG_OUT[1], s));
/** The rover goes with the ground. */
const ROVER_OUT: readonly [number, number] = [M.rise[0] - 0.05, M.rise[0] + 0.25];

/** Where the rewind left each camp: branch-1's end (facts.ts fork). */
const reachedOnBranch1: readonly string[] = fork.branches[1].reached;
const reachedOnBranch0: readonly string[] = fork.branches[0].reached;
type PointInk = "amber" | "muted" | "fg";
function pointInk(id: CampId): PointInk {
  if (reachedOnBranch1.includes(id)) return "amber";
  // Reached on the other road only: the record says nothing about it on this one.
  if (reachedOnBranch0.includes(id)) return "muted";
  return "fg";
}

/** The trunk is drawn from Alice's camp (it starts beside her tent, where the rover parked). */
const TRUNK_FROM = nearest(ROADS.trunk, CAMPS.alice.x, CAMPS.alice.y);

/** A point with a soft light around it. */
function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, name: PointInk | "violet", a: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4.5);
  g.addColorStop(0, ink(name, 0.32 * a));
  g.addColorStop(1, ink(name, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink(name, a);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

export const nightLayer: Layer = {
  id: "night",
  span: [START, STORY_END],
  update(f) {
    const s = f.s;
    const fig = figureAt(s);
    // The camps keep the colours the rewind left them (branch-1's end state) while the figure shows.
    for (const id of CAMP_ORDER) {
      const c = f.camps[id];
      const name = pointInk(id);
      const tone = name === "amber" ? "amber" : name === "muted" ? "grey" : "white";
      // The rewind layer leaves the same tones as it fades (fork at 1): carry them on, never dip.
      const mix = name === "fg" ? 0 : fig;
      c.toneMix = c.tone === tone ? Math.max(c.toneMix, mix) : mix;
      c.tone = tone;
      c.rim = id === "alice" ? Math.max(c.rim, fig) : 0;
      c.stones.shown = 0;
    }
    // The roads stay as long as the figure does; the bridge's plank goes with the land (from up here the
    // lower road is one line across the ravine).
    f.roads.town = Math.max(f.roads.town, fig);
    f.roads.pod = Math.max(f.roads.pod, fig);
    f.roads.bridge = Math.min(f.roads.bridge, f.land);
    f.roadsDrawn = { town: 1, pod: 1, bridge: 1 };
    // The rover stands where the record beat left it, beside Alice's tent, and goes with the ground.
    const gone = smooth(ROVER_OUT[0], ROVER_OUT[1], s);
    f.rover = {
      path: null,
      l: 0,
      x: PARK_ALICE[0],
      y: PARK_ALICE[1],
      ang: TRACKS_HOME.ang,
      lift: 0,
      alpha: 1 - gone,
      live: true,
      reverse: false,
      beam: 0.35 * (1 - gone),
    };
  },
  draw(ctx, f) {
    const s = f.s;
    const road = figureAt(s);
    if (road <= 0.005) return;

    // The fork: the trunk from Alice's camp to the stone, branch-0 faded and dashed, branch-1 bright.
    strokePath(ctx, f, ROADS.trunk, TRUNK_FROM, ROADS.trunk.total, ink("fg", 0.6 * road), 1.25);
    strokePath(ctx, f, ROADS.branch0, 0, ROADS.branch0.total, ink("fg", 0.28 * road), 1.1, [3, 4]);
    strokePath(ctx, f, ROADS.branch1, 0, ROADS.branch1.total, ink("fg", 0.72 * road), 1.35);

    // The stone, a point where the two roads part.
    const st = f.project(FORK_POINT[0], FORK_POINT[1]);
    if (st) {
      const r = clamp(st.k * 0.16, 2.4, 4.5);
      ctx.beginPath();
      ctx.arc(st.x, st.y, r, 0, Math.PI * 2);
      ctx.fillStyle = ink("bg", road);
      ctx.fill();
      ctx.strokeStyle = ink("fg", 0.85 * road);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // The camps as points, taking over from the tents as the land darkens.
    const pt = smooth(POINTS[0], POINTS[1], s) * road;
    if (pt > 0.005) {
      for (const id of CAMP_ORDER) {
        const p = f.project(CAMPS[id].x, CAMPS[id].y);
        if (!p) continue;
        const r = clamp(p.k * 0.13, 1.8, 3.2);
        dot(ctx, p.x, p.y, r, pointInk(id), pt);
        if (id === "alice") {
          // Rover wrote as Alice: her thin violet ring.
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 2.2, 0, Math.PI * 2);
          ctx.strokeStyle = ink("violet", 0.9 * pt);
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
  },
};
