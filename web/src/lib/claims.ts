// An L2 study's claims (spec 12 §12.2): how the Claims tab and blind review present them. Pure.
import type { Claim, ClaimAccuracy, ClaimJudgement, ClaimPeople, ClaimVerdict } from "../api";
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
