import { describe, expect, it } from "vitest";
import type { Me } from "../api";
import { ACCOUNT_SECTIONS, adminAttention, adminSections, attentionText, documentTitle, inProjectScope, isFocusedPage, settingsPath, settingsSections, settingsTab } from "./shell";

const me = (over: Partial<Me> = {}): Me => ({
  login: "ada",
  name: null,
  avatar_url: null,
  role: "viewer",
  site_role: "user",
  projects: [{ slug: "default", name: "default", role: "viewer" }],
  project_creation: "approval",
  pending_requests: null,
  ...over,
});

describe("project scope", () => {
  it("covers a project's pages and its runs' and samples' pages", () => {
    for (const path of ["/p/default", "/p/default/settings/members", "/runs/k7q2m4xa", "/runs/k7q2m4xa/compare", "/samples/101"]) expect(inProjectScope(path), path).toBe(true);
  });
  it("leaves out the pages above any project", () => {
    for (const path of ["/", "/inbox", "/settings/tokens", "/admin", "/admin/users", "/compare", "/projects/new", "/github/setup", "/p/", "/runs/"]) expect(inProjectScope(path), path).toBe(false);
  });
});

describe("focused pages", () => {
  it("are consent, the project request and the welcome page", () => {
    expect(isFocusedPage("/oauth/consent", me())).toBe(true);
    expect(isFocusedPage("/projects/new", me())).toBe(true);
    expect(isFocusedPage("/", me({ projects: [] }))).toBe(true);
  });
  it("leave the home page of a member, and wait for /api/me", () => {
    expect(isFocusedPage("/", me())).toBe(false);
    expect(isFocusedPage("/", undefined)).toBe(false);
    expect(isFocusedPage("/inbox", me({ projects: [] }))).toBe(false);
  });
});

describe("what waits for a site admin", () => {
  it("counts requests and new reports for site admins only", () => {
    const admin = me({ site_role: "site_admin", pending_requests: 2, new_feedback: 1 });
    expect(adminAttention(admin)).toEqual({ requests: 2, reports: 1, total: 3 });
    expect(attentionText(adminAttention(admin))).toBe("2 project requests · 1 new report");
    expect(adminAttention(me({ pending_requests: 4, new_feedback: 4 }))).toEqual({ requests: 0, reports: 0, total: 0 });
    expect(attentionText(adminAttention(me({ site_role: "site_admin", pending_requests: 1, new_feedback: null })))).toBe("1 project request");
    expect(attentionText({ requests: 0, reports: 0, total: 0 })).toBe("");
  });
  it("shows the counts on the admin sections", () => {
    const items = adminSections({ requests: 2, reports: 0, total: 2 });
    expect(items.map((i) => i.to)).toEqual(["/admin", "/admin/users", "/admin/projects", "/admin/feedback", "/admin/server", "/github/setup"]);
    expect(items.find((i) => i.to === "/admin/projects")?.count).toBe(2);
    expect(items.find((i) => i.to === "/admin/feedback")?.count).toBeUndefined();
    expect(items[0]?.end).toBe(true);
  });
});

describe("shell sections", () => {
  it("keeps Connected apps active while an app is being connected", () => {
    expect(ACCOUNT_SECTIONS.find((s) => s.also?.includes("/settings/agents/connect"))?.to).toBe("/settings/connected-apps");
  });
  it("groups the project settings, General first", () => {
    const items = settingsSections("red-team", { repos: 3 });
    expect(items.map((i) => i.group)).toEqual(["Project", "Project", "Data", "Data", "Review", "Review", "Review", "Automation"]);
    expect(items[0]).toMatchObject({ to: "/p/red-team/settings", label: "General", end: true });
    expect(items.find((i) => i.label === "Repositories & CI")).toMatchObject({ to: "/p/red-team/settings/repos", count: 3 });
    expect(items.at(-1)).toMatchObject({ to: "/p/red-team/settings/agents", label: "Agents" });
  });
  it("reads the settings tab from the URL", () => {
    expect(settingsTab("members")).toBe("members");
    expect(settingsTab(undefined)).toBe("general");
    expect(settingsTab("nope")).toBe("general");
    expect(settingsPath("a b", "general")).toBe("/p/a%20b/settings");
    expect(settingsPath("x", "health")).toBe("/p/x/settings/health");
  });
});

describe("document titles", () => {
  it("name the page, then its crumbs from the nearest, then cosmos", () => {
    expect(documentTitle("API tokens", ["Settings"])).toBe("API tokens · Settings · cosmos");
    expect(documentTitle("detached run", [{ label: "default", to: "/p/default" }, { label: "Runs", title: false }])).toBe("detached run · default · cosmos");
    expect(documentTitle("Members", ["Red team", "Settings"])).toBe("Members · Settings · Red team · cosmos");
  });
  it("leave out empty parts, labels that are not text and repeats", () => {
    expect(documentTitle("")).toBe("cosmos");
    expect(documentTitle("Projects")).toBe("Projects · cosmos");
    expect(documentTitle("Runs", [null, undefined, false, "", { label: 42 }, "Runs"])).toBe("Runs · cosmos");
    expect(documentTitle("PR #4", [{ label: 7, title: "Run 7" }])).toBe("PR #4 · Run 7 · cosmos");
  });
});
