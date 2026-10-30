import { describe, expect, it } from "vitest";
import type { CiSource, SetupRepo } from "../api";
import { CI_OPTIONS, MAX_LINK_REPOS, ciLabel, firstChoice, linkable, newProjectLink, readPrefill } from "./github";

describe("newProjectLink and readPrefill", () => {
  it("round-trip the installation's repositories", () => {
    const link = newProjectLink(["org/evals", "org/cosmos"], 42);
    expect(link).toBe("/projects/new?repos=org%2Fevals%2Corg%2Fcosmos&installation_id=42");
    expect(readPrefill(new URL(link, "http://x").searchParams)).toEqual({ repos: ["org/evals", "org/cosmos"], installationId: 42, dropped: 0 });
  });

  it("drops what is not a repository, duplicates and a bad id", () => {
    const search = new URLSearchParams({ repos: "org/evals, nope,https://github.com/org/evals.git,,a/b", installation_id: "-3" });
    expect(readPrefill(search)).toEqual({ repos: ["org/evals", "a/b"], installationId: null, dropped: 0 });
    expect(readPrefill(new URLSearchParams({ installation_id: "7" }))).toEqual({ repos: [], installationId: null, dropped: 0 });
    expect(readPrefill(new URLSearchParams())).toEqual({ repos: [], installationId: null, dropped: 0 });
  });

  it("keeps as many repositories as a request takes and counts the rest", () => {
    const names = Array.from({ length: MAX_LINK_REPOS + 3 }, (_, i) => `org/r${i}`);
    const prefill = readPrefill(new URLSearchParams({ repos: names.join(","), installation_id: "9" }));
    expect(prefill.repos).toEqual(names.slice(0, MAX_LINK_REPOS));
    expect(prefill.dropped).toBe(3);
    expect(prefill.installationId).toBe(9);
  });
});

describe("linkable and firstChoice", () => {
  const repo = (full_name: string, linked: boolean): SetupRepo => ({ full_name, private: true, default_branch: "main", linked, project: null });

  it("offers only repositories no project links yet", () => {
    expect(linkable([repo("o/a", false), repo("o/b", true), repo("o/c", false)])).toEqual(["o/a", "o/c"]);
  });

  it("chooses at first no more repositories than one link takes", () => {
    const many = Array.from({ length: 30 }, (_, i) => repo(`o/r${i}`, i === 0));
    expect(firstChoice(many)).toEqual(linkable(many).slice(0, MAX_LINK_REPOS));
    expect(firstChoice(many)).toHaveLength(MAX_LINK_REPOS);
    expect(firstChoice([repo("o/a", false)])).toEqual(["o/a"]);
  });
});

describe("ciLabel", () => {
  const ci: CiSource = { via: "ci", repository: "org/evals", workflow: "cosmos", run_id: "7001", run_attempt: "1", actor: "octo", event: "push", pr: null, url: null };

  it("names the workflow run", () => {
    expect(ciLabel(ci)).toBe("GitHub Actions · cosmos #7001");
    expect(ciLabel({ ...ci, run_attempt: "2" })).toBe("GitHub Actions · cosmos #7001 (attempt 2)");
    expect(ciLabel({ ...ci, workflow: null, run_id: null })).toBe("GitHub Actions · workflow");
  });

  it("is null for uploads with a token", () => {
    expect(ciLabel({ via: "cli" })).toBeNull();
    expect(ciLabel(undefined)).toBeNull();
  });

  it("lists every CI option once", () => {
    expect(CI_OPTIONS.map((o) => o.key).sort()).toEqual(["check_run", "comment", "pin_on_merge", "upload"]);
  });
});
