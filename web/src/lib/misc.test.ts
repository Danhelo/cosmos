import { describe, expect, it } from "vitest";
import { formatBytes, formatMonths, plural, queueLine, timeAgo, truncate } from "./format";
import { headlineParts, highlightParts, snippet } from "./highlight";
import { branchHref, messageHref, momentHref } from "./links";
import { defaultBranch, defaultDiffPair, edgeLabel, layoutTree, treeFitsAcross } from "./tree";

describe("tree helpers", () => {
  it("draws a tree across only where its labels stay readable, else top to bottom", () => {
    // three branches deep (a chain of two rollbacks): across the whole main column, not beside the side panel
    expect(treeFitsAcross(1120, 3)).toBe(true);
    expect(treeFitsAcross(840, 3)).toBe(false);
    expect(treeFitsAcross(840, 2)).toBe(true);
    expect(treeFitsAcross(300, 1)).toBe(true);
  });

  const branches = [
    { key: "branch-0", index: 0, parent: null, status: "rolled_back" as const },
    { key: "branch-1", index: 1, parent: "branch-0", status: "rolled_back" as const },
    { key: "branch-2", index: 2, parent: "branch-0", status: "completed" as const },
    { key: "branch-3", index: 3, parent: "branch-1", status: "error" as const },
  ];
  it("lays out depth by ancestry and centres parents over children", () => {
    const pos = Object.fromEntries(layoutTree(branches).map((p) => [p.key, p]));
    expect(pos["branch-0"]!.depth).toBe(0);
    expect(pos["branch-3"]!.depth).toBe(2);
    expect(pos["branch-3"]!.slot).toBe(0);
    expect(pos["branch-2"]!.slot).toBe(1);
    expect(pos["branch-0"]!.slot).toBe(0.5);
  });
  it("survives orphans and cycles", () => {
    const pos = layoutTree([
      { key: "a", index: 0, parent: "missing" },
      { key: "b", index: 1, parent: "c" },
      { key: "c", index: 2, parent: "b" },
    ]);
    expect(pos.map((p) => p.key).sort()).toEqual(["a", "b", "c"]);
  });
  it("labels edges with revision and reason, truncated", () => {
    expect(edgeLabel({ fork_revision: 17, fork_reason: "try the coder" })).toEqual({ short: "r17: try the coder", full: "r17: try the coder" });
    const long = edgeLabel({ fork_revision: 3, fork_reason: "x".repeat(80) }, 20);
    expect(long.short).toHaveLength(20);
    expect(long.short.endsWith("…")).toBe(true);
    expect(edgeLabel({ fork_revision: null, fork_reason: "" }).full).toBe("r?");
  });
  it("opens the adopted branch and diffs the newest against its parent", () => {
    expect(defaultBranch(branches)).toBe("branch-2");
    expect(defaultBranch([{ key: "x", index: 0, status: null }])).toBe("x");
    expect(defaultDiffPair(branches)).toEqual(["branch-1", "branch-3"]);
    expect(defaultDiffPair([branches[0]!])).toBeUndefined();
  });
});

describe("format", () => {
  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512\u00a0B");
    expect(formatBytes(1536)).toBe("1.5\u00a0KB");
    expect(formatBytes(6_120_000)).toBe("5.8\u00a0MB");
    expect(formatBytes(null)).toBe("–");
  });
  it("formats projected durations and plurals", () => {
    expect(formatMonths(null)).toBe("–");
    expect(formatMonths(1)).toBe("1 month");
    expect(formatMonths(7.6)).toBe("8 months");
    expect(formatMonths(30)).toBe("3 years");
    expect(formatMonths(66180)).toBe("100+ years");
    expect(plural(1, "scenario")).toBe("1 scenario");
    expect(plural(6, "scenario")).toBe("6 scenarios");
  });
  it("says how the job queue is doing", () => {
    expect(queueLine({ queued: 0, oldest_queued_seconds: null, running: 0, failed_last_day: 0 })).toBe("jobs queued, 0 running");
    expect(queueLine({ queued: 1, oldest_queued_seconds: 5, running: 1, failed_last_day: 0 })).toBe("job queued (oldest 5 s), 1 running");
    expect(queueLine({ queued: 7, oldest_queued_seconds: 1800, running: 0, failed_last_day: 2 })).toBe("jobs queued (oldest 30 min), 0 running, 2 failures in the last day");
  });
  it("formats relative times", () => {
    const now = new Date("2026-10-21T12:00:00Z");
    expect(timeAgo("2026-10-21T11:59:50Z", now)).toBe("just now");
    expect(timeAgo("2026-10-21T11:00:00Z", now)).toBe("1h ago");
    expect(timeAgo("2026-10-18T12:00:00Z", now)).toBe("3d ago");
    expect(timeAgo(null, now)).toBe("–");
  });
  it("truncates with an ellipsis", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});

describe("highlight", () => {
  it("marks query words case-insensitively and ignores operators", () => {
    expect(highlightParts("Ship it now", '"ship" -later or now')).toEqual([
      { text: "Ship", match: true },
      { text: " it ", match: false },
      { text: "now", match: true },
    ]);
    expect(highlightParts("a.b", "a.b")).toEqual([{ text: "a.b", match: true }]);
  });
  it("cuts a window around the first match", () => {
    const text = `${"x".repeat(300)} needle ${"y".repeat(300)}`;
    const s = snippet(text, "needle", 20);
    expect(s.startsWith("…")).toBe(true);
    expect(s).toContain("needle");
    expect(s.length).toBeLessThan(50);
  });
  it("splits a server headline on its match markers", () => {
    expect(headlineParts("ran the \u0001test\u0002 suite, \u0001tests\u0002 pass")).toEqual([
      { text: "ran the ", match: false },
      { text: "test", match: true },
      { text: " suite, ", match: false },
      { text: "tests", match: true },
      { text: " pass", match: false },
    ]);
    expect(headlineParts("no markers")).toEqual([{ text: "no markers", match: false }]);
    expect(headlineParts("\u0001open")).toEqual([{ text: "open", match: true }]);
    expect(headlineParts("")).toEqual([]);
  });
});

describe("links", () => {
  it("builds moment and message links", () => {
    expect(momentHref(7, "branch-1", 18)).toBe("/samples/7?branch=branch-1&rev=18");
    expect(momentHref(7, "branch-1", null)).toBe("/samples/7?branch=branch-1");
    expect(messageHref(7, "branch-1", "channel", 4)).toBe("/samples/7?branch=branch-1&kind=channel#msg-4");
    expect(messageHref(7, "main", "agent", 12, "researcher")).toBe("/samples/7?branch=main&kind=agent&agent=researcher#msg-12");
    // the agent only goes with the agent kind
    expect(messageHref(7, "main", "chat", 3, "researcher")).toBe("/samples/7?branch=main&kind=chat#msg-3");
    expect(branchHref(7, "branch-1")).toBe("/samples/7?branch=branch-1");
  });
  it("turns on the Replayed toggle for a replayed op", () => {
    expect(momentHref(38, "branch-1", 10, true)).toBe("/samples/38?branch=branch-1&rev=10&replayed=1");
    expect(momentHref(38, "branch-1", 10, false)).toBe("/samples/38?branch=branch-1&rev=10");
  });
});

// --- the shell (spec 14 §5.3): layouts, reading pages, places, scope, the runs list's path --------------

import type { Me } from "../api";
import { RUNS_KEYS, runsPath, runsRedirect } from "./projects";
import { knownProject, noteStudyProject, resetScope, scopeKey } from "./scope";
import { activePlace, inProjectScope, isReadingPage, parseSidebarModes, places, settingsSections, shellLayout, shellScope } from "./shell";

const viewer = (projects = [{ slug: "default", name: "Default", role: "viewer" as const }]) => ({ login: "ada", projects }) as unknown as Me;

describe("shell layout", () => {
  it("puts blind review and a judge audit's item in the review layout, and the judge audit page in the app", () => {
    for (const path of ["/studies/st4dy7ab/review", "/studies/st4dy7ab/review/samples/951", "/p/default/review/3/12"]) expect(shellLayout(path, viewer()), path).toBe("review");
    expect(shellLayout("/p/default/review/3", viewer())).toBe("app");
  });
  it("keeps the focused shell for consent, a project request and the welcome of someone in no project", () => {
    expect(shellLayout("/oauth/consent", viewer())).toBe("focused");
    expect(shellLayout("/projects/new", viewer())).toBe("focused");
    expect(shellLayout("/", viewer([]))).toBe("focused");
    for (const path of ["/", "/p/default", "/studies/st4dy7ab", "/inbox", "/samples/101"]) expect(shellLayout(path, viewer()), path).toBe("app");
  });
  it("knows the reading pages", () => {
    for (const path of ["/samples/101", "/compare", "/runs/k7q2m4xa/reports/writeup", "/pages/7"]) expect(isReadingPage(path), path).toBe(true);
    for (const path of ["/pages/new", "/pages/7/edit", "/runs/k7q2m4xa", "/p/default", "/samples/101/x"]) expect(isReadingPage(path), path).toBe(false);
  });
});

describe("shell places", () => {
  it("lists the six places, counting studies and agents only above 0", () => {
    const list = places("default", { studies: 2, runs: 16, agents: 0, interventions: 5 });
    expect(list.map((p) => p.label)).toEqual(["Home", "Studies", "Runs", "Interventions", "Highlights", "Agents"]);
    expect(list.map((p) => p.count)).toEqual([undefined, 2, 16, undefined, undefined, undefined]);
    expect(list.map((p) => p.to)).toEqual(["/p/default", "/p/default/studies", "/p/default/runs", "/p/default/interventions", "/p/default/highlights", "/p/default/agents"]);
    expect(places("default").every((p) => p.count === undefined)).toBe(true);
  });
  it("leaves out Studies and Interventions in a project without any, and keeps every place while counts load", () => {
    expect(places("default", { studies: 0, runs: 3, agents: 1, interventions: 0 }).map((p) => p.id)).toEqual(["home", "runs", "highlights", "agents"]);
    expect(places("default").map((p) => p.id)).toEqual(["home", "studies", "runs", "interventions", "highlights", "agents"]);
    // an older server sends no interventions count: the place stays
    expect(places("default", { studies: 0, runs: 3, agents: 1 }).map((p) => p.id)).toContain("interventions");
  });
  it("marks the place a page is in", () => {
    expect(activePlace("/p/default")).toBe("home");
    expect(activePlace("/p/default/")).toBe("home");
    expect(activePlace("/p/default/studies")).toBe("studies");
    expect(activePlace("/studies/st4dy7ab")).toBe("studies");
    for (const path of ["/p/default/runs", "/runs/k7q2m4xa", "/runs/k7q2m4xa/compare", "/samples/101", "/p/default/review/3"]) expect(activePlace(path), path).toBe("runs");
    expect(activePlace("/p/default/interventions")).toBe("interventions");
    expect(activePlace("/p/default/highlights")).toBe("highlights");
    expect(activePlace("/p/default/agents")).toBe("agents");
    expect(activePlace("/p/default/agents/vera")).toBe("agents");
    for (const path of ["/p/default/settings", "/p/default/search", "/inbox", "/"]) expect(activePlace(path), path).toBeUndefined();
  });
  it("links the settings nav's Agents to the Agents place", () => {
    const agents = settingsSections("default").find((s) => s.label === "Agents");
    expect(agents?.to).toBe("/p/default/agents");
  });
  it("reads the stored sidebar mode field by field", () => {
    expect(parseSidebarModes(null)).toEqual({ reading: "rail", other: "wide" });
    expect(parseSidebarModes("{nope")).toEqual({ reading: "rail", other: "wide" });
    expect(parseSidebarModes('{"reading":"wide","other":"sideways"}')).toEqual({ reading: "wide", other: "wide" });
    expect(parseSidebarModes('{"other":"rail"}')).toEqual({ reading: "rail", other: "rail" });
  });
});

describe("shell scope", () => {
  it("takes a study's page into its project's scope once its project is known", () => {
    resetScope();
    expect(inProjectScope("/studies/st4dy7ab")).toBe(true);
    expect(scopeKey("/studies/st4dy7ab")).toBe("study:st4dy7ab");
    expect(scopeKey("/studies/st4dy7ab/review")).toBeUndefined();
    expect(shellScope("/studies/st4dy7ab", viewer(), knownProject("/studies/st4dy7ab"))).toEqual({ pending: true });
    noteStudyProject("st4dy7ab", "default");
    expect(knownProject("/studies/st4dy7ab")).toBe("default");
    expect(shellScope("/studies/st4dy7ab", viewer(), knownProject("/studies/st4dy7ab"))).toEqual({ project: "default", pending: false });
    noteStudyProject("gone", null);
    expect(shellScope("/studies/gone", viewer(), knownProject("/studies/gone"))).toEqual({ project: undefined, pending: false });
    resetScope();
  });
  it("keeps the current project on the inbox, settings, the guide and compare, and none on the projects page and admin", () => {
    for (const path of ["/inbox", "/settings/tokens", "/guide", "/guide/agents", "/compare"]) expect(shellScope(path, viewer(), undefined, "default"), path).toEqual({ pending: false, sticky: "default" });
    for (const path of ["/", "/admin", "/admin/users", "/github/setup"]) expect(shellScope(path, viewer(), undefined, "default"), path).toEqual({ pending: false });
    // never a project the caller is not in
    expect(shellScope("/inbox", viewer(), undefined, "elsewhere")).toEqual({ pending: false });
  });
});

describe("the runs list's path", () => {
  it("builds /p/<slug>/runs with a query", () => {
    expect(runsPath("default")).toBe("/p/default/runs");
    expect(runsPath("default", "?tag=flaky")).toBe("/p/default/runs?tag=flaky");
    expect(runsPath("default", "pinned=true")).toBe("/p/default/runs?pinned=true");
    expect(runsPath("a b", new URLSearchParams({ pr: "22" }))).toBe("/p/a%20b/runs?pr=22");
  });
  it("sends Home's links with a runs filter on to the runs list, with the same query", () => {
    for (const key of RUNS_KEYS) expect(runsRedirect("default", `?${key}=1`), key).toBe(`/p/default/runs?${key}=1`);
    expect(runsRedirect("default", "?pr=22&sha=abc")).toBe("/p/default/runs?pr=22&sha=abc");
    expect(runsRedirect("default", "")).toBeNull();
    expect(runsRedirect("default", "?panel=threads")).toBeNull();
  });
});
