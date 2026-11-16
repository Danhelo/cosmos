import { describe, expect, it } from "vitest";
import type { AppNotification } from "../api";
import { byGroup, countLabel, describe as describeNotification, groupOf } from "./notifications";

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
    // a Markdown excerpt shows as plain text (spec 15 §2.7)
    expect(describeNotification(n("reply", { author: "vera", where: "run x", excerpt: "**Off-seat** on `#16`, see [the run](https://example.org/r)" })).excerpt).toBe("Off-seat on #16, see the run");
    expect(describeNotification(n("mention", { author: "otto", body: "# Heading\n\n- one" })).excerpt).toBe("Heading\none");
    // an agent's answer to a mention you wrote
    expect(describeNotification(n("reply", { author: "codex-dan", author_kind: "agent", mention_id: 4, where: "run x", excerpt: "Off-seat." }))).toMatchObject({ title: "@codex-dan answered you", excerpt: "Off-seat." });
    expect(describeNotification(n("highlight_confirmed", { confirmed_by: "pam", where: "w" }))).toMatchObject({ title: "@pam confirmed your highlight", tone: "highlight" });
  });
  it("tells runs ready from failed", () => {
    expect(describeNotification(n("run_ready", { run_slug: "k7q2", run_name: "release check", status: "ready", samples: 3 }))).toEqual({ title: "Your run is ready · 3 samples", run: { name: "release check", pr: null }, tone: "ok" });
    const failed = describeNotification(n("run_ready", { run_slug: "k7q2", run_name: null, pr: 24, status: "failed", error: "none of the logs could be parsed" }));
    expect(failed).toEqual({ title: "Your run failed to parse", excerpt: "none of the logs could be parsed", run: { name: "k7q2", pr: 24 }, tone: "danger" });
  });
  it("names the run and its PR apart from the title", () => {
    expect(describeNotification(n("mention", { author: "otto", where: "w", run_slug: "k7q2", run_name: "release check", pr: 24 })).run).toEqual({ name: "release check", pr: 24 });
    // notifications written before payloads carried a PR, and odd PRs
    expect(describeNotification(n("regression", { run_slug: "r9" })).run).toEqual({ name: "r9", pr: null });
    expect(describeNotification(n("regression", { run_slug: "r9", pr: "24" })).run).toEqual({ name: "r9", pr: null });
    expect(describeNotification(n("regression", { run_slug: "r9", pr: 2.5 })).run).toEqual({ name: "r9", pr: null });
    expect(describeNotification(n("feedback_status", { status: "done", title: "Typo" })).run).toBeUndefined();
    expect(describeNotification(n("mention", { author: "otto" })).run).toBeUndefined();
    // a comment on the run itself is where the run line already says
    expect(describeNotification(n("reply", { author: "vera", target_type: "run", where: "run release check", run_slug: "k7q2", run_name: "release check" }))).toMatchObject({ where: undefined, run: { name: "release check" } });
  });
  it("covers the other specs' kinds and survives odd payloads", () => {
    expect(describeNotification(n("saved_search", { name: "coder failures", hits: 1, run_slug: "r9" }))).toMatchObject({ title: "“coder failures”: 1 new hit", run: { name: "r9", pr: null } });
    expect(describeNotification(n("regression", { run_slug: "r9", summary: "2 newly dirty" }))).toMatchObject({ title: "Regression against the baseline", excerpt: "2 newly dirty" });
    expect(describeNotification(n("feedback_status", { status: "fixed", title: "Typo" }))).toMatchObject({ title: "Your feedback is now fixed", where: "Typo" });
    expect(describeNotification(n("mention", { author: { evil: true }, body: 5 })).title).toBe("@ mentioned you");
    expect(describeNotification({ ...n("mention", {}), kind: "agent_reply" as AppNotification["kind"] }).title).toBe("agent reply");
  });
});

describe("groups", () => {
  it("puts each kind in its section, and kinds added later under Other", () => {
    expect(groupOf("mention").label).toBe("Mentions & replies");
    expect(groupOf("highlight_confirmed").label).toBe("Mentions & replies");
    expect(groupOf("regression").label).toBe("Runs & regressions");
    expect(groupOf("saved_search").label).toBe("Runs & regressions");
    expect(groupOf("feedback_status").label).toBe("Feedback");
    expect(groupOf("agent_reply")).toEqual({ key: "other", label: "Other" });
  });
  it("orders the sections and keeps each one newest first", () => {
    const items = [n("run_ready", {}), n("feedback_status", {}), n("reply", {}), n("agent_reply" as AppNotification["kind"], {}), n("mention", {}), n("regression", {})];
    const groups = byGroup(items);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.kind)])).toEqual([
      ["Mentions & replies", ["reply", "mention"]],
      ["Runs & regressions", ["run_ready", "regression"]],
      ["Feedback", ["feedback_status"]],
      ["Other", ["agent_reply"]],
    ]);
    expect(byGroup([n("feedback_status", {})]).map((g) => g.key)).toEqual(["feedback"]);
  });
});

describe("the bell", () => {
  it("caps its count", () => {
    expect(countLabel(3)).toBe("3");
    expect(countLabel(12)).toBe("9+");
  });
});
