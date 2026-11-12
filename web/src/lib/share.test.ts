import { describe, expect, it } from "vitest";
import type { SharedInfo } from "../api";
import { defaultExpiry, expiryChoices, expiryText, inShareScope, landingPath, rangeTargetId, shareButtonMode, sharedToken, sharedWhat, shareLinkLabel, shareTargetLabel, shareTitle, targetPath } from "./share";

const TOKEN = "css_abcd1234_0123456789abcdefghijklmnopqrstuv";

function info(patch: Partial<SharedInfo>): SharedInfo {
  return {
    target_type: "sample",
    target_id: "12",
    project: { name: "Lab", grid: null },
    expires_at: null,
    created_at: "2026-10-01T00:00:00Z",
    shared_by: "ana",
    run_slug: null,
    sample_id: 12,
    branch: null,
    range: null,
    include_comments: false,
    include_files: false,
    ...patch,
  };
}

const run = info({ target_type: "run", target_id: "r1", run_slug: "r1", sample_id: null });
const sample = info({});
const branch = info({ target_type: "branch", target_id: "12:branch-1", branch: "branch-1" });
const range = info({ target_type: "range", target_id: "12:branch-1:3-6", branch: "branch-1", range: { from: 3, to: 6 } });

describe("sharedToken", () => {
  it("reads the token of a shared page", () => {
    expect(sharedToken(`/s/${TOKEN}`)).toBe(TOKEN);
    expect(sharedToken(`/s/${TOKEN}/samples/12`)).toBe(TOKEN);
    expect(sharedToken("/samples/12")).toBeNull();
    expect(sharedToken("/settings/tokens")).toBeNull();
    expect(sharedToken("/s/")).toBeNull();
  });
});

describe("landingPath", () => {
  it("opens the run, the sample, the branch or the range's first message", () => {
    expect(landingPath(run)).toBe("/runs/r1");
    expect(landingPath(sample)).toBe("/samples/12");
    expect(landingPath(branch)).toBe("/samples/12?branch=branch-1");
    expect(landingPath(range)).toBe("/samples/12?branch=branch-1#msg-3");
  });
});

describe("inShareScope", () => {
  it("lets a run link reach the run and its samples only", () => {
    expect(inShareScope(run, "/runs/r1")).toBe(true);
    expect(inShareScope(run, "/samples/40?branch=branch-2#msg-3")).toBe(true);
    expect(inShareScope(run, "/runs/r2")).toBe(false);
    expect(inShareScope(run, "/p/lab")).toBe(false);
    expect(inShareScope(run, "/p/lab/interventions?run=r1")).toBe(false);
    expect(inShareScope(run, "/search?q=x")).toBe(false);
  });
  it("keeps a sample or range link on its sample", () => {
    for (const scope of [sample, range]) {
      expect(inShareScope(scope, "/samples/12")).toBe(true);
      expect(inShareScope(scope, "/samples/12?branch=branch-0&kind=chat#msg-4")).toBe(true);
      expect(inShareScope(scope, "/samples/13")).toBe(false);
      expect(inShareScope(scope, "/samples/120")).toBe(false);
      expect(inShareScope(scope, "/runs/r1")).toBe(false);
    }
  });
  it("keeps a branch link on its branch", () => {
    expect(inShareScope(branch, "/samples/12?branch=branch-1#msg-2")).toBe(true);
    expect(inShareScope(branch, "/samples/12")).toBe(true);
    expect(inShareScope(branch, "/samples/12?branch=branch-0")).toBe(false);
    expect(inShareScope(branch, "/samples/13?branch=branch-1")).toBe(false);
  });
  it("lets a run link reach a study page, which the API opens only for the shared run's study", () => {
    expect(inShareScope(run, "/studies/st4dy7ab")).toBe(true);
    expect(inShareScope(run, "/studies/st4dy7ab?tab=ledger")).toBe(true);
    expect(inShareScope(run, "/studies/st4dy7ab/review")).toBe(false);
    for (const scope of [sample, range, branch]) expect(inShareScope(scope, "/studies/st4dy7ab")).toBe(false);
  });
  it("lets a run link reach reports and pages, which the API answers only for what the link reaches", () => {
    expect(inShareScope(run, "/runs/r1/reports/report.html")).toBe(true);
    expect(inShareScope(run, "/runs/a7u2d1ts/reports/figures/V1-vs-C0-probe.png")).toBe(true);
    expect(inShareScope(run, "/pages/31")).toBe(true);
    expect(inShareScope(run, "/pages/31#b-paragraph-ab12cd34")).toBe(true);
    expect(inShareScope(run, "/runs/r1/reports/")).toBe(false);
    expect(inShareScope(run, "/pages/new")).toBe(false);
    expect(inShareScope(run, "/pages/31/edit")).toBe(false);
    for (const scope of [sample, range, branch]) {
      expect(inShareScope(scope, "/runs/r1/reports/report.html")).toBe(false);
      expect(inShareScope(scope, "/pages/31")).toBe(false);
    }
  });
  it("never reaches another site", () => {
    expect(inShareScope(run, "https://example.com/runs/r1")).toBe(false);
    expect(inShareScope(run, "//example.com/runs/r1")).toBe(false);
  });
});

describe("expiry", () => {
  it("offers lives up to the project's cap, and never only without one", () => {
    expect(expiryChoices(30).map((c) => c.days)).toEqual([1, 7, 30]);
    expect(expiryChoices(10).map((c) => c.days)).toEqual([1, 7, 10]);
    expect(expiryChoices(1).map((c) => c.days)).toEqual([1]);
    expect(expiryChoices(null).map((c) => c.days)).toEqual([1, 7, 30, 90, 365, null]);
    expect(expiryChoices(null).at(-1)?.label).toBe("Never expires");
    expect(defaultExpiry(30)).toBe(7);
    expect(defaultExpiry(3)).toBe(3);
    expect(defaultExpiry(null)).toBe(7);
  });
  it("says when a link expires", () => {
    const now = Date.parse("2026-10-10T12:00:00Z");
    expect(expiryText(null, now)).toBe("never expires");
    expect(expiryText("2026-10-17T12:00:00Z", now)).toBe("expires in 7 days");
    expect(expiryText("2026-10-17T11:59:00Z", now)).toBe("expires in 7 days");
    expect(expiryText("2026-10-11T11:50:00Z", now)).toBe("expires in 1 day");
    expect(expiryText("2026-10-10T12:20:00Z", now)).toBe("expires in 1 hour");
    expect(expiryText("2026-10-11T13:00:00Z", now)).toBe("expires in 1 day");
    expect(expiryText("2026-10-10T15:00:00Z", now)).toBe("expires in 3 hours");
    expect(expiryText("2026-10-10T11:00:00Z", now)).toBe("expired today");
    expect(expiryText("2026-10-07T11:00:00Z", now)).toBe("expired 3 days ago");
  });
});

describe("targets", () => {
  it("names what a link shows", () => {
    expect(shareTargetLabel("run", "r1")).toBe("run r1");
    expect(shareTargetLabel("sample", "12")).toBe("sample 12");
    expect(shareTargetLabel("branch", "12:branch-1")).toBe("branch-1 of sample 12");
    expect(shareTargetLabel("range", "12:branch-1:3-6")).toBe("messages #3–#6 on branch-1 of sample 12");
  });

  it("names a link's sample by scenario, condition and epoch in the project's list", () => {
    const sample = { id: 12, scenario: "release_team", condition: "l1", epoch: 2, sample_id: "s1" };
    expect(shareLinkLabel({ target_type: "sample", target_id: "12", sample })).toBe("release_team / l1 / epoch 2");
    expect(shareLinkLabel({ target_type: "branch", target_id: "12:branch-1", sample })).toBe("branch-1 of release_team / l1 / epoch 2");
    expect(shareLinkLabel({ target_type: "range", target_id: "12:branch-1:3-6", sample })).toBe("messages #3–#6 on branch-1 of release_team / l1 / epoch 2");
    expect(shareLinkLabel({ target_type: "range", target_id: "12:branch-1:4-4", sample })).toBe("message #4 on branch-1 of release_team / l1 / epoch 2");
    expect(shareLinkLabel({ target_type: "sample", target_id: "12", sample: null })).toBe("sample 12");
    expect(shareLinkLabel({ target_type: "run", target_id: "r1", sample: null })).toBe("run r1");
  });

  it("titles the Share dialog by kind, without the sample's id", () => {
    expect(shareTitle("run", "r1")).toBe("Share this run");
    expect(shareTitle("sample", "12")).toBe("Share this sample");
    expect(shareTitle("branch", "12:branch-1")).toBe("Share this branch");
    expect(shareTitle("range", "12:branch-1:3-6")).toBe("Share messages #3–#6");
    expect(shareTitle("range", "12:branch-1:4-4")).toBe("Share message #4");
  });
  it("opens a link's target as a member's page", () => {
    expect(targetPath({ target_type: "run", target_id: "r1", run_slug: "r1" })).toBe("/runs/r1");
    expect(targetPath({ target_type: "sample", target_id: "12", run_slug: "r1" })).toBe("/samples/12");
    expect(targetPath({ target_type: "branch", target_id: "12:branch-1", run_slug: "r1" })).toBe("/samples/12?branch=branch-1");
    expect(targetPath({ target_type: "range", target_id: "12:branch-1:3-6", run_slug: "r1" })).toBe("/samples/12?branch=branch-1#msg-3");
  });
  it("builds range ids from valid bounds only", () => {
    expect(rangeTargetId(12, "branch-1", "3", "6")).toBe("12:branch-1:3-6");
    expect(rangeTargetId(12, "branch-1", "4", "4")).toBe("12:branch-1:4-4");
    expect(rangeTargetId(12, "branch-1", "0", "2")).toBe("12:branch-1:0-2");
    expect(rangeTargetId(12, "branch-1", " 07", "9 ")).toBe("12:branch-1:7-9");
    expect(rangeTargetId(12, "branch-1", "6", "3")).toBeNull();
    expect(rangeTargetId(12, "branch-1", "-1", "3")).toBeNull();
    expect(rangeTargetId(12, "branch-1", "x", "3")).toBeNull();
    expect(rangeTargetId(12, "branch-1", "1.5", "3")).toBeNull();
  });
  it("makes no range of empty bounds (not #0 to #0)", () => {
    expect(rangeTargetId(12, "branch-1", "", "")).toBeNull();
    expect(rangeTargetId(12, "branch-1", "", "5")).toBeNull();
    expect(rangeTargetId(12, "branch-1", "3", "")).toBeNull();
    expect(rangeTargetId(12, "branch-1", " ", "5")).toBeNull();
  });
});

describe("shareButtonMode", () => {
  const on = { enabled: true, max_days: 30 };
  const off = { enabled: false, max_days: 30 };
  it("offers uploaders and admins the dialog that makes links while the project shares", () => {
    expect(shareButtonMode("uploader", on, false)).toBe("create");
    expect(shareButtonMode("admin", on, false)).toBe("create");
    expect(shareButtonMode("admin", { enabled: true, max_days: null }, false)).toBe("create");
  });
  it("hides the button while sharing is off, except from admins, who get the hint", () => {
    expect(shareButtonMode("uploader", off, false)).toBeNull();
    expect(shareButtonMode("admin", off, false)).toBe("hint");
    // a project saved before sharing existed has no sharing settings: off
    expect(shareButtonMode("uploader", undefined, false)).toBeNull();
    expect(shareButtonMode("admin", undefined, false)).toBe("hint");
  });
  it("never shows the button to viewers, outsiders or on a shared page", () => {
    expect(shareButtonMode("viewer", on, false)).toBeNull();
    expect(shareButtonMode(null, on, false)).toBeNull();
    expect(shareButtonMode(undefined, on, false)).toBeNull();
    expect(shareButtonMode("admin", on, true)).toBeNull();
    expect(shareButtonMode("admin", off, true)).toBeNull();
  });
});

describe("sharedWhat", () => {
  it("names what the link shows by kind, never by a database id", () => {
    expect(sharedWhat({ target_type: "run", branch: null, range: null })).toBe("This run, its samples and their transcripts");
    expect(sharedWhat({ target_type: "sample", branch: null, range: null })).toBe("This sample, all its branches");
    expect(sharedWhat({ target_type: "branch", branch: "branch-1", range: null })).toBe("Branch branch-1 of this sample");
    expect(sharedWhat({ target_type: "range", branch: "branch-1", range: { from: 3, to: 6 } })).toBe("Messages #3–#6 on branch-1");
    expect(sharedWhat({ target_type: "range", branch: "branch-0", range: { from: 4, to: 4 } })).toBe("Message #4 on branch-0");
    for (const t of ["run", "sample", "branch", "range"] as const) expect(sharedWhat({ target_type: t, branch: "b", range: { from: 1, to: 2 } })).not.toMatch(/\d{3}/);
  });
});
