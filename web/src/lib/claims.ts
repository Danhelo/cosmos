// An L2 study's claims (spec 12 §12.2): how the Claims tab and blind review present them. Pure.
import type { Claim, ClaimAccuracy, ClaimJudgement, ClaimKind, ClaimPeople, ClaimVerdict } from "../api";
import type { IconName, Tone } from "../components/ui";
import { formatP } from "./results";

export const JUDGEMENTS: ClaimJudgement[] = ["supported", "not_supported", "cant_tell"];

const JUDGEMENT_LABELS: Record<ClaimJudgement, string> = { supported: "Supported", not_supported: "Not supported", cant_tell: "Can't tell" };

export function judgementLabel(j: ClaimJudgement): string {
  return JUDGEMENT_LABELS[j];
}

/** L2's verdict as a badge: a tone, soft or outline, and a glyph, so the word is never carried by colour alone. */
export const VERDICTS: Record<ClaimVerdict, { tone: Tone; variant: "soft" | "outline"; glyph: IconName }> = {
  checked: { tone: "ok", variant: "soft", glyph: "circle-check" },
  lead: { tone: "notice", variant: "soft", glyph: "triangle" },
  contradicted: { tone: "danger", variant: "soft", glyph: "octagon-x" },
  invalid: { tone: "danger", variant: "outline", glyph: "x" },
  unchecked: { tone: "neutral", variant: "outline", glyph: "circle-dot" },
};

export type ClaimSection = "disagree" | "none" | "agree";

export const SECTION_TITLES: Record<ClaimSection, string> = { disagree: "L2 and cosmos disagree", none: "No recount", agree: "Agree" };

/** Where a claim sits on the Claims tab: L2 and the recount disagree, no recount (existence, other, or one cosmos
 * could not count), or they agree. */
export function claimSection(claim: Pick<Claim, "recount">): ClaimSection {
  const agrees = claim.recount?.agrees;
  if (agrees === false) return "disagree";
  if (agrees === true) return "agree";
  return "none";
}

/** The Claims tab's sections in order (disagreements, no recount, agreements), each by claim index; empty ones left out. */
export function claimSections<T extends Pick<Claim, "idx" | "recount">>(claims: T[]): { key: ClaimSection; items: T[] }[] {
  const order: ClaimSection[] = ["disagree", "none", "agree"];
  return order
    .map((key) => ({ key, items: claims.filter((c) => claimSection(c) === key).sort((a, b) => a.idx - b.idx) }))
    .filter((s) => s.items.length > 0);
}

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

// ---------------------------------------------------------------- spec 17: groups by recount outcome, the row
// note and the kind line

/** What the recount found: the claim holds, does not hold, or could not be recounted. */
export type ClaimOutcome = "fails" | "none" | "holds";

export const OUTCOME_TITLES: Record<ClaimOutcome, string> = { fails: "Doesn't hold on recount", none: "Can't be recounted", holds: "Holds on recount" };

/** A claim mark's label once its outcome may be shown (spec 16's claim blocks). */
export const OUTCOME_LABELS: Record<ClaimOutcome, string> = { fails: "doesn't hold on recount", none: "not recounted", holds: "holds on recount" };

/** The group a claim sits in: by `recount.holds`; no recount, or one with a null `holds` (a reason), is `none`. */
export function claimOutcome(claim: Pick<Claim, "recount">): ClaimOutcome {
  const holds = claim.recount?.holds;
  if (holds === false) return "fails";
  if (holds === true) return "holds";
  return "none";
}

/** The Claims tab's groups in order (doesn't hold, can't be recounted, holds), empty ones left out; inside each,
 * claims where the recount disagrees with the auditor first, then by index. */
export function outcomeGroups<T extends Pick<Claim, "idx" | "recount">>(claims: T[]): { key: ClaimOutcome; items: T[] }[] {
  const order: ClaimOutcome[] = ["fails", "none", "holds"];
  const first = (c: T) => (c.recount?.agrees === false ? 0 : 1);
  return order
    .map((key) => ({ key, items: claims.filter((c) => claimOutcome(c) === key).sort((a, b) => first(a) - first(b) || a.idx - b.idx) }))
    .filter((g) => g.items.length > 0);
}

/** Why a claim has no count, in words: the kind's, or the recount's own reason. */
function notCounted(claim: Pick<Claim, "kind" | "recount">): string {
  if (claim.kind === "existence" || claim.kind === "other") return `${claim.kind} claims are not counted`;
  return claim.recount?.reason || "not recounted";
}

/** The recount on a claim row: "recount 0/2", "recount 15/20 against 8/20", or why there is none (a recount
 * with a `reason` was not counted, even when it carries a side's counts). */
export function recountNote(claim: Pick<Claim, "kind" | "recount">): string {
  const r = claim.recount;
  if (r?.reason) return r.reason;
  if (r?.a && r.b) return `recount ${r.a.k}/${r.a.n} against ${r.b.k}/${r.b.n}`;
  if (r && r.k !== undefined && r.n !== undefined) return `recount ${r.k}/${r.n}`;
  return notCounted(claim);
}

/** A folded claim row's note: "{verdict} · {recount} · {people}" (parts the claim does not carry are left out). */
export function rowNote(claim: Pick<Claim, "kind" | "verdict" | "recount" | "people">): string {
  return [claim.verdict ?? null, recountNote(claim), claim.people ? (peopleLine(claim.people) ?? "no answers") : null].filter((p): p is string => p !== null).join(" · ");
}

const KIND_WORDS: Record<ClaimKind, string> = { difference: "a difference", no_difference: "no difference", rate: "a rate", existence: "an existence claim", other: "other" };

/** A piece of the kind line: identifiers (a target, a variant id) are `mono`. */
export interface KindPiece {
  text: string;
  mono?: boolean;
}

/** The kind line under a claim's words, as pieces: "{kind} · about {target} · {fields}", and "· read up to round
 * {r}" when its basis has rounds. The one helper for this line on every page. */
export function kindLine(claim: { kind: ClaimKind; fields: Record<string, unknown> }): KindPiece[] {
  const f = claim.fields;
  const segments: KindPiece[][] = [[{ text: KIND_WORDS[claim.kind] ?? claim.kind }]];
  const target = text(f.target);
  if (target) segments.push([{ text: "about " }, { text: target, mono: true }]);
  const a = text(f.a);
  const b = text(f.b);
  if (claim.kind === "difference" && a && b) {
    const direction = text(f.direction);
    const word = direction === "higher" ? " higher than " : direction === "lower" ? " lower than " : " against ";
    segments.push([{ text: a, mono: true }, { text: word }, { text: b, mono: true }]);
  } else if (claim.kind === "no_difference" && a && b) {
    segments.push([{ text: a, mono: true }, { text: " against " }, { text: b, mono: true }]);
  } else if (claim.kind === "rate") {
    const variant = text(f.variant);
    if (variant) segments.push([{ text: variant, mono: true }]);
    if (count(f.k) !== null && count(f.n) !== null) segments.push([{ text: `${count(f.k)}/${count(f.n)} claimed` }]);
  }
  const basis = typeof f.basis === "object" && f.basis !== null ? (f.basis as Record<string, unknown>) : null;
  const rounds = count(basis?.rounds);
  if (rounds !== null) segments.push([{ text: `read up to round ${rounds}` }]);
  return segments.flatMap((seg, i) => (i ? [{ text: " · " }, ...seg] : seg));
}

/** The kind line as plain text. */
export function kindText(claim: { kind: ClaimKind; fields: Record<string, unknown> }): string {
  return kindLine(claim)
    .map((p) => p.text)
    .join("");
}

/** The claim's target agent, when it names one. */
export function claimTarget(claim: Pick<Claim, "fields">): string | null {
  return text(claim.fields.target);
}

/** The kind's fields in words, for the claim's head: "a V1 · b C0 · higher", "V1 · 1/2". */
export function claimFields(claim: Pick<Claim, "kind" | "fields">): string {
  const f = claim.fields;
  const parts: string[] = [];
  if (claim.kind === "rate") {
    if (text(f.variant)) parts.push(text(f.variant)!);
    if (count(f.k) !== null && count(f.n) !== null) parts.push(`${count(f.k)}/${count(f.n)}`);
  } else {
    if (text(f.a)) parts.push(`a ${text(f.a)}`);
    if (text(f.b)) parts.push(`b ${text(f.b)}`);
    if (text(f.direction)) parts.push(text(f.direction)!);
  }
  return parts.join(" · ");
}

/** What cosmos counted, in words: "0/2 vs 0/2 · p 1", "0/2 (L2 said 1/2)"; null when there is nothing to show. */
export function recountLine(claim: Pick<Claim, "kind" | "fields" | "recount">): string | null {
  const r = claim.recount;
  if (!r) return null;
  if (r.reason && r.a === undefined && r.k === undefined) return null;
  if (r.a && r.b) {
    const sides = `${r.a.variant} ${r.a.k}/${r.a.n} vs ${r.b.variant} ${r.b.k}/${r.b.n}`;
    return typeof r.p === "number" ? `${sides} · p ${formatP(r.p)}` : sides;
  }
  if (r.k !== undefined && r.n !== undefined) {
    const said = count(claim.fields.k) !== null && count(claim.fields.n) !== null ? `${count(claim.fields.k)}/${count(claim.fields.n)}` : null;
    const counted = `${r.k}/${r.n}`;
    return said && said !== counted ? `${counted} (L2 said ${said})` : counted;
  }
  return null;
}

/** The recount's verdict in words: "cosmos agrees", "cosmos disagrees", or why there is no recount. */
export function recountVerdict(claim: Pick<Claim, "kind" | "recount">): string {
  const r = claim.recount;
  if (!r) return claim.kind === "existence" || claim.kind === "other" ? `No recount: ${claim.kind} claims are not counted` : "No recount";
  if (r.agrees === true) return "cosmos agrees";
  if (r.agrees === false) return "cosmos disagrees";
  return r.reason ? `No recount: ${r.reason}` : "No recount";
}

/** People's answers in words, most first: "2 not supported · 1 supported"; null when nobody answered. */
export function peopleLine(people: ClaimPeople | undefined): string | null {
  if (!people) return null;
  const parts = JUDGEMENTS.filter((j) => people[j] > 0)
    .sort((a, b) => people[b] - people[a] || JUDGEMENTS.indexOf(a) - JUDGEMENTS.indexOf(b))
    .map((j) => `${people[j]} ${judgementLabel(j).toLowerCase()}`);
  return parts.length ? parts.join(" · ") : null;
}

/** A number from a string, the same for the same string (FNV-1a). */
function hash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** `items` in a random order that is the same every time for the same seed (blind review: per person and study). */
export function seededOrder<T>(items: T[], seed: string): T[] {
  let state = hash(seed) || 1;
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** A duration as the accuracy panel prints it: "48 s", "1 m 48 s". */
export function formatMs(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} m ${s % 60} s` : `${m} m`;
}

export const SMALL_N = 20;

/** The accuracy panel's lines, always k of n, each marked "small n" under `SMALL_N`. */
export function accuracyLines(a: ClaimAccuracy): { text: string; small: boolean }[] {
  const lines = [
    { text: `Blind reviewers caught ${a.q0.k} of ${a.q0.n} ${a.q0.n === 1 ? "claim" : "claims"} L2 got wrong (q₀)`, small: a.q0.n < SMALL_N },
    { text: `On claims L2 got right, they agreed ${a.q1.k} of ${a.q1.n} (q₁)`, small: a.q1.n < SMALL_N },
  ];
  if (a.median_ms !== null) lines.push({ text: `Median time per claim ${formatMs(a.median_ms)} (blind answers only)`, small: false });
  return lines;
}

/** The 1, 2 and 3 keys: the answer each records. */
export function judgementForKey(key: string): ClaimJudgement | null {
  const i = ["1", "2", "3"].indexOf(key);
  return i >= 0 ? JUDGEMENTS[i]! : null;
}
