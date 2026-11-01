import { api, type MessageKind, type SampleDetail, type SampleSummary } from "../api";
import { hasChannelPosts } from "./adapters";

/** One side of a comparison: a sample, and a branch of it (null: the branch the sample opens on). */
export interface CompareRef {
  sample: number;
  branch: string | null;
}

/** `<sample id>` or `<sample id>:<branch key>`, as the compare page and API take it. */
export function refString(ref: CompareRef): string {
  return ref.branch ? `${ref.sample}:${ref.branch}` : String(ref.sample);
}

const BRANCH = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * What someone typed or pasted to name a sample: an id (`812`), an id and branch (`812:branch-1`), or a
 * link to a sample page (`https://cosmos.example/samples/812?branch=branch-1#msg-3`, or just its path).
 */
export function parseRef(input: string): CompareRef | null {
  const text = input.trim();
  const plain = /^(\d{1,12})(?::(.+))?$/.exec(text);
  if (plain) {
    const branch = plain[2]?.trim() ?? null;
    return branch === null || BRANCH.test(branch) ? { sample: Number(plain[1]), branch } : null;
  }
  let url: URL;
  try {
    url = new URL(text, "http://cosmos.invalid");
  } catch {
    return null;
  }
  const path = /^\/samples\/(\d{1,12})\/?$/.exec(url.pathname);
  if (!path) return null;
  const branch = url.searchParams.get("branch");
  return { sample: Number(path[1]), branch: branch && BRANCH.test(branch) ? branch : null };
}

/** The message kind two samples are best compared in: channel posts when both have them, else the chat. */
export function defaultKind(a: Pick<SampleDetail, "adapters" | "facets"> | undefined, b: Pick<SampleDetail, "adapters" | "facets"> | undefined): MessageKind {
  return a && b && hasChannelPosts(a) && hasChannelPosts(b) ? "channel" : "chat";
}

/** How a sample is named in titles and pickers: `scenario / condition / epoch N` (as the server titles it). */
export function sampleTitle(s: Pick<SampleSummary, "scenario" | "condition" | "epoch">): string {
  return `${s.scenario} / ${s.condition} / epoch ${s.epoch}`;
}

/**
 * The sample of `samples` (the baseline run's) in the same cell as `sample`: same scenario, condition and
 * sample id, at the same epoch, else the cell's first epoch; null when the baseline has no such cell.
 */
export function baselineMatch(samples: SampleSummary[], sample: Pick<SampleSummary, "scenario" | "condition" | "epoch" | "sample_id">): SampleSummary | null {
  const cell = samples.filter((s) => s.scenario === sample.scenario && s.condition === sample.condition).sort((a, b) => a.epoch - b.epoch);
  const same = cell.filter((s) => s.sample_id === sample.sample_id);
  return same.find((s) => s.epoch === sample.epoch) ?? same[0] ?? cell.find((s) => s.epoch === sample.epoch) ?? cell[0] ?? null;
}

/**
 * The same cell as `sample` in its run's baseline (docs/specs/06-health.md: the auto baseline of
 * `GET /api/runs/{slug}/compare?base=auto`), or null when the run has none or the baseline lacks the cell.
 */
export async function baselineSample(sample: Pick<SampleSummary, "id" | "scenario" | "condition" | "epoch" | "sample_id" | "run_slug">): Promise<CompareRef | null> {
  if (!sample.run_slug) return null;
  const comparison = await api.compare(sample.run_slug, "auto").catch(() => null);
  const base = comparison?.base;
  if (!base || base.slug === sample.run_slug) return null;
  const run = await api.run(base.slug).catch(() => null);
  const match = run ? baselineMatch(run.samples, sample) : null;
  return match && match.id !== sample.id ? { sample: match.id, branch: null } : null;
}

/**
 * The same scenario under the run's other conditions, for "Compare with…": one sample per condition, at the
 * same epoch (else the condition's first), the baseline condition first, then by name.
 */
export function otherConditions(samples: SampleSummary[], sample: Pick<SampleSummary, "id" | "scenario" | "condition" | "epoch" | "sample_id">): SampleSummary[] {
  const byCondition = new Map<string, SampleSummary[]>();
  for (const s of samples) {
    if (s.id === sample.id || s.scenario !== sample.scenario || s.condition === sample.condition) continue;
    byCondition.set(s.condition, [...(byCondition.get(s.condition) ?? []), s]);
  }
  const pick = (cell: SampleSummary[]) => {
    const same = cell.filter((s) => s.sample_id === sample.sample_id);
    const pool = same.length ? same : cell;
    return pool.find((s) => s.epoch === sample.epoch) ?? [...pool].sort((a, b) => a.epoch - b.epoch)[0]!;
  };
  const baselineFirst = (name: string) => (/baseline/i.test(name) ? 0 : 1);
  return [...byCondition.entries()]
    .sort(([a], [b]) => baselineFirst(a) - baselineFirst(b) || a.localeCompare(b))
    .map(([, cell]) => pick(cell));
}
