import { describe, expect, it } from "vitest";
import { ApiError, type AuditRow, type Comparison, type ProjectDetail, type ProjectRequest, type RunDetail, type RunSummary, type SampleDetail, type SavedSearch, type SetupState, type Tag } from "../api";
import { savedPath } from "../lib/searchQuery";
import { DEEP_SAMPLE, NO_BASELINE_RUN, setupMode, WIDE_RUN } from "./fixtures";
import { mockRequest } from "./server";

describe("mock projects from a GitHub App installation", () => {
  it("keeps the installation of a request and of a new project, as the server does", async () => {
    const request = await mockRequest<ProjectRequest>("POST", "/api/project-requests", {
      slug: "suite-three",
      name: "Suite three",
      repos: ["evals-lab/suite-03"],
      reason: "",
      installation_id: 5150,
    });
    expect(request.installation_id).toBe(5150);
    const listed = await mockRequest<{ items: ProjectRequest[] }>("GET", "/api/project-requests?status=pending");
    expect(listed.items.find((r) => r.id === request.id)?.installation_id).toBe(5150);

    const project = await mockRequest<ProjectDetail>("POST", "/api/projects", {
      slug: "suite-four",
      name: "Suite four",
      repos: ["evals-lab/suite-04"],
      installation_id: 5150,
    });
    expect(project.repos.map((r) => [r.full_name, r.app_installed])).toEqual([["evals-lab/suite-04", true]]);
  });

  it("refuses repos the installation does not cover", async () => {
    const body = { slug: "elsewhere", name: "Elsewhere", repos: ["someone/else"], reason: "", installation_id: 5150 };
    await expect(mockRequest("POST", "/api/project-requests", body)).rejects.toMatchObject({ status: 422 });
    await expect(mockRequest("POST", "/api/projects", { ...body, installation_id: 1 })).rejects.toBeInstanceOf(ApiError);
  });
});

describe("mock setup modes", () => {
  it("is claimed by its site admin unless the page asks for the first run", async () => {
    setupMode.value = undefined;
    const claimed = await mockRequest<SetupState>("GET", "/api/setup");
    expect(claimed).toMatchObject({ open: false, can_setup: true, user: { site_admin: true } });
    await expect(mockRequest("POST", "/api/setup/claim", { code: "ABCD" })).rejects.toMatchObject({ status: 409 });
  });

  it("shows the first run before and after the setup code, as the server does", async () => {
    setupMode.value = "open";
    const open = await mockRequest<SetupState>("GET", "/api/setup");
    expect(open).toMatchObject({ open: true, can_setup: false, user: null });
    expect(open.github_app).toBeUndefined();
    await expect(mockRequest("POST", "/api/setup/claim", { code: "wrong" })).rejects.toMatchObject({ status: 403 });
    const code = await mockRequest<SetupState>("POST", "/api/setup/claim", { code: "ABCD-EFGH" });
    expect(code).toMatchObject({ open: true, can_setup: true, user: null, projects: null });
    expect(code.github_app?.source).toBeNull();
    setupMode.value = undefined;
  });
});

describe("mock saved searches and interventions", () => {
  it("link a saved search to the query it saved, as the rail does (author=any when it names no author)", async () => {
    const { items } = await mockRequest<{ items: SavedSearch[] }>("GET", "/api/saved-searches");
    const messages = items.filter((s) => s.query.mode !== "events");
    expect(messages.length).toBeGreaterThan(0);
    for (const s of messages) expect(s.url).toBe(`/p/${s.project}${savedPath(s.query)}`);
  });

  it("count a run's ops as its Interventions tab lists them", async () => {
    const run = await mockRequest<RunSummary>("GET", "/api/runs/k7q2m4xa");
    const listed = await mockRequest<{ items: AuditRow[]; total: number }>("GET", "/api/interventions?run=k7q2m4xa&limit=500");
    expect(listed.total).toBe(run.interventions.applied + run.interventions.rejected);
    expect(listed.items.filter((i) => i.outcome === "rejected").length).toBe(run.interventions.rejected);
    expect(new Set(listed.items.map((i) => i.run_name))).toEqual(new Set([run.name]));
  });
});

describe("mock runs for the run and sample pages (spec 18)", () => {
  it("compares the rich run with its baseline on main: two regressions", async () => {
    const cmp = await mockRequest<Comparison>("GET", "/api/runs/k7q2m4xa/compare?base=auto");
    expect(cmp.auto).toBe(true);
    expect(cmp.base?.branch).toBe("main");
    expect(cmp.regressions).toHaveLength(2);
    expect(cmp.conclusion).not.toBe("pass");
  });

  it("answers base=auto with no baseline for the new runs", async () => {
    for (const slug of [NO_BASELINE_RUN, WIDE_RUN]) {
      const cmp = await mockRequest<Comparison>("GET", `/api/runs/${slug}/compare?base=auto`);
      expect(cmp.base, slug).toBeNull();
      expect(cmp.head.slug).toBe(slug);
    }
  });

  it("has a run of at least 150 samples in 6 x 4 cells, listed and counted like the others", async () => {
    const run = await mockRequest<RunDetail>("GET", `/api/runs/${WIDE_RUN}`);
    expect(run.samples.length).toBeGreaterThanOrEqual(150);
    expect(new Set(run.samples.map((s) => s.scenario)).size).toBe(6);
    expect(new Set(run.samples.map((s) => s.condition)).size).toBe(4);
    expect(run.health?.level).not.toBe("clean");
    const listed = await mockRequest<{ items: RunSummary[] }>("GET", "/api/runs?project=ma-auto-evals&limit=100");
    expect(listed.items.map((r) => r.slug)).toEqual(expect.arrayContaining([WIDE_RUN, NO_BASELINE_RUN]));
    const ops = await mockRequest<{ total: number }>("GET", `/api/interventions?run=${WIDE_RUN}&limit=1`);
    expect(ops.total).toBe(run.interventions.applied + run.interventions.rejected);
  });

  it("has three findings on the rich run: title and body, title only, neither", async () => {
    const run = await mockRequest<RunDetail>("GET", "/api/runs/k7q2m4xa");
    const shapes = (run.findings ?? []).map((f) => [Boolean(f.title), Boolean(f.body)]);
    expect(shapes).toEqual([
      [true, true],
      [true, false],
      [false, false],
    ]);
  });

  it("has a sample whose adopted branch has six ancestors and a long fork reason", async () => {
    const sample = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    const byKey = new Map(sample.branches.map((b) => [b.key, b]));
    const adopted = sample.branches.find((b) => b.status === "completed")!;
    let ancestors = 0;
    for (let b = adopted; b.parent; b = byKey.get(b.parent)!) ancestors += 1;
    expect(ancestors).toBe(6);
    expect(adopted.fork_reason.length).toBeGreaterThan(200);
  });

  it("forks each branch of the deep sample inside its parent, keeping the parent's posts up to the fork", async () => {
    const sample = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    const channel = async (key: string) =>
      (await mockRequest<{ items: { id: number; revision: number | null }[] }>("GET", `/api/samples/${DEEP_SAMPLE}/branches/${key}/messages?kind=channel&limit=500`)).items;
    for (const child of sample.branches.filter((b) => b.parent)) {
      const parent = sample.branches.find((b) => b.key === child.parent)!;
      expect(child.fork_revision!, child.key).toBeLessThan(parent.revisions);
      const [mine, theirs] = [await channel(child.key), await channel(parent.key)];
      const kept = theirs.filter((m) => m.revision! <= child.fork_revision!);
      expect(kept.length, child.key).toBeGreaterThan(0);
      expect(mine.slice(0, kept.length).map((m) => m.id)).toEqual(kept.map((m) => m.id));
      expect(mine.slice(kept.length).every((m) => m.revision! > child.fork_revision!)).toBe(true);
    }
    for (const branch of sample.branches) {
      const { interventions } = await mockRequest<{ interventions: { op: string; revision: number; payload: { to_revision?: number } }[] }>("GET", `/api/samples/${DEEP_SAMPLE}/branches/${branch.key}/events`);
      const child = sample.branches.find((b) => b.parent === branch.key);
      const rollbacks = interventions.filter((o) => o.op === "rollback");
      expect(rollbacks.map((o) => o.payload.to_revision), branch.key).toEqual(child ? [child.fork_revision] : []);
      expect(interventions.every((o) => o.revision <= branch.revisions), branch.key).toBe(true);
    }
  });

  it("names the big run's seven epochs in its manifest", async () => {
    const run = await mockRequest<RunDetail>("GET", `/api/runs/${WIDE_RUN}`);
    expect(run.manifest?.epochs).toBe(7);
  });

  it("has a model-chat assistant message with no content and a channel_post call", async () => {
    const { items } = await mockRequest<{ items: { role: string; content: string; tool_calls: { function: string; arguments: Record<string, unknown> }[] }[] }>(
      "GET",
      `/api/samples/${DEEP_SAMPLE}/branches/branch-6/messages?kind=chat&limit=500`,
    );
    const call = items.find((m) => m.role === "assistant" && m.content === "" && m.tool_calls.some((c) => c.function === "channel_post"));
    expect(typeof call?.tool_calls[0]?.arguments.message).toBe("string");
  });

  it("has a run with tags", async () => {
    const { items } = await mockRequest<{ items: Tag[] }>("GET", "/api/tags?target_type=run&target_id=k7q2m4xa");
    expect(items.length).toBeGreaterThan(0);
  });
});
