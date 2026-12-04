// A live run's state on the pages (docs/specs/21-live-runs.md §1, §7; docs/SPEC.md "v2: Live runs"): which
// state a run or a provisional sample is in, the words and counts the pages show for it, the stars of its strip,
// and how often a page asks again. Pure: the run page, the runs list, Home and the sample page draw what these
// return. The server's live feed is not wired yet (`live_runs.announce` does nothing), so the pages poll.
import type { RunLive, RunStatus, SampleLiveState } from "../api";
import { plural } from "./format";
import type { StripCounts } from "./stars";

/**
 * - `running`: the run is streaming;
 * - `stalled`: nothing arrived for COSMOS_LIVE_STALL_MINUTES (`live.stream` `stalled`);
 * - `ended`: the sender ended the run, and its files have not been uploaded yet;
 * - `finishing`: an upload took the run over (uploading, queued or parsing);
 * - `partial`: a stalled run closed without its files, keeping what arrived.
 */
export type LiveRunState = "running" | "stalled" | "ended" | "finishing" | "partial";

export interface LiveRunLike {
  status: RunStatus;
  live?: RunLive | null;
  partial?: boolean;
  /** An `uploading` run that received nothing for an hour (`RunSummary.stalled`). */
  stalled?: boolean;
}

/** The run's live state, or null for a run that never streamed or whose final parse has finished. */
export function liveRunState(run: LiveRunLike): LiveRunState | null {
  if (run.partial) return "partial";
  if (run.status === "running") {
    if (run.live?.stream === "stalled") return "stalled";
    if (run.live?.ended_at) return "ended";
    return "running";
  }
  if (run.live && (run.status === "uploading" || run.status === "queued" || run.status === "parsing")) return "finishing";
  return null;
}

/** The status mark's word for a `running` run (other statuses keep their own word). */
export const LIVE_LABEL: Record<"running" | "stalled" | "ended", string> = {
  running: "running",
  stalled: "stalled",
  ended: "waiting for files",
};

/** What the status mark's tooltip says. */
export const LIVE_HINT: Record<"running" | "stalled" | "ended", string> = {
  running: "Live: samples appear as they start and finish. What it shows is provisional until the run's files are uploaded.",
  stalled: "Nothing has arrived from this run for a while. It keeps what arrived; an upload of its files still continues it.",
  ended: "The run ended. It shows what arrived while it ran until its files are uploaded.",
};

/** A live run's sample counts: finished (done or error), running (dropped streams included: the sample goes
 * on), not started, and the counted header's words ("7 of 18 samples", or "7 samples" with no known total). */
export interface LiveCounts {
  finished: number;
  errors: number;
  running: number;
  pending: number;
  /** The run's sample count when the sender knows it, else null. */
  total: number | null;
  label: string;
}

export function liveCounts(live: RunLive | null | undefined): LiveCounts | null {
  const c = live?.counts;
  if (!c) return null;
  const finished = c.done + c.error;
  const running = c.running + c.dropped;
  const known = live?.samples_total ?? null;
  const total = known === null ? null : Math.max(known, c.total);
  const pending = Math.max(0, (total ?? c.total) - finished - running);
  return {
    finished,
    errors: c.error,
    running,
    pending,
    total,
    label: total === null ? plural(finished, "sample") : `${finished} of ${plural(total, "sample")}`,
  };
}

/** A run that is `ready` or `failed` is final: what its live view left behind (samples still `running`,
 * `live.counts` as the stream last had them) is not running any more. */
export function isFinal(status: RunStatus): boolean {
  return status === "ready" || status === "failed";
}

/** The run's live counts while it is not final, else null (`live.counts` keeps the last live view). */
export function runLiveCounts(run: LiveRunLike): LiveCounts | null {
  return isFinal(run.status) ? null : liveCounts(run.live);
}

/** The star strip of a run that is not ready yet: finished samples dim (no health until the final parse),
 * running ones in aurora, not started ones as dim rings. Null without counts. */
export function liveStrip(live: RunLive | null | undefined): StripCounts | null {
  const c = liveCounts(live);
  if (!c) return null;
  return { none: c.finished, running: c.running, pending: c.pending };
}

/** When cosmos last heard from the run: its last batch, else when it opened. */
export function lastHeard(live: RunLive | null | undefined): string | null {
  return live ? (live.last_event_at ?? live.opened_at ?? null) : null;
}

/** How often a page asks again, in ms: a streaming run every few seconds, a stalled one rarely. */
export const LIVE_POLL_MS = 5000;
export const STALLED_POLL_MS = 60_000;
/** An upload in progress (what the run page did before live runs). */
export const UPLOAD_POLL_MS = 3000;

/**
 * The run page's next poll, or null to stop: never while the tab is hidden; a `running` run every
 * LIVE_POLL_MS (STALLED_POLL_MS once stalled); an upload or parse in progress every UPLOAD_POLL_MS (a stalled
 * upload rarely); a `ready` or `failed` run is final, so never.
 */
export function runPollDelay(run: LiveRunLike, hidden: boolean): number | null {
  if (hidden) return null;
  if (run.status === "running") return liveRunState(run) === "stalled" ? STALLED_POLL_MS : LIVE_POLL_MS;
  if (run.status === "uploading" || run.status === "queued" || run.status === "parsing") return run.stalled ? STALLED_POLL_MS : UPLOAD_POLL_MS;
  return null;
}

/**
 * The sample page's next poll, or null to stop: only for a provisional sample (`live_state` set) of a run that
 * is not final, and never while the tab is hidden. `run` is the sample's run when it has loaded.
 */
export function samplePollDelay(liveState: SampleLiveState | null | undefined, run: LiveRunLike | null, hidden: boolean): number | null {
  if (hidden || !liveState) return null;
  if (run && isFinal(run.status)) return null;
  if (run && liveRunState(run) === "stalled") return STALLED_POLL_MS;
  return LIVE_POLL_MS;
}

/** A provisional sample's state on its page: still running, finished while its run runs, or kept by a run
 * closed as partial. Null for a sample parsed from the run's files, and for one a final run (`ready`, `failed`)
 * left behind: it is not running any more. */
export type ProvisionalState = "running" | "done" | "error" | "partial";

export function provisionalState(liveState: SampleLiveState | null | undefined, run: LiveRunLike | null): ProvisionalState | null {
  if (!liveState) return null;
  if (run?.partial) return "partial";
  if (run && isFinal(run.status)) return null;
  return liveState;
}

/** The provisional sample's note: a title and what it lacks until the run's files are uploaded. */
export function provisionalNote(state: ProvisionalState): { title: string; body: string } {
  const lacks = "Scores, health and the results row come with the run's files; comments on single messages open after the sample ends.";
  switch (state) {
    case "running":
      return { title: "Provisional: this sample is still running", body: `It shows what has arrived so far. ${lacks}` };
    case "done":
      return { title: "Provisional: this sample finished, its run is still running", body: `It shows what arrived while it ran. ${lacks}` };
    case "error":
      return { title: "Provisional: this sample ended with an error", body: `It shows what arrived before the error. ${lacks}` };
    case "partial":
      return { title: "Partial: this run did not finish uploading", body: "This sample keeps what arrived while the run was live. Its scores and final transcript never arrived." };
  }
}

/** Messages that arrived since the transcript was drawn (`seen`, the branches' message counts then). */
export function newMessages(seen: number, now: number): number {
  return Math.max(0, now - seen);
}
