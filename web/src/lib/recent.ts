// Recently viewed samples, per viewer: kept in this browser's localStorage (never on the server), for the
// empty Compare transcripts page and "Compare with…". Storage that is missing, full or blocked keeps nothing.
import type { SampleSummary } from "../api";
import { sampleTitle } from "./compare";

export interface RecentSample {
  id: number;
  /** `scenario / condition / epoch N`. */
  title: string;
  project: string | null;
  /** The run's slug, and its name when the page knew it (entries kept before names were kept have none). */
  run: string | null;
  runName?: string | null;
  /** When it was viewed (ms since the epoch). */
  at: number;
}

const KEY = "cosmos.recent-samples";
export const RECENT_MAX = 12;

type Store = Pick<Storage, "getItem" | "setItem">;

function store(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function valid(entry: unknown): entry is RecentSample {
  const e = entry as RecentSample;
  return Boolean(e) && typeof e.id === "number" && typeof e.title === "string" && typeof e.at === "number";
}

/** The samples viewed last, newest first. */
export function readRecent(storage: Store | null = store()): RecentSample[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(valid).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Put a sample at the top of the list (once), keeping the newest RECENT_MAX; its run's name when given. */
export function noteRecent(
  sample: Pick<SampleSummary, "id" | "scenario" | "condition" | "epoch" | "project" | "run_slug">,
  now = Date.now(),
  storage: Store | null = store(),
  runName: string | null = null,
): RecentSample[] {
  const entry: RecentSample = { id: sample.id, title: sampleTitle(sample), project: sample.project ?? null, run: sample.run_slug ?? null, runName, at: now };
  const next = [entry, ...readRecent(storage).filter((r) => r.id !== sample.id)].slice(0, RECENT_MAX);
  try {
    storage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // full or blocked: the list stays as it was
  }
  return next;
}
