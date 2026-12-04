import { describe, expect, it } from "vitest";
import type { RunLive } from "../api";
import { anchorsOpen, becameFinal, isFinal, lastHeard, listPollDelay, LIVE_POLL_MS, liveCounts, liveRunState, liveStarStatus, liveStrip, newMessages, provisionalNote, provisionalState, runLiveCounts, runPollDelay, samplePollDelay, shownBytes, STALLED_POLL_MS, UPLOAD_POLL_MS, whenVerb } from "./liveRun";

const live = (over: Partial<RunLive> = {}): RunLive => ({
  opened_at: "2026-12-04T10:00:00Z",
  ended_at: null,
  end_state: null,
  last_event_at: "2026-12-04T10:20:00Z",
  samples_total: 18,
  client: { inspect: "0.3.286", plugin: "2.0.0" },
  stream: "on",
  counts: { total: 18, running: 2, done: 6, error: 1, dropped: 0 },
  ...over,
});

describe("liveRunState", () => {
  it("reads a running run's stream", () => {
    expect(liveRunState({ status: "running", live: live() })).toBe("running");
    expect(liveRunState({ status: "running", live: live({ stream: "stalled" }) })).toBe("stalled");
    // an ended run waits for its files however long: stalled on the wire, "waiting for files" on the page
    expect(liveRunState({ status: "running", live: live({ stream: "stalled", ended_at: "2026-12-04T05:00:00Z" }) })).toBe("ended");
    expect(liveRunState({ status: "running", live: live({ ended_at: "2026-12-04T10:30:00Z", end_state: "finished" }) })).toBe("ended");
    // a running run is live even before its live object is read
    expect(liveRunState({ status: "running" })).toBe("running");
  });

  it("follows the run through its upload to the final parse", () => {
    for (const status of ["uploading", "queued", "parsing"] as const) expect(liveRunState({ status, live: live({ stream: "off" }) })).toBe("finishing");
    expect(liveRunState({ status: "ready", live: live({ stream: "off" }) })).toBeNull();
    expect(liveRunState({ status: "failed", live: live({ stream: "off" }) })).toBeNull();
  });

  it("names a run closed as partial, and leaves runs that never streamed alone", () => {
    expect(liveRunState({ status: "ready", partial: true, live: live({ stream: "off" }) })).toBe("partial");
    expect(liveRunState({ status: "ready", live: null })).toBeNull();
    expect(liveRunState({ status: "uploading", live: null })).toBeNull();
  });
});

describe("liveCounts", () => {
  it("counts finished samples of a known total", () => {
    expect(liveCounts(live())).toEqual({ finished: 7, errors: 1, running: 2, quiet: 0, dropped: 0, pending: 9, total: 18, label: "7 of 18 samples" });
  });

  it("says only how many finished while the total is not known", () => {
    const c = liveCounts(live({ samples_total: null, counts: { total: 4, running: 1, done: 3, error: 0, dropped: 0 } }));
    expect(c).toEqual({ finished: 3, errors: 0, running: 1, quiet: 0, dropped: 0, pending: 0, total: null, label: "3 samples" });
    expect(liveCounts(live({ samples_total: null, counts: { total: 1, running: 0, done: 1, error: 0, dropped: 0 } }))?.label).toBe("1 sample");
  });

  it("counts a dropped stream as dropped, not running, and never goes below zero not started", () => {
    const c = liveCounts(live({ samples_total: 3, counts: { total: 3, running: 1, done: 2, error: 0, dropped: 1 } }));
    expect(c?.running).toBe(1);
    expect(c?.dropped).toBe(1);
    expect(c?.pending).toBe(0);
    // more announced than the sender said: the announced ones are the total
    expect(liveCounts(live({ samples_total: 2, counts: { total: 3, running: 1, done: 2, error: 0, dropped: 0 } }))?.total).toBe(3);
  });

  it("is null without counts", () => {
    expect(liveCounts(null)).toBeNull();
    expect(liveCounts(live({ counts: null }))).toBeNull();
    expect(liveStrip({ status: "running", live: live({ counts: null }) })).toBeNull();
  });
});

describe("what a final run's live view left behind", () => {
  // a run closed as partial, or one whose upload failed to parse, keeps `live.counts` as the stream last had them
  // and samples whose `live_state` is still `running`: none of it is running any more
  const stale = live({ stream: "off", counts: { total: 3, running: 1, done: 1, error: 0, dropped: 1 } });

  it("shows no live counts for a ready or failed run", () => {
    expect(isFinal("ready") && isFinal("failed")).toBe(true);
    expect(runLiveCounts({ status: "ready", partial: true, live: stale })).toBeNull();
    expect(runLiveCounts({ status: "ready", live: stale })).toBeNull();
    expect(runLiveCounts({ status: "failed", live: stale })).toBeNull();
    expect(runLiveCounts({ status: "running", live: stale })).toMatchObject({ running: 1, dropped: 1 });
    expect(runLiveCounts({ status: "uploading", live: stale })).toMatchObject({ running: 1, dropped: 1 });
  });

  it("never calls a leftover sample running", () => {
    expect(provisionalState("running", { status: "ready", partial: true, live: stale })).toBe("partial");
    expect(provisionalState("running", { status: "ready", live: stale })).toBeNull();
    expect(provisionalState("running", { status: "failed", live: stale })).toBeNull();
    expect(samplePollDelay("running", { status: "failed", live: stale }, false)).toBeNull();
    expect(liveRunState({ status: "failed", live: stale })).toBeNull();
    expect(runPollDelay({ status: "failed", live: stale }, false)).toBeNull();
  });
});

describe("liveStrip and lastHeard", () => {
  it("draws finished samples without health, running and not started", () => {
    expect(liveStrip({ status: "running", live: live() })).toEqual({ none: 7, quiet: 0, running: 2, pending: 9 });
  });

  it("hears the last batch, else the opening", () => {
    expect(lastHeard(live())).toBe("2026-12-04T10:20:00Z");
    expect(lastHeard(live({ last_event_at: null }))).toBe("2026-12-04T10:00:00Z");
    expect(lastHeard(null)).toBeNull();
  });
});

describe("runPollDelay", () => {
  it("polls a running run often and a stalled one rarely", () => {
    expect(runPollDelay({ status: "running", live: live() }, false)).toBe(LIVE_POLL_MS);
    expect(runPollDelay({ status: "running", live: live({ stream: "stalled" }) }, false)).toBe(STALLED_POLL_MS);
  });

  it("keeps polling through the upload, so the page turns into the final run by itself", () => {
    expect(runPollDelay({ status: "uploading", live: live({ stream: "off" }) }, false)).toBe(UPLOAD_POLL_MS);
    expect(runPollDelay({ status: "parsing" }, false)).toBe(UPLOAD_POLL_MS);
    expect(runPollDelay({ status: "uploading", stalled: true }, false)).toBe(STALLED_POLL_MS);
  });

  it("stops when the run is final or the tab is hidden", () => {
    expect(runPollDelay({ status: "ready", live: live({ stream: "off" }) }, false)).toBeNull();
    expect(runPollDelay({ status: "ready", partial: true, live: live({ stream: "off" }) }, false)).toBeNull();
    expect(runPollDelay({ status: "failed" }, false)).toBeNull();
    expect(runPollDelay({ status: "running", live: live() }, true)).toBeNull();
  });
});

describe("samplePollDelay", () => {
  it("polls a provisional sample while its run is not final", () => {
    expect(samplePollDelay("running", null, false)).toBe(LIVE_POLL_MS);
    expect(samplePollDelay("done", { status: "running", live: live() }, false)).toBe(LIVE_POLL_MS);
    expect(samplePollDelay("running", { status: "running", live: live({ stream: "stalled" }) }, false)).toBe(STALLED_POLL_MS);
  });

  it("stops for a parsed sample, a final run or a hidden tab", () => {
    expect(samplePollDelay(null, { status: "running" }, false)).toBeNull();
    expect(samplePollDelay("running", { status: "ready", partial: true }, false)).toBeNull();
    expect(samplePollDelay("running", { status: "running" }, true)).toBeNull();
  });
});

describe("provisionalState and its note", () => {
  it("is the sample's live state while its run is live", () => {
    expect(provisionalState("running", { status: "running" })).toBe("running");
    expect(provisionalState("done", null)).toBe("done");
    expect(provisionalState("error", { status: "uploading" })).toBe("error");
    expect(provisionalState(null, { status: "running" })).toBeNull();
  });

  it("is partial on a run closed as partial, and nothing once the run is ready", () => {
    expect(provisionalState("running", { status: "ready", partial: true })).toBe("partial");
    expect(provisionalState("done", { status: "ready" })).toBeNull();
  });

  it("says what a provisional sample lacks", () => {
    expect(provisionalNote("running").title).toBe("Provisional: this sample is still running");
    expect(provisionalNote("running").body).toContain("Scores, health and the results row");
    expect(provisionalNote("partial").title).toBe("Partial: this run did not finish uploading");
  });
});

describe("a stalled run (B3, B4)", () => {
  const stalled = { status: "running" as const, live: live({ stream: "stalled" as const }) };

  it("counts nothing as running: its running samples are not heard from", () => {
    expect(runLiveCounts(stalled)).toMatchObject({ running: 0, quiet: 2, dropped: 0, pending: 9 });
    expect(liveCounts(stalled.live, "stalled")).toMatchObject({ running: 0, quiet: 2 });
    expect(liveStrip(stalled)).toEqual({ none: 7, quiet: 2, running: 0, pending: 9 });
  });

  it("draws its running samples as not heard from, and a streaming run's in aurora", () => {
    expect(liveStarStatus("running", stalled)).toBe("quiet");
    expect(liveStarStatus("running", { status: "running", live: live() })).toBe("running");
    expect(liveStarStatus("running", { status: "running", live: live({ ended_at: "2026-12-04T10:30:00Z" }) })).toBe("quiet");
    expect(liveStarStatus("running", { status: "uploading", live: live({ stream: "off" }) })).toBe("quiet");
    expect(liveStarStatus("done", { status: "running", live: live() })).toBeUndefined();
    expect(liveStarStatus("running", { status: "ready", live: live({ stream: "off" }) })).toBeUndefined();
    expect(liveStarStatus("running", { status: "ready", partial: true, live: live({ stream: "off" }) })).toBeUndefined();
  });

  it("never says its sample is still running", () => {
    expect(provisionalState("running", stalled)).toBe("stalled");
    expect(provisionalNote("stalled").title).toBe("Provisional: not heard from since its run stalled");
    expect(provisionalState("running", { status: "running", live: live({ ended_at: "2026-12-04T10:30:00Z" }) })).toBe("quiet");
    expect(provisionalState("running", { status: "parsing", live: live({ stream: "off" }) })).toBe("quiet");
    // a finished sample of a stalled run is still the finished one
    expect(provisionalState("done", stalled)).toBe("done");
  });
});

describe("dropped streams (B5)", () => {
  it("are counted and drawn as not heard from, apart from the running ones", () => {
    const run = { status: "running" as const, live: live({ counts: { total: 18, running: 1, done: 6, error: 1, dropped: 1 } }) };
    expect(runLiveCounts(run)).toMatchObject({ running: 1, dropped: 1, quiet: 0, pending: 9 });
    expect(liveStrip(run)).toEqual({ none: 7, quiet: 1, running: 1, pending: 9 });
  });
});

describe("anchors and the final switch (B2, B6)", () => {
  it("opens message anchors only once the run is ready", () => {
    expect(anchorsOpen(null, null)).toBe(true);
    expect(anchorsOpen("done", { status: "running" })).toBe(false);
    expect(anchorsOpen("done", null)).toBe(false);
    expect(anchorsOpen("running", { status: "ready", partial: true })).toBe(true);
    expect(provisionalNote("done").body).toContain("comments on single messages open when they are uploaded");
    expect(provisionalNote("done").body).not.toContain("after the sample ends");
  });

  it("turns final when a provisional sample stops being provisional, never for a partial one", () => {
    expect(becameFinal("running", null)).toBe(true);
    expect(becameFinal("done", null)).toBe(true);
    expect(becameFinal("stalled", null)).toBe(true);
    expect(becameFinal("running", "done")).toBe(false);
    expect(becameFinal(null, null)).toBe(false);
    expect(becameFinal("partial", null)).toBe(false);
  });
});

describe("the runs list's and Home's poll (B8)", () => {
  it("asks every minute while a row is live, never otherwise", () => {
    expect(listPollDelay([{ status: "ready" }, { status: "running", live: live() }], false)).toBe(STALLED_POLL_MS);
    expect(listPollDelay([{ status: "uploading", live: live({ stream: "off" }) }], false)).toBe(STALLED_POLL_MS);
    expect(listPollDelay([{ status: "running", live: live() }], true)).toBeNull();
    expect(listPollDelay([{ status: "ready" }, { status: "ready", partial: true, live: live({ stream: "off" }) }, { status: "uploading" }], false)).toBeNull();
    expect(listPollDelay(undefined, false)).toBeNull();
  });
});

describe("the meta line (B9, B10)", () => {
  it("names when a run started, was opened or uploaded", () => {
    expect(whenVerb({ status: "running" })).toBe("started");
    expect(whenVerb({ status: "ready", partial: true })).toBe("opened");
    expect(whenVerb({ status: "ready" })).toBe("uploaded");
  });

  it("shows no size while a live run has no files", () => {
    expect(shownBytes({ status: "running", bytes: 0, files: [] })).toBeNull();
    expect(shownBytes({ status: "running", bytes: 0 })).toBeNull();
    expect(shownBytes({ status: "ready", bytes: 2048, files: [{}] })).toBe(2048);
    expect(shownBytes({ status: "ready", bytes: 0, files: [] })).toBe(0);
    expect(shownBytes({ status: "ready", partial: true, bytes: 0, files: [] })).toBeNull();
  });
});

describe("newMessages", () => {
  it("counts what arrived since the transcript was drawn", () => {
    expect(newMessages(12, 15)).toBe(3);
    expect(newMessages(12, 12)).toBe(0);
    // a provisional parse may rebuild a branch with fewer messages
    expect(newMessages(12, 10)).toBe(0);
  });
});
