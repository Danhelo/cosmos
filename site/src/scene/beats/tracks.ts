/*
 * The tracks layer, the `record` beat. "Every touch is on the record."
 *
 * Right after the rewind, from the same view above the fork: the rover turns round and drives back up its
 * own tracks to Alice's camp. Where it touched the run the tread has a deep notch: just past the stone on
 * the road it took, where Rover wrote Alice's words (facts.ts records: replace_generation, by
 * auditor-as:alice), and at the fork, where the run was rolled back to (rollback). As the rover passes a
 * notch, the notch brightens and lifts off the ground as a card of the record, in Plex Mono, the strings
 * from facts.ts records: "replace_generation  applied" over "auditor-as:alice" (with Rover's violet edge),
 * then "rollback  applied". No captions: the sentence says what they are. Off to one side, a second, fainter set of tracks belongs to a different run (the
 * release runs, where the rejected record comes from): its tyres stop at a closed gate and back away in a
 * short skid, and that skid lifts into override_tool_result, rejected.
 *
 * On the roads above, three lights are in flight, sorted by who wrote them (the colour law in draw.ts):
 * the team's plain white (agent:carol, from Carol's camp), Rover writing as Alice with a violet core
 * (auditor-as:alice), and Rover's own in solid violet (auditor).
 *
 * Everything here fades out over MOMENTS.record.out, before the night, so nothing pops at the hand-over.
 *
 * Also shared with the rewind layer: the tyre-track drawing and the marker at the fork (a small flag).
 * Under reduced motion the still is the rest: the rover home, every record lifted, the lights mid-road.
 */
import { authors, records, team } from "@/lib/facts";

import { campUnit, FONT, ink } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS, tracksL, TRACKS_START_L } from "../story";
import { at, CAMP_ORDER, type CampId, CAMPS, FORK_POINT, type Path, ROADS, route, spline, TRACKS, TRACKS_FORK_L, type Vec2 } from "../world";

const BEAT = beatById("record");
const NAMES = Object.fromEntries(team.map((m) => [m.id, m.name])) as Record<CampId, string>;
const M = MOMENTS.record;

/* ---------- shared drawing: tyre tracks, notches, the stone ---------- */

/** Points along `path` from a to b, about every `step` ground units. */
export function sample(path: Path, a: number, b: number, step = 0.08): Vec2[] {
  const out: Vec2[] = [];
  if (b <= a) return out;
  for (let l = a; l < b; l += step) {
    const q = at(path, l);
    out.push([q.x, q.y]);
  }
  const q = at(path, b);
  out.push([q.x, q.y]);
  return out;
}

/** The rover's drawn scale at a point (as draw.ts drawRover: it never shrinks below its screen size). */
function roverScale(f: Frame, x: number, y: number) {
  const p = f.project(x, y);
  if (!p) return 1;
  const want = f.viewport.phone ? 24 : 30;
  return Math.max(1, want / (0.6 * p.k));
}

/** Half the distance between the two tyre lines, ground units: the drawn rover's wheels. */
export function gaugeAt(f: Frame, x: number, y: number) {
  return 0.185 * roverScale(f, x, y);
}

/**
 * Two lines of tyre tracks along a polyline, `gauge` either side of it. Close up they show a tread (short
 * dashes over a faint line); from high above they are two plain hairlines.
 */
export function drawTyres(ctx: CanvasRenderingContext2D, f: Frame, pts: readonly Vec2[], gauge: number, alpha: number) {
  if (pts.length < 2 || alpha <= 0.01) return;
  const mid = pts[Math.floor(pts.length / 2)]!;
  const k = f.project(mid[0], mid[1])?.k ?? 40;
  const close = k > 60;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const x = pts[i]![0] - (dy / len) * gauge * side;
      const y = pts[i]![1] + (dx / len) * gauge * side;
      const p = f.project(x, y);
      if (!p) {
        pen = false;
        continue;
      }
      if (!pen) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
      pen = true;
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.strokeStyle = ink("fg", (close ? 0.16 : 0.34) * alpha);
    ctx.lineWidth = 1;
    ctx.stroke();
    if (close) {
      ctx.setLineDash([1.2, 2.8]);
      ctx.strokeStyle = ink("fg", 0.42 * alpha);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "butt";
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

/** A deep notch cut across both tyre lines at (x, y), heading `ang`: knocked out of the tread, then cut bright. */
function drawNotch(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, ang: number, gauge: number, alpha: number, glow: number) {
  const nx = -Math.sin(ang);
  const ny = Math.cos(ang);
  const w = gauge * 1.45;
  const a = f.project(x - nx * w, y - ny * w);
  const b = f.project(x + nx * w, y + ny * w);
  const c = f.project(x, y);
  if (!a || !b || !c) return;
  if (glow > 0.01) {
    const r = Math.max(14, Math.hypot(b.x - a.x, b.y - a.y) * 0.9);
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
    g.addColorStop(0, ink("fg", 0.22 * glow * alpha));
    g.addColorStop(1, ink("fg", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = ink("bg", 0.9 * alpha);
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = ink("fg", (0.6 + 0.4 * glow) * alpha);
  ctx.lineWidth = 1.6 + glow * 0.6;
  ctx.stroke();
}

/**
 * The marker where the road forks, the point the run went back to: a small flag on a pole planted on its
 * spot, in screen space so it reads the same from low down and from above. No number on it.
 */
export function drawStone(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  if (alpha <= 0.01) return;
  const p = f.project(FORK_POINT[0], FORK_POINT[1]);
  if (!p) return;
  const phone = f.viewport.phone;
  const h = clamp(p.k * 0.35, phone ? 16 : 18, phone ? 20 : 24);
  const x = p.x;
  const y = p.y;
  // The spot on the ground: a small ring where the pole stands.
  ctx.beginPath();
  ctx.ellipse(x, y, 4.2, 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink("bg", alpha);
  ctx.fill();
  ctx.strokeStyle = ink("fg", 0.6 * alpha);
  ctx.lineWidth = 1;
  ctx.stroke();
  // The pole.
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - h);
  ctx.strokeStyle = ink("fg", 0.85 * alpha);
  ctx.lineWidth = 1.2;
  ctx.lineCap = "round";
  ctx.stroke();
  // The flag, a pennant off the top of the pole, away from the camps (to the left).
  ctx.beginPath();
  ctx.moveTo(x, y - h);
  ctx.lineTo(x - h * 0.55, y - h * 0.82);
  ctx.lineTo(x, y - h * 0.62);
  ctx.closePath();
  ctx.fillStyle = ink("fg", 0.85 * alpha);
  ctx.fill();
}

/* ---------- this beat ---------- */

/** The notches, on TRACKS: the words Rover wrote as Alice just past the stone, and the rollback at it. */
const NOTCHES: readonly { l: number; rover: boolean }[] = [
  { l: TRACKS_FORK_L + 0.75, rover: true },
  { l: TRACKS_FORK_L - 0.35, rover: false },
];

/** When the rover, driving back, reaches a length along TRACKS (inverts tracksL by bisection; it falls monotonically). */
function passTime(l: number) {
  let lo: number = M.drive[0];
  let hi: number = M.drive[1];
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (tracksL(m) > l) lo = m;
    else hi = m;
  }
  return hi;
}
const LIFT_AT = NOTCHES.map((n) => passTime(n.l));
const LIFT_SPAN = 0.14;

/** The rover's heading when it is home beside Alice's tent (the night starts from it). */
export const TRACKS_HOME = (() => {
  const q = at(TRACKS, 0.05);
  return { x: q.x, y: q.y, ang: q.ang + Math.PI };
})();

/* ---------- the record cards ---------- */

/** The record each mark lifts into, from facts.ts (never typed here). */
const recordOf = (op: string) => records.find((r) => r.op === op)!;
type Rec = (typeof records)[number];
const authorOf = (r: Rec): string | undefined => r.fields.find(([k]) => k === "author")?.[1];

/** A card's ink: Rover's violet edge for the words it wrote as Alice, plain for the rollback, faint for the other run. */
type Tone = "violet" | "fg" | "muted";

type Card = {
  rec: Rec;
  tone: Tone;
  /** Ground point of the mark it lifts from. */
  x: number;
  y: number;
  /** The side it would rather stand on (-1 left, 1 right) and lift toward (-1 up, 1 down). */
  side: -1 | 1;
  dir: -1 | 1;
};

/** Card metrics: type size, line height, padding. Never below 12 px on phone; a card wraps instead. */
const CARD = {
  desktop: { px: 12.5, lh: 17, padX: 12, padY: 7, gap: 14, off: 26 },
  phone: { px: 12, lh: 16, padX: 10, padY: 6, gap: 12, off: 18 },
} as const;
/** The least room between a card and the frame's edges, the copy, and anything it must not cover. */
const EDGE = 12;

type Rect = { x: number; y: number; w: number; h: number };

/** One card's lines and its size: op and outcome on one line, the author under them; op over outcome when narrow. */
function cardLines(ctx: CanvasRenderingContext2D, f: Frame, rec: Rec, room: number) {
  const m = f.viewport.phone ? CARD.phone : CARD.desktop;
  ctx.font = FONT.mono(m.px);
  const sp = ctx.measureText(" ").width;
  const opW = ctx.measureText(rec.op).width;
  const outW = ctx.measureText(rec.outcome).width;
  const author = authorOf(rec);
  const authorW = author ? ctx.measureText(author).width : 0;
  const oneLine = opW + 2 * sp + outW;
  const wrap = oneLine + 2 * m.padX > room;
  const rows: { text: string; part: "op" | "outcome" | "author"; x: number }[][] = wrap
    ? [[{ text: rec.op, part: "op", x: 0 }], [{ text: rec.outcome, part: "outcome", x: 0 }]]
    : [[{ text: rec.op, part: "op", x: 0 }, { text: rec.outcome, part: "outcome", x: opW + 2 * sp }]];
  if (author) rows.push([{ text: author, part: "author", x: 0 }]);
  const tw = Math.max(wrap ? Math.max(opW, outW) : oneLine, authorW);
  return { rows, w: Math.ceil(tw) + 2 * m.padX, h: rows.length * m.lh + 2 * m.padY, m };
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });

/** The room the cards may use: the map, inside the frame by EDGE, below the copy on phone and right of it on desktop. */
function roomOf(f: Frame): Rect {
  const { width: W, height: H, phone, quiet: q } = f.viewport;
  const has = q.w > 1 && q.h > 1;
  const left = !phone && has ? q.x + q.w + EDGE : EDGE;
  const top = phone && has ? q.y + q.h + EDGE : EDGE;
  return { x: left, y: top, w: Math.max(0, W - EDGE - left), h: Math.max(0, H - EDGE - top) };
}

/** What a card must not cover: each camp's tent and name, the flag at the fork, and the rover at home. */
function obstaclesOf(ctx: CanvasRenderingContext2D, f: Frame): Rect[] {
  const out: Rect[] = [];
  const phone = f.viewport.phone;
  const px = phone ? 14 : 15;
  ctx.font = FONT.mono(px);
  for (const id of CAMP_ORDER) {
    const camp = CAMPS[id];
    const p = f.project(camp.x, camp.y);
    if (!p) continue;
    const r = campUnit(f, p.k);
    out.push({ x: p.x - 1.5 * r, y: p.y - 1.5 * r, w: 3 * r, h: 2.2 * r });
    const w = ctx.measureText(NAMES[id]).width;
    const tx = p.x + camp.side * (2.15 * r + 6);
    const ty = p.y + 0.15 * r;
    out.push({ x: camp.side < 0 ? tx - w : tx, y: ty - px * 0.75, w, h: px * 1.5 });
  }
  const st = f.project(FORK_POINT[0], FORK_POINT[1]);
  if (st) out.push({ x: st.x - 16, y: st.y - 26, w: 22, h: 30 });
  const home = f.project(TRACKS_HOME.x, TRACKS_HOME.y);
  if (home) out.push({ x: home.x - 18, y: home.y - 22, w: 36, h: 36 });
  return out;
}

/** Points along every line the map draws in this beat (roads, the fork, both runs' tracks): a card keeps off them. */
let linePoints: Vec2[] | null = null;
function lineDots(): readonly Vec2[] {
  const paths: Path[] = [...ROADS.town, ...ROADS.pod, ROADS.trunk, ROADS.branch0, ROADS.branch1, OTHER, SKID];
  linePoints ??= paths.flatMap((p) => sample(p, 0, p.total, 0.25));
  return linePoints;
}

type Placed = { card: Card; rect: Rect; ax: number; ay: number; lines: ReturnType<typeof cardLines> };

/**
 * Where each card stands once lifted: tried on each side of its mark, up and down, and the one that stays in
 * the room, clear of the camps, the flag and the cards already placed, and nearest its own preferred side,
 * wins. Placed from the cards' final geometry, so a card never changes sides while it lifts.
 */
function placeCards(ctx: CanvasRenderingContext2D, f: Frame, cards: readonly Card[]): Placed[] {
  const room = roomOf(f);
  const obstacles = obstaclesOf(ctx, f).map((o) => grow(o, 8));
  const dots: { x: number; y: number }[] = [];
  for (const [x, y] of lineDots()) {
    const p = f.project(x, y);
    if (p) dots.push(p);
  }
  const placed: Placed[] = [];
  for (const card of cards) {
    const a = f.project(card.x, card.y);
    if (!a) continue;
    const lines = cardLines(ctx, f, card.rec, room.w);
    const { w, h, m } = lines;
    let best: { rect: Rect; score: number } | null = null;
    for (const side of [card.side, -card.side as -1 | 1]) {
      for (const dir of [card.dir, -card.dir as -1 | 1]) {
        for (const reach of [1, 1.6, 2.4, 3.4, 4.6, 6]) {
          for (const slide of [0, 0.5, 1, 1.5, 2]) {
            const off = m.off * reach;
            const x = side < 0 ? a.x - off * 0.7 - w * (1 - slide * 0.5) : a.x + off * 0.7 - (w * slide * 0.5);
            const y = dir < 0 ? a.y - off - h : a.y + off;
            const rect = { x, y, w, h };
            const inside = overlap(rect, room);
            let score = (w * h - inside) * 50;
            for (const o of obstacles) score += overlap(rect, o) * 20;
            for (const q of placed) score += overlap(grow(rect, m.gap), q.rect) * 40;
            const near = grow(rect, 3);
            for (const d of dots) if (d.x > near.x && d.x < near.x + near.w && d.y > near.y && d.y < near.y + near.h) score += 30;
            score += (reach - 1) * 160 + slide * 50 + (side !== card.side ? 150 : 0) + (dir !== card.dir ? 150 : 0);
            if (!best || score < best.score) best = { rect, score };
          }
        }
      }
    }
    if (!best) continue;
    // Never outside the room, whatever the score said.
    const r = best.rect;
    r.x = clamp(r.x, room.x, Math.max(room.x, room.x + room.w - r.w));
    r.y = clamp(r.y, room.y, Math.max(room.y, room.y + room.h - r.h));
    placed.push({ card, rect: r, ax: a.x, ay: a.y, lines });
  }
  return placed;
}

/** One card, lifting from its mark (lift 0) to its place (lift 1), with a hairline back to the mark. */
function drawCard(ctx: CanvasRenderingContext2D, pl: Placed, lift: number, alpha: number) {
  if (lift <= 0.01 || alpha <= 0.01) return;
  const e = 1 - (1 - lift) * (1 - lift);
  const a = alpha * smooth(0, 0.5, lift);
  const { rect, ax, ay, lines, card } = pl;
  const { m } = lines;
  // It rises out of the mark: from part way there to its place.
  const cx = lerp(lerp(rect.x, ax - rect.w / 2, 0.5), rect.x, e);
  const cy = lerp(lerp(rect.y, ay - rect.h / 2, 0.5), rect.y, e);
  const { w, h } = rect;
  // A hairline from the mark to the card's nearest point.
  const nx = clamp(ax, cx, cx + w);
  const ny = clamp(ay, cy, cy + h);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(nx, ny);
  ctx.strokeStyle = ink("fg", 0.4 * a);
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(ax, ay, 2, 0, Math.PI * 2);
  ctx.fillStyle = ink(card.tone === "violet" ? "violet" : "fg", 0.8 * a);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(cx, cy, w, h, 6);
  ctx.fillStyle = ink("bg", 0.94 * a);
  ctx.fill();
  const muted = card.tone === "muted";
  ctx.strokeStyle = ink(muted ? "line-strong" : "fg", (muted ? 0.9 : 0.35) * a);
  ctx.lineWidth = 1;
  ctx.stroke();
  if (card.tone === "violet") {
    ctx.beginPath();
    ctx.moveTo(cx + 0.5, cy + 6);
    ctx.lineTo(cx + 0.5, cy + h - 6);
    ctx.strokeStyle = ink("violet", a);
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.font = FONT.mono(m.px);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  lines.rows.forEach((row, i) => {
    for (const cell of row) {
      const name =
        cell.part === "author" ? "violet" : muted ? (cell.part === "op" ? "fg-2" : "muted") : cell.part === "op" ? "fg" : "fg-2";
      ctx.fillStyle = ink(name, a);
      ctx.fillText(cell.text, cx + m.padX + cell.x, cy + m.padY + m.lh * (i + 0.5));
    }
  });
}

/* ---------- the other run: tracks to a closed gate, and a short skid back ---------- */

/** A different run's tracks (the release runs), off to one side of the valley, ending at a closed gate. */
const OTHER: Path = route_([
  [-3.3, 5.6],
  [-2.9, 4.4],
  [-2.6, 3.2],
]);
const OTHER_GATE = at(OTHER, OTHER.total);
/** The skid: the tyres back away from the gate a short way, a little crooked. */
const SKID: Path = route_([
  [OTHER_GATE.x, OTHER_GATE.y],
  [OTHER_GATE.x - 0.05, OTHER_GATE.y + 0.35],
  [OTHER_GATE.x - 0.18, OTHER_GATE.y + 0.62],
]);
function route_(pts: Vec2[]): Path {
  return spline(pts, 0.06);
}

function drawGate(ctx: CanvasRenderingContext2D, f: Frame, alpha: number) {
  const g = OTHER_GATE;
  const nx = -Math.sin(g.ang);
  const ny = Math.cos(g.ang);
  const w = 0.42;
  const fwd = 0.12;
  const a = f.project(g.x - nx * w + Math.cos(g.ang) * fwd, g.y - ny * w + Math.sin(g.ang) * fwd);
  const b = f.project(g.x + nx * w + Math.cos(g.ang) * fwd, g.y + ny * w + Math.sin(g.ang) * fwd);
  if (!a || !b) return;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = ink("fg", 0.7 * alpha);
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const q of [a, b]) {
    ctx.beginPath();
    ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = ink("fg", 0.7 * alpha);
    ctx.fill();
  }
}

/* The three lights on the roads above, sorted by who wrote them (facts.ts authors, in order). Each is at
   `atRest` of its road at the beat's rest, so the still frame shows all three in flight. */
const AUTHOR_KIND: Record<(typeof authors)[number], LightKind> = {
  "agent:carol": "team",
  "auditor-as:alice": "claimByRover",
  auditor: "byRover",
};
const LIGHTS: readonly { author: (typeof authors)[number]; from: CampId; to: CampId; atRest: number }[] = [
  { author: "agent:carol", from: "carol", to: "alice", atRest: 0.42 },
  { author: "auditor-as:alice", from: "alice", to: "bob", atRest: 0.58 },
  { author: "auditor", from: "alice", to: "carol", atRest: 0.22 },
];
const LIGHT_PATHS = LIGHTS.map((light) => route(light.from, light.to, "town")!);
/** Story time a light takes to cross its road. */
const LIGHT_S = 0.9;

/** 0..1 how much of this beat's marks show at s: they go before the night (MOMENTS.record.out). */
const shownAt = (s: number) => smooth(BEAT.from - 0.05, BEAT.from + 0.2, s) * (1 - smooth(M.out[0], M.out[1], s));
/** The other run's refusal lifts once the rover is home. */
const OTHER_LIFT = [M.drive[1] - 0.12, M.drive[1] + 0.04] as const;
/** Shortest signed turn from a to b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export const tracksLayer: Layer = {
  id: "tracks",
  span: [BEAT.from, M.out[1]],
  update(f) {
    const s = f.s;
    const vis = shownAt(s);

    // The rover turns round where the rewind left it and drives back up its own tracks to Alice's camp.
    const l = tracksL(s);
    const q = at(TRACKS, l);
    const start = at(TRACKS, TRACKS_START_L);
    const round = smooth(BEAT.from + 0.02, M.drive[0] + 0.08, s);
    const r = f.rover;
    r.path = TRACKS;
    r.l = l;
    r.x = q.x;
    r.y = q.y;
    r.ang = s < M.drive[0] ? start.ang + turn(start.ang, start.ang + Math.PI) * round : q.ang + Math.PI;
    r.lift = 0;
    r.alpha = 1;
    r.live = true;
    r.reverse = false;
    r.beam = 0.6;

    // Rover writes as Alice in this run: her lantern keeps the thin violet rim.
    f.camps.alice.rim = Math.max(f.camps.alice.rim, vis);

    LIGHTS.forEach((light, i) => {
      const path = LIGHT_PATHS[i]!;
      const t0 = BEAT.rest - light.atRest * LIGHT_S;
      const u = clamp((s - t0) / LIGHT_S);
      if (u <= 0 || u >= 1) return;
      const alpha = vis * smooth(0, 0.08, u) * (1 - smooth(0.9, 1, u));
      f.lights.push({ path, l: path.total * u, kind: AUTHOR_KIND[light.author], alpha });
    });
  },
  draw(ctx, f) {
    const s = f.s;
    const vis = shownAt(s);
    if (vis <= 0.01) return;
    const gauge = gaugeAt(f, FORK_POINT[0], FORK_POINT[1]);
    // The other run first, faint: its tracks, the closed gate, the skid, and its refusal.
    const other = 0.55 * vis;
    drawTyres(ctx, f, sample(OTHER, 0, OTHER.total - 0.05), gauge, other);
    drawTyres(ctx, f, sample(SKID, 0, SKID.total), gauge, other * 0.8);
    drawGate(ctx, f, vis);
    const otherLift = smooth(OTHER_LIFT[0], OTHER_LIFT[1], s);

    const marks = NOTCHES.map((n) => ({ n, p: at(TRACKS, n.l) }));
    const lifts = LIFT_AT.map((t) => smooth(t, t + LIFT_SPAN, s));
    marks.forEach(({ p }, i) => {
      const t = LIFT_AT[i]!;
      // The cut brightens as the rover passes over it, then settles a little.
      const glow = smooth(t - 0.06, t, s) * (1 - 0.5 * smooth(t + 0.05, t + 0.2, s));
      drawNotch(ctx, f, p.x, p.y, p.ang, gauge, vis, glow);
    });

    // The cards: the words Rover wrote as Alice lift down and away below the fork, the rollback up above it,
    // and the other run's refusal beside its gate. Placed together so none covers another or a camp.
    const cards: Card[] = [
      ...marks.map(({ n, p }): Card => ({
        rec: recordOf(n.rover ? "replace_generation" : "rollback"),
        tone: n.rover ? "violet" : "fg",
        x: p.x,
        y: p.y,
        side: -1,
        dir: n.rover ? 1 : -1,
      })),
      { rec: recordOf("override_tool_result"), tone: "muted", x: OTHER_GATE.x, y: OTHER_GATE.y, side: 1, dir: 1 },
    ];
    const placed = placeCards(ctx, f, cards);
    const liftOf = (c: Card) => (c.tone === "muted" ? otherLift : lifts[cards.indexOf(c)]!);
    for (const pl of placed) drawCard(ctx, pl, liftOf(pl.card), vis);
  },
};
