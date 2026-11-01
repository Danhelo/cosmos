import { describe, expect, it } from "vitest";
import type { Me, ProjectRequest } from "../api";
import {
  bytesToGb,
  canDeleteComment,
  canPin,
  gbToBytes,
  hasRole,
  normalizeRepo,
  parseRepos,
  pickProject,
  projectFromPath,
  projectPath,
  quotaPct,
  quotaTone,
  recentRequests,
  roleIn,
  slugify,
  slugProblem,
  unseenDecisions,
} from "./projects";

const me = (fields: Partial<Me> = {}): Me => ({
  login: "ada",
  name: null,
  avatar_url: null,
  role: "uploader",
  site_role: "user",
  projects: [
    { slug: "alpha", name: "Alpha", role: "uploader" },
    { slug: "beta", name: "Beta", role: "viewer" },
  ],
  project_creation: "approval",
  pending_requests: null,
  ...fields,
});

describe("project roles", () => {
  it("orders viewer < uploader < admin", () => {
    expect(hasRole("admin", "uploader")).toBe(true);
    expect(hasRole("uploader", "uploader")).toBe(true);
    expect(hasRole("viewer", "uploader")).toBe(false);
    expect(hasRole(null, "viewer")).toBe(false);
  });
  it("gives the caller's role in a project, admin everywhere for site admins", () => {
    expect(roleIn(me(), "alpha")).toBe("uploader");
    expect(roleIn(me(), "beta")).toBe("viewer");
    expect(roleIn(me(), "gamma")).toBeNull();
    expect(roleIn(me({ site_role: "site_admin" }), "gamma")).toBeNull();
    expect(roleIn(undefined, "alpha")).toBeNull();
    expect(roleIn(me(), undefined)).toBeNull();
  });
  it("lets a comment be deleted and a run pinned by the role in its own project, not the highest anywhere", () => {
    // admin of alpha, viewer of beta: `role` is the highest, which the server never checks
    const mixed = me({ role: "admin", projects: [{ slug: "alpha", name: "Alpha", role: "admin" }, { slug: "beta", name: "Beta", role: "viewer" }] });
    expect(canDeleteComment(mixed, "bo", "alpha")).toBe(true);
    expect(canDeleteComment(mixed, "bo", "beta")).toBe(false);
    expect(canDeleteComment(mixed, "ada", "beta")).toBe(true); // their own
    expect(canDeleteComment(undefined, "ada", "alpha")).toBe(false);
    expect(canPin(mixed, "alpha")).toBe(true);
    expect(canPin(mixed, "beta")).toBe(false);
    expect(canPin(me(), "alpha")).toBe(true);
    expect(canPin(me(), "gamma")).toBe(false);
    expect(canPin(undefined, "alpha")).toBe(false);
  });
});

describe("project paths", () => {
  it("builds and reads /p/<slug> paths", () => {
    expect(projectPath("alpha")).toBe("/p/alpha");
    expect(projectPath("alpha", "/settings/members")).toBe("/p/alpha/settings/members");
    expect(projectPath("alpha", "?pr=3")).toBe("/p/alpha?pr=3");
    expect(projectFromPath("/p/alpha/interventions")).toBe("alpha");
    expect(projectFromPath("/p/alpha")).toBe("alpha");
    expect(projectFromPath("/runs/abc")).toBeUndefined();
    expect(projectFromPath("/projects/new")).toBeUndefined();
  });
  it("picks the remembered project while the caller can still open it, else the first", () => {
    const { projects } = me();
    expect(pickProject(projects, "beta")?.slug).toBe("beta");
    expect(pickProject(projects, "gone")?.slug).toBe("alpha");
    expect(pickProject(projects, null)?.slug).toBe("alpha");
    expect(pickProject([], "beta")).toBeUndefined();
  });
});

describe("slugs", () => {
  it("follows the server's rule", () => {
    expect(slugProblem("red-team")).toBeNull();
    expect(slugProblem("a1")).toBeNull();
    expect(slugProblem("")).toMatch(/short name/);
    expect(slugProblem("a")).toMatch(/2 to 39/);
    expect(slugProblem("-red")).toMatch(/2 to 39/);
    expect(slugProblem("Red")).toMatch(/2 to 39/);
    expect(slugProblem("a".repeat(40))).toMatch(/2 to 39/);
    expect(slugProblem("admin")).toMatch(/reserved/);
    expect(slugProblem("new")).toMatch(/reserved/);
  });
  it("suggests a slug from a name", () => {
    expect(slugify("Red Team / Evals")).toBe("red-team-evals");
    expect(slugify("  Café  Δ evals ")).toBe("cafe-evals");
    expect(slugify("x".repeat(60))).toHaveLength(39);
    expect(slugify(`${"a".repeat(38)} b`)).toBe("a".repeat(38));
    expect(slugify("!!!")).toBe("");
  });
});

describe("repositories", () => {
  it("accepts owner/name and GitHub URLs", () => {
    expect(normalizeRepo("Danhelo/cosmos")).toBe("Danhelo/cosmos");
    expect(normalizeRepo(" https://github.com/Danhelo/cosmos.git ")).toBe("Danhelo/cosmos");
    expect(normalizeRepo("github.com/Danhelo/cosmos/")).toBe("Danhelo/cosmos");
    expect(normalizeRepo("cosmos")).toBeNull();
    expect(normalizeRepo("a/b/c")).toBeNull();
    expect(normalizeRepo("")).toBeNull();
  });
  it("splits a textarea into repos, dropping duplicates and keeping the invalid ones apart", () => {
    expect(parseRepos("a/b, c/d\nA/B  nope")).toEqual({ repos: ["a/b", "c/d"], invalid: ["nope"] });
    expect(parseRepos("   ")).toEqual({ repos: [], invalid: [] });
  });
});

describe("quotas", () => {
  const GB = 1024 ** 3;
  it("measures use against the quota", () => {
    expect(quotaPct(5, 10)).toBe(50);
    expect(quotaPct(20, 10)).toBe(100);
    expect(quotaPct(5, null)).toBeNull();
    expect(quotaPct(5, 0)).toBeNull();
    expect(quotaTone(null)).toBe("ok");
    expect(quotaTone(79)).toBe("ok");
    expect(quotaTone(80)).toBe("warn");
    expect(quotaTone(100)).toBe("danger");
  });
  it("reads a GB field: empty is the server default, 0 unlimited", () => {
    expect(gbToBytes("")).toBeNull();
    expect(gbToBytes(" 0 ")).toBe(0);
    expect(gbToBytes("1.5")).toBe(1.5 * GB);
    expect(gbToBytes("-1")).toBeUndefined();
    expect(gbToBytes("lots")).toBeUndefined();
    expect(bytesToGb(null)).toBe("");
    expect(bytesToGb(20 * GB)).toBe("20");
    expect(bytesToGb(1.256 * GB)).toBe("1.26");
  });
});

describe("request news on the home page", () => {
  const NOW = Date.parse("2026-10-29T12:00:00Z");
  const person = (login: string) => ({ id: login.length, login, name: null, avatar_url: null });
  const request = (id: number, fields: Partial<ProjectRequest>): ProjectRequest => ({
    id,
    slug: `p-${id}`,
    name: `P ${id}`,
    description: "",
    repos: [],
    reason: "",
    status: "pending",
    requested_by: person("ada"),
    decided_by: null,
    decided_at: null,
    note: null,
    project: null,
    installation_id: null,
    created_at: "2026-09-01T00:00:00Z",
    ...fields,
  });
  const items = [
    request(1, {}),
    request(2, { status: "approved", decided_at: "2026-10-28T12:00:00Z", project: "p-2" }),
    request(3, { status: "declined", decided_at: "2026-09-01T12:00:00Z" }),
    request(4, { requested_by: person("bob") }),
  ];
  it("keeps the caller's waiting requests and the ones decided lately", () => {
    expect(recentRequests(items, "ada", NOW).map((r) => r.id)).toEqual([1, 2]);
    expect(recentRequests(items, "bob", NOW).map((r) => r.id)).toEqual([4]);
  });
  it("shows a decision once", () => {
    const recent = recentRequests(items, "ada", NOW);
    expect(unseenDecisions(recent, new Set()).map((r) => r.id)).toEqual([2]);
    expect(unseenDecisions(recent, new Set([2]))).toEqual([]);
  });
});
