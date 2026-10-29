import type { MessageKind, SampleDetail, SampleSummary } from "../api";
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
 * The same cell as `sample` in the run's baseline (docs/specs/06-health.md): null until run health is there.
 * TODO(integrator): with spec 06, ask `GET /api/runs/{slug}/compare?base=auto` for the baseline run and
 * return its sample with the same scenario, condition and epoch (else the cell's first epoch).
 */
export async function baselineSample(_sample: Pick<SampleSummary, "id" | "scenario" | "condition" | "epoch" | "run_slug">): Promise<CompareRef | null> {
  return null;
}
