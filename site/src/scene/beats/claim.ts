/*
 * The claim layer, the `claim` beat. "In one audit, Rover planted a false claim."
 *
 * The car is parked beside Alice's tent (the base layer holds it there). Rover takes her voice: a thin
 * violet line runs from the car's cab into her tent's door, a bright head travelling along it, then holds
 * faintly through the beat and eases out early in `spread`. As it arrives her lantern takes a thin violet
 * rim, and draw.ts turns her name violet by the same value (violet only ever means Rover's authorship).
 * Then her next light leaves as `claimByRover`: amber because it carries the claim, violet at its core
 * because Rover wrote it. It is mid-road at the rest and reaches the junction as the beat ends, where
 * `spread` takes it on. The roads stay fully lit, so the reader sees who is on which road.
 *
 * Under reduced motion the still is the rest: the tether held, the rim and the violet name on, the light at
 * mid-road.
 */
import { campDoor, ink, roverCab } from "../draw";
import type { Frame, Layer } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS } from "../story";
import { ROADS } from "../world";

const BEAT = beatById("claim");
const M = MOMENTS.claim;
const SPREAD = beatById("spread");

/** The upper road's first piece: Alice to the junction. */
const ALICE_ROAD = ROADS.town[0]!;

/** The tether's strength once it has arrived, and how long it takes to ease out in `spread`. */
const HOLD = 0.55;
const TETHER_OUT = [SPREAD.from, SPREAD.from + 0.2] as const;

export const claimLayer: Layer = {
  id: "claim",
  span: [BEAT.from, TETHER_OUT[1]],
  update(f) {
    const s = f.s;
    if (s >= BEAT.to) return;
    // Rover speaks as Alice: the thin violet rim on her lantern (and her name, in draw.ts).
    const alice = f.camps.alice;
    alice.rim = Math.max(alice.rim, smooth(M.rim[0], M.rim[1], s));
    // The roads stay at full ink, so who is on which road stays plain.
    f.roads.town = Math.max(f.roads.town, 1);
    f.roads.pod = Math.max(f.roads.pod, 1);
    f.roads.bridge = Math.max(f.roads.bridge, 1);

    // Her next light, written by Rover: it leaves her camp and reaches the junction (mid-road at the rest).
    const [la, lb] = M.light;
    if (s >= la) {
      const p = smooth(la, lb, s);
      const speak = smooth(la - 0.03, la + 0.03, s) * (1 - smooth(la + 0.08, la + 0.2, s));
      alice.lantern = lerp(alice.lantern, 1, speak);
      f.lights.push({ path: ALICE_ROAD, l: ALICE_ROAD.total * p, kind: "claimByRover", alpha: smooth(la, la + 0.03, s) });
    }
  },
  draw(ctx, f) {
    drawTether(ctx, f);
  },
};

/** A point on the tether's gentle arc from a to b (it sags a little, clear of the tent), t in 0..1. */
function arc(a: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2 + 0.3 * len;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y };
}

/**
 * The tether: from the parked car's cab into Alice's door, drawn on over MOMENTS.claim.tether by a bright
 * head, then held faintly; it eases out early in `spread`, and goes with the car if the reader takes it away.
 */
function drawTether(ctx: CanvasRenderingContext2D, f: Frame) {
  const s = f.s;
  const grow = smooth(M.tether[0], M.tether[1], s);
  if (grow <= 0.001) return;
  const out = 1 - smooth(TETHER_OUT[0], TETHER_OUT[1], s);
  const shown = out * clamp(f.rover.alpha) * clamp(f.camps.alice.shown);
  if (shown <= 0.01) return;
  const a = roverCab(f);
  const b = campDoor(f, "alice");
  if (!a || !b) return;
  // Bright while it draws, then it settles to a faint hold.
  const settle = smooth(M.tether[1], M.tether[1] + 0.12, s);
  const line = lerp(0.85, HOLD, settle) * shown;
  const N = 24;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i <= N; i++) {
    const q = arc(a, b, (grow * i) / N);
    if (i) ctx.lineTo(q.x, q.y);
    else ctx.moveTo(q.x, q.y);
  }
  ctx.strokeStyle = ink("violet", line);
  ctx.lineWidth = 1.1;
  ctx.stroke();
  // The travelling head, gone once it has arrived (none in the reduced-motion still).
  const head = (1 - settle) * shown;
  if (head > 0.01 && !f.reduced) {
    const q = arc(a, b, grow);
    ctx.globalCompositeOperation = "lighter";
    ctx.beginPath();
    ctx.arc(q.x, q.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = ink("violet", 0.16 * head);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(q.x, q.y, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = ink("violet", head);
    ctx.fill();
  }
  ctx.restore();
}
