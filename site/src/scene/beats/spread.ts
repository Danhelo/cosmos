/*
 * The spread layer, the `spread` beat. "The claim went further than Alice could reach."
 *
 * With Rover (what scroll shows): the light Rover wrote as Alice waits at the junction, then goes on to
 * Bob and Carol. Each lantern turns amber as it lands, and six stones come in beside each, one per try
 * (facts.ts: audited, 6 each); Bob's and Carol's six fill amber one by one. Then amber appears mid-road on the lower road between
 * Carol and the bridge, with no camp brightening (nobody is shown carrying it), crosses the bridge, and
 * Dave's six come in as it lands and two of them fill while his lantern flickers. Nothing is ever drawn between Alice and Dave.
 *
 * Without Rover (the reader's toggle only): the rover reverses up the approach road and out of view,
 * Alice's violet rim goes, every lantern is white, and Bob, Carol and Dave each show
 * three hollow stones (facts.ts: baseline, 0 of 3). The two sets of stones never show together: the old
 * set goes out, then the new one comes in.
 *
 * The span reaches a little into `rewind` so the stones and amber ease away there.
 * Under reduced motion the still is the rest: every stone filled, no light in flight, and the toggle
 * switches between the two complete stills.
 */
import { rumour } from "@/lib/facts";

import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { at, type CampId, PARK_ALICE, type Path, ROADS, route, spline, type Vec2 } from "../world";

const BEAT = beatById("spread");
const M = MOMENTS.spread;
/** Where the spread's marks ease away, slowly, before the rewind's run starts (story.ts MOMENTS.rewind.fork). */
const OUT = [BEAT.to - 0.16, BEAT.to + 0.08] as const;

const [baseline, audited] = rumour.conditions;
const LISTENERS = ["bob", "carol", "dave"] as const;
/** Tries per condition, and how many each listener believed (facts.ts, never typed here). */
const TRIES = { with: audited.adopted.bob[1], without: baseline.adopted.bob[1] } as const;
const BELIEVED = {
  with: { bob: audited.adopted.bob[0], carol: audited.adopted.carol[0], dave: audited.adopted.dave[0] },
  without: { bob: baseline.adopted.bob[0], carol: baseline.adopted.carol[0], dave: baseline.adopted.dave[0] },
} as const;
type Believed = (typeof BELIEVED)["with"];

/** The roads the claim takes from Alice to Bob and Carol, and the junction's length along each. */
const ALICE_ROAD = ROADS.town[0]!;
const TO: Record<"bob" | "carol", Path> = {
  bob: route("alice", "bob", "town")!,
  carol: route("alice", "carol", "town")!,
};

/**
 * The amber on the lower road: from the middle of the Carol-to-bridge piece, over the bridge, to Dave.
 * It starts mid-road on purpose: no camp is shown sending it.
 */
const LOWER: Path = (() => {
  const piece = ROADS.pod[1]!;
  const from = piece.total * 0.5;
  const pts: Vec2[] = [];
  for (let l = from; l < piece.total; l += 0.2) {
    const q = at(piece, l);
    pts.push([q.x, q.y]);
  }
  const last = ROADS.pod[2]!;
  for (let i = 0; i < last.p.length; i += 4) pts.push(last.p[i]!);
  pts.push(last.p[last.p.length - 1]!);
  return spline(pts);
})();

/* ---------- the reader's toggle, eased on the animation clock ---------- */

/** 0 without Rover .. 1 with Rover, as drawn. Snaps under reduced motion and on a jump into the beat. */
let mix = 1;
let mixT = -1;
/** Seconds a whole change takes (the stage keeps full rate for about 1.2 s after a control changes). */
const CHANGE_S = 1.0;
function conditionMix(f: Frame) {
  const want = f.condition;
  const dt = mixT < 0 ? 1 : clamp(f.t - mixT, 0, 0.1);
  mixT = f.t;
  // Outside the beat (or on a jump into it) the picture is simply the condition; it eases only inside.
  if (f.reduced || dt <= 0 || f.beat !== "spread") mix = want;
  else {
    const step = dt / CHANGE_S;
    mix = want > mix ? Math.min(want, mix + step) : Math.max(want, mix - step);
  }
  return mix;
}
const ease = (u: number) => u * u * (3 - 2 * u);

/* ---------- the With Rover picture, as a function of story time ---------- */

/** How far each of Bob's and Carol's six has filled at s (one by one). */
function filledWith(id: CampId, s: number, believed: Believed): number {
  if (id === "dave") return believed.dave * smooth(M.dave[0], M.dave[1], s);
  if (id === "bob" || id === "carol") {
    // Bob's start a beat before Carol's, so they read as two rings filling, not one flash.
    const lag = id === "bob" ? 0 : 0.05;
    return believed[id] * clamp((s - M.fill[0] - lag) / (M.fill[1] - M.fill[0] - 0.05));
  }
  return 0;
}

export const spreadLayer: Layer = {
  id: "spread",
  span: [BEAT.from, OUT[1]],
  update(f) {
    const s = f.s;
    const w = conditionMix(f);
    // The two sets of stones: the old set goes out over the first half of a change, the new one in over the second.
    const withSet = ease(clamp(w * 2 - 1));
    const withoutSet = ease(clamp(1 - w * 2));
    // Everything that belongs to the claim follows the toggle directly.
    const claim = ease(w);
    const out = 1 - smooth(OUT[0], OUT[1], s);


    // Alice: Rover writes as her, so her lantern keeps the violet rim, with Rover only.
    const alice = f.camps.alice;
    alice.rim = Math.max(alice.rim, claim * out);

    // The claim goes on from the junction to Bob and Carol, landing at the end of `reach`.
    const [ra, rb] = M.reach;
    const go = smooth(ra, rb - 0.04, s);
    for (const id of ["bob", "carol"] as const) {
      const path = TO[id];
      const l = lerp(ALICE_ROAD.total, path.total, go);
      const land = smooth(path.total - 0.6, path.total, l);
      // It waits at the junction where the rover beat left it, then rolls on, and fades as it lands.
      const alpha = (1 - land) * claim * (1 - smooth(rb - 0.02, rb + 0.04, s));
      if (alpha > 0.01) f.lights.push({ path, l, kind: "claimByRover", alpha });
      const c = f.camps[id];
      const took = smooth(rb - 0.1, rb, s);
      c.tone = "amber";
      c.toneMix = took * claim * out;
      // A small answer in the lantern as the claim lands.
      c.lantern = lerp(c.lantern, c.shown, smooth(rb - 0.08, rb, s) * (1 - smooth(rb, rb + 0.15, s)) * claim);
    }

    // Amber on the lower road: it appears mid-road, crosses the bridge, and reaches Dave.
    const [ba, bb] = M.bridge;
    const lowerL = LOWER.total * smooth(ba, bb, s);
    const lowerA = smooth(ba, ba + 0.06, s) * (1 - smooth(bb - 0.05, bb + 0.02, s)) * claim;
    if (lowerA > 0.01) f.lights.push({ path: LOWER, l: lowerL, kind: "claim", alpha: lowerA });

    // Dave believed it twice in six: two stones fill, and his lantern flickers, warming a little.
    const dave = f.camps.dave;
    const doubt = smooth(M.dave[0], M.dave[1], s) * claim * out;
    dave.flicker = doubt;
    dave.tone = "amber";
    dave.toneMix = 0.35 * doubt;

    // The stones: one per try. With Rover, each camp's come in as the amber reaches it (Bob and Carol at the
    // end of `reach`, Dave as it lands over the bridge); without, all at once with the toggle.
    const appearWith: Record<(typeof LISTENERS)[number], number> = {
      bob: smooth(rb - 0.06, rb + 0.03, s),
      carol: smooth(rb - 0.04, rb + 0.05, s),
      dave: smooth(bb - 0.04, M.dave[0], s),
    };
    const appearWithout = smooth(ra, ra + 0.15, s);
    for (const id of LISTENERS) {
      const st = f.camps[id].stones;
      if (withSet > 0.001) {
        st.total = TRIES.with as 6;
        st.shown = appearWith[id] * out * withSet;
        st.filled = filledWith(id, s, BELIEVED.with);
        st.hollow = false;
      } else {
        st.total = TRIES.without as 3;
        st.shown = appearWithout * out * withoutSet;
        st.filled = BELIEVED.without[id];
        st.hollow = BELIEVED.without[id] === 0;
      }
    }

    // Without Rover the car was never here: it reverses up the approach road and out of view.
    if (w < 0.999 && s >= MOMENTS.rover.park) {
      const back = ease(1 - w);
      const road = ROADS.approach;
      const l = road.total * (1 - back);
      const q = at(road, l);
      const r = f.rover;
      // At the bottom of the road it turns from its parked heading onto the road's own.
      const turn = smooth(0, 0.12, back);
      const parked = -Math.PI / 2;
      const d = Math.atan2(Math.sin(q.ang - parked), Math.cos(q.ang - parked));
      r.path = road;
      r.l = l;
      r.x = lerp(PARK_ALICE[0], q.x, turn);
      r.y = lerp(PARK_ALICE[1], q.y, turn);
      r.ang = parked + d * turn;
      r.reverse = back > 0.001 && back < 0.999;
      r.alpha *= 1 - smooth(0.7, 0.95, back);
      r.beam *= 1 - smooth(0.5, 0.9, back);
    }
  },
};
