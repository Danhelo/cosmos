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
    // An ended run is waiting for its files however long that takes: it is not stalled.
    if (run.live?.ended_at) return "ended";
    if (run.live?.stream === "stalled") return "stalled";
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

/** A live run's sample counts: finished (done or error), running, not heard from (announced running in a run
 * that stalled: nothing is known to run), dropped (streams the server dropped, for a secret-scan hit or a size
 * cap: the sample goes on, its messages come with the run's files), not started, and the counted header's
 * words ("7 of 18 samples", or "7 samples" with no known total). */
export interface LiveCounts {
  finished: number;
  errors: number;
  running: number;
  quiet: number;
  dropped: number;
  pending: number;
  /** The run's sample count when the sender knows it, else null. */
  total: number | null;
  label: string;
}

/** `state` is the run's live state: in a stalled run its running samples are not heard from. */
export function liveCounts(live: RunLive | null | undefined, state: LiveRunState | null = null): LiveCounts | null {
  const c = live?.counts;
  if (!c) return null;
  const finished = c.done + c.error;
  const stalled = state === "stalled";
  const known = live?.samples_total ?? null;
  const total = known === null ? null : Math.max(known, c.total);
  const pending = Math.max(0, (total ?? c.total) - finished - c.running - c.dropped);
  return {
    finished,
    errors: c.error,
    running: stalled ? 0 : c.running,
    quiet: stalled ? c.running : 0,
    dropped: c.dropped,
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
  return isFinal(run.status) ? null : liveCounts(run.live, liveRunState(run));
}

/** The star strip of a run that is not ready yet: finished samples dim (no health until the final parse),
 * running ones in aurora, the ones not heard from (a stalled run's, a dropped stream's) as dim discs too, not
 * started ones as dim rings. Null without counts. */
export function liveStrip(run: LiveRunLike): StripCounts | null {
  const c = runLiveCounts(run);
  if (!c) return null;
  return { none: c.finished, quiet: c.quiet + c.dropped, running: c.running, pending: c.pending };
}

/** What a provisional sample's star shows: `running` (aurora) only while its run streams; one still announced
 * running in a run that stalled, ended or is being uploaded is not heard from (`quiet`), as nothing says it
 * still runs. Nothing for a finished sample, nor for a final run's (whose live state is a leftover). */
export function liveStarStatus(liveState: SampleLiveState | null | undefined, run: LiveRunLike): "running" | "quiet" | undefined {
  if (liveState !== "running") return undefined;
  const state = liveRunState(run);
  if (state === null || state === "partial") return undefined;
  return state === "running" ? "running" : "quiet";
}

/** A sample is provisional while its live state is set and its run is not `ready`: its score, answer and health
 * are not the record yet, and anchors on its messages (message and range threads, message tags, highlights)
 * are refused until the run's files are uploaded (spec 21 §5.4). `run` null: not loaded yet. */
export function anchorsOpen(liveState: SampleLiveState | null | undefined, run: LiveRunLike | null): boolean {
  return !liveState || run?.status === "ready";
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

/** A provisional sample's state on its page: still running, not heard from (announced running in a run that
 * stalled, or that ended or is being uploaded before the sample's end arrived), finished while its run runs,
 * or kept by a run closed as partial. Null for a sample parsed from the run's files, and for one a final run
 * (`ready`, `failed`) left behind: it is not running any more. */
export type ProvisionalState = "running" | "stalled" | "quiet" | "done" | "error" | "partial";

export function provisionalState(liveState: SampleLiveState | null | undefined, run: LiveRunLike | null): ProvisionalState | null {
  if (!liveState) return null;
  if (run?.partial) return "partial";
  if (run && isFinal(run.status)) return null;
  if (liveState === "running" && run) {
    const state = liveRunState(run);
    if (state === "stalled") return "stalled";
    if (state === "ended" || state === "finishing") return "quiet";
  }
  return liveState;
}

/** What a provisional sample lacks until its run's files are uploaded (message anchors: spec 21 §5.4). */
export const PROVISIONAL_LACKS = "Scores, health and the results row come with the run's files; comments on single messages open when they are uploaded.";

/** The provisional sample's note: a title and what it lacks until the run's files are uploaded. */
export function provisionalNote(state: ProvisionalState): { title: string; body: string } {
  const lacks = PROVISIONAL_LACKS;
  switch (state) {
    case "running":
      return { title: "Provisional: this sample is still running", body: `It shows what has arrived so far. ${lacks}` };
    case "stalled":
      return { title: "Provisional: not heard from since its run stalled", body: `It keeps what arrived before the run went quiet; an upload of the run's files still completes it. ${lacks}` };
    case "quiet":
      return { title: "Provisional: this sample's end never arrived", body: `Its run ended before the sample's end arrived, so it shows what arrived until the run's files are uploaded. ${lacks}` };
    case "done":
      return { title: "Provisional: this sample finished, its run is still running", body: `It shows what arrived while it ran. ${lacks}` };
    case "error":
      return { title: "Provisional: this sample ended with an error", body: `It shows what arrived before the error. ${lacks}` };
    case "partial":
      return { title: "Partial: this run did not finish uploading", body: "This sample keeps what arrived while the run was live. Its scores and final transcript never arrived." };
  }
}

/** A provisional sample's page turned final: it was provisional (not partial: a partial run's rows are never
 * replaced) and now is not, so its transcript is drawn again from the final parse. */
export function becameFinal(before: ProvisionalState | null, now: ProvisionalState | null): boolean {
  return before !== null && before !== "partial" && now === null;
}

/** The runs list's and Home's next poll, or null: every STALLED_POLL_MS while a row is a live run (`running`, or
 * finishing its upload) and the tab is shown; never otherwise. */
export function listPollDelay(runs: readonly LiveRunLike[] | undefined, hidden: boolean): number | null {
  if (hidden || !runs) return null;
  const live = runs.some((r) => {
    const state = liveRunState(r);
    return state !== null && state !== "partial";
  });
  return live ? STALLED_POLL_MS : null;
}

/** The run's size on its meta line, or null for a live run without files (it streams events, not files; a run
 * closed as partial never got its files). */
export function shownBytes(run: { bytes: number; files?: readonly unknown[]; status: RunStatus; partial?: boolean }): number | null {
  if ((run.status === "running" || run.partial) && !(run.files?.length ?? 0)) return null;
  return run.bytes;
}

/** The meta line's verb before the run's age: "started" while it streams, "opened" for a run closed as partial
 * (its files never came), else "uploaded". */
export function whenVerb(run: LiveRunLike): string {
  if (run.partial) return "opened";
  return run.status === "running" ? "started" : "uploaded";
}

/** Messages that arrived since the transcript was drawn (`seen`, the branches' message counts then). */
export function newMessages(seen: number, now: number): number {
  return Math.max(0, now - seen);
}
