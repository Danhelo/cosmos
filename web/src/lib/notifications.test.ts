import { describe, expect, it } from "vitest";
import type { AppNotification } from "../api";
import { byDay, countLabel, dayLabel, describe as describeNotification, runLabel } from "./notifications";

let nextId = 1;
const n = (kind: AppNotification["kind"], payload: Record<string, unknown>, created_at = "2026-10-29T12:00:00Z"): AppNotification => ({
  id: nextId++,
  kind,
  project: "default",
  payload,
  url: "/runs/r1",
  created_at,
  read_at: null,
});

describe("describe", () => {
  it("says who did what, and where", () => {
    expect(describeNotification(n("mention", { author: "otto", where: "release_team / l1 / epoch 1 · branch-0 #1", body: "@vera look" }))).toEqual({
      title: "@otto mentioned you",
      where: "release_team / l1 / epoch 1 · branch-0 #1",
      excerpt: "@vera look",
      tone: "mention",
    });
    expect(describeNotification(n("reply", { author: "vera", where: "run x", excerpt: "agreed" }))).toMatchObject({ title: "@vera replied in a thread you wrote in", excerpt: "agreed" });
    // an agent's answer to a mention you wrote
    expect(describeNotification(n("reply", { author: "codex-dan", author_kind: "agent", mention_id: 4, where: "run x", excerpt: "Off-seat." }))).toMatchObject({ title: "@codex-dan answered you", excerpt: "Off-seat." });
    expect(describeNotification(n("highlight_confirmed", { confirmed_by: "pam", where: "w" }))).toMatchObject({ title: "@pam confirmed your highlight", tone: "highlight" });
  });
  it("tells runs ready from failed", () => {
    expect(describeNotification(n("run_ready", { run_slug: "k7q2", run_name: "release check", status: "ready", samples: 3 })).title).toBe("Your run release check is ready · 3 samples");
    const failed = describeNotification(n("run_ready", { run_slug: "k7q2", run_name: "run k7q2", status: "failed", error: "none of the logs could be parsed" }));
    expect(failed).toEqual({ title: "Your run k7q2 failed to parse", excerpt: "none of the logs could be parsed", tone: "danger" });
  });
  it("covers the other specs' kinds and survives odd payloads", () => {
    expect(describeNotification(n("saved_search", { name: "coder failures", hits: 1, run_slug: "r9" }))).toMatchObject({ title: "“coder failures”: 1 new hit", where: "in run r9" });
    expect(describeNotification(n("regression", { run_slug: "r9", summary: "2 newly dirty" }))).toMatchObject({ title: "Run r9 has a regression", excerpt: "2 newly dirty" });
    expect(describeNotification(n("feedback_status", { status: "fixed", title: "Typo" }))).toMatchObject({ title: "Your feedback is now fixed", where: "Typo" });
    expect(describeNotification(n("mention", { author: { evil: true }, body: 5 })).title).toBe("@ mentioned you");
    expect(describeNotification({ ...n("mention", {}), kind: "agent_reply" as AppNotification["kind"] }).title).toBe("agent reply");
  });
  it("names runs once", () => {
    expect(runLabel("run k7q2", "k7q2")).toBe("run k7q2");
    expect(runLabel(null, "k7q2")).toBe("run k7q2");
    expect(runLabel("main @ abc1234", "k7q2")).toBe("run main @ abc1234");
  });
});

describe("days", () => {
  const now = new Date(2026, 9, 29, 15, 0);
  it("labels today and yesterday", () => {
    expect(dayLabel(new Date(2026, 9, 29, 1, 0).toISOString(), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 9, 28, 23, 0).toISOString(), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 9, 20).toISOString(), now)).not.toMatch(/Today|Yesterday/);
    expect(dayLabel("not a date", now)).toBe("Earlier");
  });
  it("groups runs of the same day", () => {
    const items = [n("mention", {}, new Date(2026, 9, 29, 9).toISOString()), n("reply", {}, new Date(2026, 9, 29, 8).toISOString()), n("reply", {}, new Date(2026, 9, 28, 8).toISOString())];
    expect(byDay(items, now).map((g) => [g.day, g.items.length])).toEqual([
      ["Today", 2],
      ["Yesterday", 1],
    ]);
  });
  it("caps the bell's count", () => {
    expect(countLabel(3)).toBe("3");
    expect(countLabel(12)).toBe("9+");
  });
});
