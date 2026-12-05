/*
 * The tracks layer, the `record` beat. "It keeps the receipts."
 *
 * Right after the rewind, from the same view above the fork: the car backs up its own tracks to the seat camp,
 * still facing down them, so its heading carries straight on from the rewind with no turn, and its lamps light
 * the tread it has just passed. Where the run was touched the tread has a notch. As the car passes a notch it
 * brightens and lifts off the ground as a card of the record, in Plex Mono, with the strings from facts.ts
 * records (generic: no run, no agent named), in the order the car meets them:
 *
 * - just past the stone on the road the run took: "replace_generation  applied" over "auditor-as:<id>", with
 *   Rover's violet edge and the violet-cored light of Rover writing as an agent;
 * - at the fork: "rollback  applied";
 * - up the trunk: "override_tool_result  rejected", drawn hollow. Its notch is only a dent, no light leaves it,
 *   and as the car rolls over it the beam flickers and goes out for a moment: a move the run's checks turned down.
 *
 * On the roads above, three lights are in flight, one per author (facts.ts authors; the colour law in draw.ts):
 * the team's plain white (agent:<id>), Rover writing as an agent with a violet core (auditor-as:<id>), and Rover
 * as itself in solid violet (auditor). Each one's short track lifts off its road into a small card of authors,
 * beside its label, so every colour on the map has its author written next to it. No captions: the sentence
 * says what they are.
 *
 * Phone: the record cards stack in the frame's empty foot, each with a hairline up to its notch.
 * Everything here fades out over MOMENTS.record.out, as the camera starts to lift. At MOMENTS.record.drive[1]
 * the car stands at STUDY_FROM (RECORD_END), where the study takes it.
 *
 * Also shared with the rewind layer: the tyre-track drawing and the marker at the fork (a small flag).
 * Under reduced motion the still is the rest: the car home, every record lifted, the lights mid-road.
 */
import { authors, authorsPlain, records } from "@/lib/facts";

import { campUnit, FONT, ink, lightColour, type TokenName } from "../draw";
import type { Frame, Layer, LightKind } from "../frame";
import { clamp, lerp, smooth } from "../math";
import { beatById, MOMENTS, RELEASED, tracksL } from "../story";
import { at, CAMP_ORDER, type CampId, CAMPS, FORK_POINT, type Path, ROADS, route, TRACKS, TRACKS_FORK_L, type Vec2 } from "../world";

const BEAT = beatById("record");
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

/**
 * A notch cut across both tyre lines at (x, y), heading `ang`. Applied: knocked out of the tread, then cut
 * bright, with a glow as the car passes. Rejected (`dent`): only a shallow grey dent in the tread, no light.
 */
function drawNotch(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  x: number,
  y: number,
  ang: number,
  gauge: number,
  alpha: number,
  glow: number,
  dent = false,
) {
  const nx = -Math.sin(ang);
  const ny = Math.cos(ang);
  const w = gauge * 1.45;
  const a = f.project(x - nx * w, y - ny * w);
  const b = f.project(x + nx * w, y + ny * w);
  const c = f.project(x, y);
  if (!a || !b || !c) return;
  ctx.lineCap = "round";
  ctx.setLineDash([]);
  if (dent) {
    // The tread knocked out, and a hollow grey outline where the cut would be: nothing was written there.
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = ink("bg", 0.9 * alpha);
    ctx.lineWidth = 6;
    ctx.stroke();
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const h = 2.2;
    ctx.beginPath();
    ctx.moveTo(a.x - uy * h, a.y + ux * h);
    ctx.lineTo(b.x - uy * h, b.y + ux * h);
    ctx.lineTo(b.x + uy * h, b.y - ux * h);
    ctx.lineTo(a.x + uy * h, a.y - ux * h);
    ctx.closePath();
    ctx.strokeStyle = ink("muted", 0.75 * alpha);
    ctx.lineWidth = 1;
    ctx.stroke();
    return;
  }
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

type OpName = (typeof records)[number]["op"];

/**
 * The notches on TRACKS, in the order the car meets them backing up: the words Rover wrote as an agent just
 * past the stone, the rollback at the fork, and the refused move up the trunk.
 */
const NOTCHES: readonly { l: number; op: OpName; side: -1 | 1; dir: -1 | 1 }[] = [
  { l: TRACKS_FORK_L + 0.75, op: "replace_generation", side: 1, dir: 1 },
  { l: TRACKS_FORK_L - 0.35, op: "rollback", side: -1, dir: 1 },
  { l: TRACKS_FORK_L * 0.42, op: "override_tool_result", side: -1, dir: -1 },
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

/** Where the record beat leaves the car: STUDY_FROM, facing down its tracks (the study takes it from here). */
export const RECORD_END = (() => {
  const q = at(TRACKS, 0);
  return { x: q.x, y: q.y, ang: q.ang };
})();

/* ---------- the record cards ---------- */

type Rec = (typeof records)[number];
/** The record each notch lifts into, from facts.ts (never typed here). */
const recordOf = (op: OpName): Rec => records.find((r) => r.op === op)!;
/* The author row in plain words (facts.ts authorsPlain), never the label's <id> placeholder. */
const authorOf = (r: Rec): string | undefined => {
  const a = r.fields.find(([k]) => k === "author")?.[1] as (typeof authors)[number] | undefined;
  return a ? authorsPlain[a] : undefined;
};
const reasonOf = (r: Rec): string | undefined => r.fields.find(([k]) => k === "reason")?.[1];
const refused = (r: Rec) => r.outcome === "rejected";

/** A card's look: Rover's violet edge where it wrote as an agent, plain, hollow for a refused move, or the authors. */
type Tone = "violet" | "fg" | "hollow" | "authors";

/** One cell of a card's row. `glyph` draws a light of that kind before the text. */
type Cell = { text: string; ink: TokenName; x: number; glyph?: LightKind };

type Card = {
  key: string;
  tone: Tone;
  /** The rows, before measuring. */
  build: (ctx: CanvasRenderingContext2D, f: Frame, room: number) => Lines;
  /** Screen point it lifts from and its hairline returns to (null: no hairline, as for the authors). */
  anchor: { x: number; y: number } | null;
  /** The side it would rather stand on (-1 left, 1 right) and lift toward (-1 up, 1 down). */
  side: -1 | 1;
  dir: -1 | 1;
};

type Metrics = { px: number; lh: number; padX: number; padY: number; gap: number; off: number; glyph: number };
type Lines = { rows: Cell[][]; w: number; h: number; m: Metrics };

/** Card metrics: type size (13 px at least on phone), line height, padding, the glyph's room. */
const CARD = {
  desktop: { px: 13, lh: 18, padX: 12, padY: 7, gap: 14, off: 26, glyph: 22 },
  phone: { px: 13, lh: 18, padX: 10, padY: 6, gap: 10, off: 18, glyph: 20 },
} as const;
/** The least room between a card and the frame's edges, the copy, and anything it must not cover. */
const EDGE = 12;
/** Desktop: the least room between a card and the copy column. */
const COPY_GAP = 64;

type Rect = { x: number; y: number; w: number; h: number };

const metrics = (f: Frame): Metrics => (f.viewport.phone ? CARD.phone : CARD.desktop);

/** A record's lines: op and outcome on one line (op over outcome when narrow), the author under them. */
function recordLines(ctx: CanvasRenderingContext2D, f: Frame, rec: Rec, room: number): Lines {
  const m = metrics(f);
  ctx.font = FONT.mono(m.px);
  const sp = ctx.measureText(" ").width;
  const opW = ctx.measureText(rec.op).width;
  const outW = ctx.measureText(rec.outcome).width;
  const author = authorOf(rec);
  const reason = reasonOf(rec);
  const authorW = Math.max(author ? ctx.measureText(author).width + m.glyph : 0, reason ? ctx.measureText(reason).width : 0);
  const no = refused(rec);
  const opInk: TokenName = no ? "muted" : "fg";
  const outInk: TokenName = no ? "muted" : "fg-2";
  const oneLine = opW + 2 * sp + outW;
  const wrap = oneLine + 2 * m.padX > room;
  const rows: Cell[][] = wrap
    ? [[{ text: rec.op, ink: opInk, x: 0 }], [{ text: rec.outcome, ink: outInk, x: 0 }]]
    : [[{ text: rec.op, ink: opInk, x: 0 }, { text: rec.outcome, ink: outInk, x: opW + 2 * sp }]];
  if (author) rows.push([{ text: author, ink: "violet", x: m.glyph, glyph: AUTHOR_KIND["auditor-as:<id>"] }]);
  if (reason) rows.push([{ text: reason, ink: "muted", x: 0 }]);
  const tw = Math.max(wrap ? Math.max(opW, outW) : oneLine, authorW);
  return { rows, w: Math.ceil(tw) + 2 * m.padX, h: rows.length * m.lh + 2 * m.padY, m };
}

/** The authors' card: one row per author, each with the light of its colour before it. */
function authorLines(ctx: CanvasRenderingContext2D, f: Frame): Lines {
  const m = metrics(f);
  ctx.font = FONT.mono(m.px);
  const rows: Cell[][] = authors.map((a) => [
    { text: authorsPlain[a], ink: a === "agent:<id>" ? "fg-2" : "violet", x: m.glyph, glyph: AUTHOR_KIND[a] },
  ]);
  const tw = Math.max(...authors.map((a) => ctx.measureText(authorsPlain[a]).width)) + m.glyph;
  return { rows, w: Math.ceil(tw) + 2 * m.padX, h: rows.length * m.lh + 2 * m.padY, m };
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });

/** The room the cards may use: the map, inside the frame by EDGE, below the copy on phone and right of it on desktop. */
function roomOf(f: Frame): Rect {
  const { width: W, height: H, phone, quiet: q } = f.viewport;
  const has = q.w > 1 && q.h > 1;
  // Desktop: a wide margin from the copy column, so a card never reads as part of the sentence.
  const left = !phone && has ? q.x + q.w + COPY_GAP : EDGE;
  const top = phone && has ? q.y + q.h + EDGE : EDGE;
  return { x: left, y: top, w: Math.max(0, W - EDGE - left), h: Math.max(0, H - EDGE - top) };
}

/** What a card must not cover: each camp's tent, the notches, the flag at the fork, the rover at home. */
function obstaclesOf(f: Frame): Rect[] {
  const out: Rect[] = [];
  for (const id of CAMP_ORDER) {
    const camp = CAMPS[id];
    const p = f.project(camp.x, camp.y);
    if (!p) continue;
    const r = campUnit(f, p.k);
    out.push({ x: p.x - 1.6 * r, y: p.y - 1.6 * r, w: 3.2 * r, h: 2.4 * r });
  }
  for (const n of NOTCHES) {
    const q = at(TRACKS, n.l);
    const m = f.project(q.x, q.y);
    if (m) out.push({ x: m.x - 24, y: m.y - 24, w: 48, h: 48 });
  }
  const st = f.project(FORK_POINT[0], FORK_POINT[1]);
  if (st) out.push({ x: st.x - 16, y: st.y - 26, w: 22, h: 30 });
  const home = f.project(RECORD_END.x, RECORD_END.y);
  if (home) out.push({ x: home.x - 22, y: home.y - 26, w: 44, h: 44 });
  return out;
}

/** Points along every line the map draws in this beat (roads, the fork, both runs' tracks): a card keeps off them. */
let linePoints: Vec2[] | null = null;
function lineDots(): readonly Vec2[] {
  const paths: Path[] = [...ROADS.town, ...ROADS.pod, ROADS.trunk, ROADS.branch0, ROADS.branch1];
  linePoints ??= paths.flatMap((p) => sample(p, 0, p.total, 0.25));
  return linePoints;
}

type Placed = { card: Card; rect: Rect; lines: Lines };

/** The best spot for one card around its anchor, scored against the room, the obstacles, the lines and `taken`. */
function placeOne(card: Card, lines: Lines, room: Rect, obstacles: readonly Rect[], dots: readonly { x: number; y: number }[], taken: readonly Rect[]): Rect {
  const { w, h, m } = lines;
  const a = card.anchor ?? { x: room.x + room.w / 2, y: room.y + room.h / 2 };
  let best: { rect: Rect; score: number } | null = null;
  for (const side of [card.side, -card.side as -1 | 1]) {
    for (const dir of [card.dir, -card.dir as -1 | 1]) {
      for (const reach of [1, 1.6, 2.4, 3.4, 4.6, 6, 8]) {
        for (const slide of [0, 0.5, 1, 1.5, 2]) {
          const off = m.off * reach;
          const x = side < 0 ? a.x - off * 0.7 - w * (1 - slide * 0.5) : a.x + off * 0.7 - w * slide * 0.5;
          const y = dir < 0 ? a.y - off - h : a.y + off;
          const rect = { x, y, w, h };
          let score = (w * h - overlap(rect, room)) * 50;
          for (const o of obstacles) score += overlap(rect, o) * 20;
          for (const q of taken) score += overlap(grow(rect, m.gap), q) * 40;
          // Clear of every road's line and of the tyre tracks either side of it.
          const near = grow(rect, 12);
          for (const d of dots) if (d.x > near.x && d.x < near.x + near.w && d.y > near.y && d.y < near.y + near.h) score += 30;
          score += (reach - 1) * 160 + slide * 50 + (side !== card.side ? 150 : 0) + (dir !== card.dir ? 150 : 0);
          if (!best || score < best.score) best = { rect, score };
        }
      }
    }
  }
  const r = best!.rect;
  // Never outside the room, whatever the score said.
  r.x = clamp(r.x, room.x, Math.max(room.x, room.x + room.w - r.w));
  r.y = clamp(r.y, room.y, Math.max(room.y, room.y + room.h - r.h));
  return r;
}

/**
 * Where each card stands once lifted, from the cards' final geometry, so a card never changes sides while it
 * lifts. Phone: the map leaves the foot of the frame empty, so the record cards stand there, stacked in the
 * order of their notches up the screen, each with its hairline up to its notch; the authors' card then takes
 * the best place left. Desktop (or a phone foot too small): every card tried round its anchor.
 */
function placeCards(ctx: CanvasRenderingContext2D, f: Frame, cards: readonly Card[]): Placed[] {
  const room = roomOf(f);
  const obstacles = obstaclesOf(f).map((o) => grow(o, 8));
  const dots: { x: number; y: number }[] = [];
  for (const [x, y] of lineDots()) {
    const p = f.project(x, y);
    if (p) dots.push(p);
  }
  const sized = cards.map((card) => ({ card, lines: card.build(ctx, f, room.w) }));
  const placed: Placed[] = [];
  if (f.viewport.phone) {
    const stack = sized.filter((c) => c.card.anchor);
    const lowest = Math.max(...obstacles.map((o) => o.y + o.h), ...dots.map((d) => d.y));
    const gap = CARD.phone.gap;
    const total = stack.reduce((sum, c) => sum + c.lines.h, 0) + gap * (stack.length - 1);
    let y = room.y + room.h - total;
    if (y > lowest + 10) {
      // The higher a notch on screen, the higher its card, alternating sides so the hairlines pass behind.
      stack.sort((p, q) => p.card.anchor!.y - q.card.anchor!.y);
      stack.forEach(({ card, lines }, i) => {
        const x = i % 2 === 0 ? room.x + room.w - lines.w : room.x;
        placed.push({ card, rect: { x, y, w: lines.w, h: lines.h }, lines });
        y += lines.h + gap;
      });
      for (const { card, lines } of sized.filter((c) => !c.card.anchor)) {
        const rect = placeOne(card, lines, { ...room, h: room.y + room.h - total - room.y - gap }, obstacles, dots, placed.map((p) => p.rect));
        placed.push({ card, rect, lines });
      }
      return placed;
    }
  }
  for (const { card, lines } of sized) {
    const rect = placeOne(card, lines, room, obstacles, dots, placed.map((p) => p.rect));
    placed.push({ card, rect, lines });
  }
  return placed;
}

/** A light's glyph in a card: a short track behind it (to its left) and its head, coloured by draw.ts lightColour. */
function drawGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, kind: LightKind, alpha: number, phone: boolean, trail = 12) {
  const c = lightColour(kind);
  const r = phone ? 2.8 : 3.2;
  const a = alpha * c.alpha;
  if (trail > 0.5) {
    const g = ctx.createLinearGradient(x - trail, y, x, y);
    g.addColorStop(0, ink(c.ring, 0));
    g.addColorStop(1, ink(c.ring, 0.45 * a));
    ctx.beginPath();
    ctx.moveTo(x - trail, y);
    ctx.lineTo(x, y);
    ctx.strokeStyle = g;
    ctx.lineWidth = r * 0.9;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(x, y, r * 2, 0, Math.PI * 2);
  ctx.fillStyle = ink(c.ring, 0.12 * a);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = ink(c.ring, a);
  ctx.fill();
  if (c.core !== c.ring) {
    ctx.beginPath();
    ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
    ctx.fillStyle = ink(c.core, a);
    ctx.fill();
  }
}

/** The card's box: page-coloured; violet edge, or hollow (dashed grey outline) for a refused move. */
function drawBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, tone: Tone, a: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 6);
  ctx.fillStyle = ink("bg", (tone === "hollow" ? 0.7 : 0.94) * a);
  ctx.fill();
  if (tone === "hollow") ctx.setLineDash([3, 3]);
  ctx.strokeStyle = ink(tone === "hollow" ? "muted" : "fg", (tone === "hollow" ? 0.6 : 0.35) * a);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);
  if (tone === "violet") {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, y + 6);
    ctx.lineTo(x + 0.5, y + h - 6);
    ctx.strokeStyle = ink("violet", a);
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

/** The hairline from a notch to its card's nearest point: solid, or dashed grey with no dot for a refused move. */
function drawHairline(ctx: CanvasRenderingContext2D, pl: Placed, cx: number, cy: number, a: number) {
  const { card, rect } = pl;
  const an = card.anchor;
  if (!an) return;
  const nx = clamp(an.x, cx, cx + rect.w);
  const ny = clamp(an.y, cy, cy + rect.h);
  const hollow = card.tone === "hollow";
  ctx.beginPath();
  ctx.moveTo(an.x, an.y);
  ctx.lineTo(nx, ny);
  ctx.strokeStyle = ink(hollow ? "muted" : "fg", (hollow ? 0.45 : 0.4) * a);
  ctx.lineWidth = 1;
  ctx.setLineDash(hollow ? [2, 3] : []);
  ctx.stroke();
  ctx.setLineDash([]);
  if (hollow) return;
  ctx.beginPath();
  ctx.arc(an.x, an.y, 2, 0, Math.PI * 2);
  ctx.fillStyle = ink(card.tone === "violet" ? "violet" : "fg", 0.8 * a);
  ctx.fill();
}

/** Where a card stands while it lifts from its mark (lift 0) to its place (lift 1). */
function liftedAt(pl: Placed, lift: number) {
  const e = 1 - (1 - lift) * (1 - lift);
  const { rect, card } = pl;
  const an = card.anchor ?? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  return {
    x: lerp(lerp(rect.x, an.x - rect.w / 2, 0.5), rect.x, e),
    y: lerp(lerp(rect.y, an.y - rect.h / 2, 0.5), rect.y, e),
  };
}

/** A card's rows; each row shows at `rowAlpha(i)` of the card's alpha. */
function drawRows(ctx: CanvasRenderingContext2D, f: Frame, pl: Placed, cx: number, cy: number, a: number, rowAlpha: (i: number) => number, glyphs = true) {
  const { m, rows } = pl.lines;
  ctx.font = FONT.mono(m.px);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  rows.forEach((row, i) => {
    const ra = a * rowAlpha(i);
    if (ra <= 0.01) return;
    const y = cy + m.padY + m.lh * (i + 0.5);
    for (const cell of row) {
      if (cell.glyph && glyphs) drawGlyph(ctx, cx + m.padX + m.glyph - 9, y, cell.glyph, ra, f.viewport.phone);
      ctx.fillStyle = ink(cell.ink, ra);
      ctx.fillText(cell.text, cx + m.padX + cell.x, y);
    }
  });
}

/* ---------- the three lights, one per author ---------- */

/* The lights on the roads above, one per author (facts.ts authors, in order). Each is at `atRest` of its road
   at the beat's rest, so the still frame shows all three in flight. */
const AUTHOR_KIND: Record<(typeof authors)[number], LightKind> = {
  "agent:<id>": "team",
  "auditor-as:<id>": "asAgent",
  auditor: "byRover",
};
const LIGHTS: readonly { author: (typeof authors)[number]; from: CampId; to: CampId; atRest: number }[] = [
  { author: "agent:<id>", from: "carol", to: "alice", atRest: 0.42 },
  { author: "auditor-as:<id>", from: "alice", to: "bob", atRest: 0.58 },
  { author: "auditor", from: "alice", to: "carol", atRest: 0.22 },
];
const LIGHT_PATHS = LIGHTS.map((light) => route(light.from, light.to, "town")!);
/** Story time a light takes to cross its road. */
const LIGHT_S = 0.9;
/** The light's place on its road (0..1) at s. */
const lightU = (i: number, s: number) => (s - (BEAT.rest - LIGHTS[i]!.atRest * LIGHT_S)) / LIGHT_S;
/** When each light's short track lifts off its road into the authors' card, and how long it takes. */
const AUTHOR_LIFT = [5.9, 5.96, 6.02] as const;
const AUTHOR_SPAN = 0.1;
/** Ground units of road behind a light that lift as its track. */
const TRACK_LEN = 0.9;

/** The authors' card's anchor: the middle of where the three lights are as they lift. */
function lightsAnchor(f: Frame) {
  let x = 0;
  let y = 0;
  let n = 0;
  LIGHTS.forEach((_, i) => {
    const path = LIGHT_PATHS[i]!;
    const q = at(path, path.total * clamp(lightU(i, AUTHOR_LIFT[i]!)));
    const p = f.project(q.x, q.y);
    if (!p) return;
    x += p.x;
    y += p.y;
    n++;
  });
  return n ? { x: x / n, y: y / n } : null;
}

/** A light's short track as it lifts: the road behind the light at the lift, flown to its row in the card. */
function drawLiftingTrack(ctx: CanvasRenderingContext2D, f: Frame, i: number, to: { x: number; y: number }, lift: number, a: number) {
  if (lift <= 0.01 || lift >= 0.999 || a <= 0.01) return;
  const path = LIGHT_PATHS[i]!;
  const l1 = path.total * clamp(lightU(i, AUTHOR_LIFT[i]!));
  const l0 = Math.max(0, l1 - TRACK_LEN);
  const pts: { x: number; y: number }[] = [];
  for (let l = l0; l <= l1 + 1e-6; l += (l1 - l0) / 10 || 1) {
    const q = at(path, l);
    const p = f.project(q.x, q.y);
    if (p) pts.push(p);
  }
  const head = pts[pts.length - 1];
  if (!head || pts.length < 2) return;
  const e = lift * lift * (3 - 2 * lift);
  // The track flies whole to the glyph's place, straightening and shrinking to a short streak as it goes.
  const kind = AUTHOR_KIND[LIGHTS[i]!.author];
  const c = lightColour(kind);
  ctx.beginPath();
  pts.forEach((p, j) => {
    const u = j / (pts.length - 1);
    const sx = to.x - 12 * (1 - u);
    const x = lerp(p.x, sx, e);
    const y = lerp(p.y, to.y, e);
    if (j === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = ink(c.ring, 0.55 * a * (1 - 0.4 * e));
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  drawGlyph(ctx, lerp(head.x, to.x, e), lerp(head.y, to.y, e), kind, a, f.viewport.phone, 0);
}

/* ---------- the beat ---------- */

/** 0..1 how much of this beat's marks show at s: they go as the camera starts to lift (MOMENTS.record.out). */
const shownAt = (s: number) => smooth(BEAT.from - 0.05, BEAT.from + 0.2, s) * (1 - smooth(M.out[0], M.out[1], s));

/** The refused move's notch: as the car rolls over it, its beam flickers and goes out for a moment. */
const REFUSED_AT = LIFT_AT[NOTCHES.findIndex((n) => refused(recordOf(n.op)))]!;
function beamAt(s: number) {
  const a = REFUSED_AT - 0.035;
  const out = REFUSED_AT + 0.004;
  const back = REFUSED_AT + 0.05;
  if (s < a || s > back) return 1;
  if (s < out) {
    // A few stutters, each a little dimmer, driven by scroll so a still frame is the same every time.
    const u = (s - a) / (out - a);
    const on = Math.sin(u * Math.PI * 9) > -0.2 ? 1 : 0.15;
    return on * (1 - 0.7 * u);
  }
  return smooth(out + 0.012, back, s);
}

export const tracksLayer: Layer = {
  id: "tracks",
  span: [BEAT.from, M.out[1]],
  update(f) {
    const s = f.s;
    const vis = shownAt(s);

    // The seat: Rover writes as this agent, so its lantern keeps the thin violet rim.
    f.camps.alice.rim = Math.max(f.camps.alice.rim, vis);

    // Until the run is back at branch-1's end (the reader rewound it and then scrolled on), the rewind layer
    // drives the rover there; only then does it back up its own tracks to the seat camp, still facing down
    // them as the rewind left it (no turn), its lamps on the tread it has passed.
    if (f.fork >= RELEASED) {
      const l = tracksL(s);
      const q = at(TRACKS, l);
      const r = f.rover;
      r.path = TRACKS;
      r.l = l;
      r.x = q.x;
      r.y = q.y;
      r.ang = q.ang;
      r.lift = 0;
      r.alpha = 1;
      r.reverse = s > M.drive[0] && s < M.drive[1];
      r.beam = 0.6 * beamAt(s);
      r.live = r.beam > 0.02;
    }

    LIGHTS.forEach((light, i) => {
      const path = LIGHT_PATHS[i]!;
      const u = clamp(lightU(i, s));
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

    const marks = NOTCHES.map((n) => ({ n, p: at(TRACKS, n.l), rec: recordOf(n.op) }));
    const lifts = LIFT_AT.map((t) => smooth(t, t + LIFT_SPAN, s));
    marks.forEach(({ p, rec }, i) => {
      const t = LIFT_AT[i]!;
      // The cut brightens as the rover passes over it, then settles a little; a refused move's dent never does.
      const glow = smooth(t - 0.06, t, s) * (1 - 0.5 * smooth(t + 0.05, t + 0.2, s));
      drawNotch(ctx, f, p.x, p.y, p.ang, gauge, vis, glow, refused(rec));
    });

    const cards: Card[] = marks.map(({ n, p, rec }) => ({
      key: n.op,
      tone: refused(rec) ? "hollow" : authorOf(rec) ? "violet" : "fg",
      build: (c, fr, room) => recordLines(c, fr, rec, room),
      anchor: f.project(p.x, p.y),
      side: n.side,
      dir: n.dir,
    }));
    cards.push({
      key: "authors",
      tone: "authors",
      build: (c, fr) => authorLines(c, fr),
      anchor: lightsAnchor(f),
      side: 1,
      dir: -1,
    });
    const placed = placeCards(ctx, f, cards);

    // Hairlines first, so on phone a hairline to a lower card passes behind the cards above it.
    const where = placed.map((pl, i) => {
      const lift = i < marks.length ? lifts[i]! : smooth(AUTHOR_LIFT[0], AUTHOR_LIFT[2] + AUTHOR_SPAN, s);
      return { pl, lift, at: liftedAt(pl, i < marks.length ? lift : 1) };
    });
    for (const { pl, lift, at: c } of where) {
      if (!pl.card.anchor || pl.card.tone === "authors" || lift <= 0.01) continue;
      drawHairline(ctx, pl, c.x, c.y, vis * smooth(0, 0.5, lift));
    }
    for (const { pl, lift, at: c } of where) {
      if (pl.card.tone === "authors") {
        // The authors' card stands still and fills row by row as each light's track lands in it.
        const rowLift = (i: number) => smooth(AUTHOR_LIFT[i]!, AUTHOR_LIFT[i]! + AUTHOR_SPAN, s);
        const boxA = vis * smooth(AUTHOR_LIFT[0] - 0.02, AUTHOR_LIFT[0] + 0.06, s);
        if (boxA <= 0.01) continue;
        drawBox(ctx, c.x, c.y, pl.rect.w, pl.rect.h, "authors", boxA);
        drawRows(ctx, f, pl, c.x, c.y, vis, (i) => smooth(0.7, 1, rowLift(i)));
        const { m } = pl.lines;
        LIGHTS.forEach((_, i) => {
          const to = { x: c.x + m.padX + m.glyph - 9, y: c.y + m.padY + m.lh * (i + 0.5) };
          drawLiftingTrack(ctx, f, i, to, rowLift(i), vis);
        });
        continue;
      }
      if (lift <= 0.01) continue;
      const a = vis * smooth(0, 0.5, lift);
      drawBox(ctx, c.x, c.y, pl.rect.w, pl.rect.h, pl.card.tone, a);
      drawRows(ctx, f, pl, c.x, c.y, a, () => 1);
    }
  },
};
