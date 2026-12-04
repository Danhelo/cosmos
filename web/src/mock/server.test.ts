import { describe, expect, it } from "vitest";
import { ApiError, loginUrl, type AuditRow, type Claim, type Comparison, type ProjectDetail, type ProjectHome, type ProjectRequest, type QuoteEvidence, type ReviewQueue, type ReviewSample, type RunDetail, type RunsEvidence, type RunSummary, type SampleDetail, type SavedSearch, type SetupState, type StudyDetail, type StudyReveal, type Tag } from "../api";
import { savedPath } from "../lib/searchQuery";
import { DEEP_SAMPLE, NO_BASELINE_RUN, setupMode, WIDE_RUN } from "./fixtures";
import { mockRequest } from "./server";
import { AUDIT_RUN, AUDIT_SAMPLE, resetStudyMock, STUDY } from "./studies";

describe("signing in", () => {
  it("sends a signed-out browser to the sign-in page, which carries where it was going", () => {
    expect(loginUrl("/p/evals-lab/runs?q=a b")).toBe("/auth/sign-in?next=%2Fp%2Fevals-lab%2Fruns%3Fq%3Da%20b");
  });
});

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
    const listed = await mockRequest<{ items: RunSummary[] }>("GET", "/api/runs?project=evals-lab&limit=100");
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

describe("mock study veil and blind review (spec 17)", () => {
  const REMOVED = ["verdict", "reasons", "people"];
  const OUTCOME = ["p", "holds", "agrees", "reason"];
  const FORBIDDEN = new Set(["verdict", "reasons", "people", "p", "holds", "agrees", "recount", "conclusions", "review", "transcript"]);

  /** Every forbidden key in a review payload, and every url that leaves the frame (the API test's walk). */
  function walk(value: unknown, path: string[] = [], found: string[] = []): string[] {
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, String(i)], found));
    else if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value)) {
        const inCitation = path.includes("citations");
        if (FORBIDDEN.has(key) || (key === "reason" && !inCitation)) found.push([...path, key].join("."));
        if (key === "url" && typeof v === "string" && (v.startsWith("/runs/") || v.startsWith("/samples/"))) found.push(`${[...path, key].join(".")}=${v}`);
        walk(v, [...path, key], found);
      }
    }
    return found;
  }

  it("shows the study by default; starting blind review veils it, a reveal closes it and nothing starts it again", async () => {
    resetStudyMock();
    const shown = await mockRequest<{ items: Claim[]; seen: boolean; blind: string }>("GET", `/api/studies/${STUDY}/claims`);
    expect([shown.seen, shown.blind]).toEqual([true, "none"]);
    expect(shown.items.every((c) => !c.veiled && c.verdict)).toBe(true);
    const detail = await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`);
    expect([detail.seen, detail.blind, Boolean(detail.conclusions)]).toEqual([true, "none", true]);
    expect((await mockRequest<RunDetail>("GET", `/api/runs/${AUDIT_RUN}`)).files.some((f) => f.veiled)).toBe(false);
    expect((await mockRequest<ProjectHome>("GET", "/api/projects/evals-lab/home")).study).toMatchObject({ seen: true, blind: "none" });
    // a reveal with blind review never started writes nothing
    expect((await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`)).seen).toBe(true);
    expect((await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`)).revealed_at).toBeNull();

    expect(await mockRequest("POST", `/api/studies/${STUDY}/blind`)).toEqual({ seen: false, blind: "open" });
    expect(await mockRequest("POST", `/api/studies/${STUDY}/blind`)).toEqual({ seen: false, blind: "open" });
    const open = await mockRequest<{ items: Claim[]; seen: boolean; blind: string }>("GET", `/api/studies/${STUDY}/claims`);
    expect([open.seen, open.blind, open.items.every((c) => c.veiled)]).toEqual([false, "open", true]);
    expect((await mockRequest<ReviewQueue>("GET", `/api/studies/${STUDY}/review`)).blind).toBe("open");
    expect((await mockRequest<ProjectHome>("GET", "/api/projects/evals-lab/home")).study).toMatchObject({ seen: false, blind: "open" });

    expect(await mockRequest("POST", `/api/studies/${STUDY}/reveal`)).toMatchObject({ seen: true, blind: "closed", via: "chose" });
    expect(await mockRequest("POST", `/api/studies/${STUDY}/blind`)).toEqual({ seen: true, blind: "closed" });
    expect((await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`)).blind).toBe("closed");

    resetStudyMock({ blind: true });
    expect((await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`)).blind).toBe("open");
    resetStudyMock({ seen: true });
    expect((await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`)).blind).toBe("closed");
    resetStudyMock();
  });

  it("veils every claim for a viewer reviewing blind, and a reveal lifts it", async () => {
    resetStudyMock({ blind: true });
    const before = await mockRequest<{ items: Claim[]; seen: boolean }>("GET", `/api/studies/${STUDY}/claims`);
    expect(before.seen).toBe(false);
    for (const c of before.items) {
      expect(c.veiled).toBe(true);
      for (const key of REMOVED) expect(c).not.toHaveProperty(key);
      for (const key of OUTCOME) expect(c.recount ?? {}).not.toHaveProperty(key);
    }
    const detail = await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`);
    expect(detail).not.toHaveProperty("conclusions");
    expect([detail.seen, detail.revealed_at, detail.has_writeup, detail.reports, detail.judge_audits.length]).toEqual([false, null, true, 5, 1]);
    expect(detail.question).toMatch(/^How does the setup/);
    expect(await mockRequest("GET", `/api/studies/${STUDY}/accuracy`)).toBeNull();
    const files = (await mockRequest<RunDetail>("GET", `/api/runs/${AUDIT_RUN}`)).files;
    expect(files.filter((f) => f.veiled).map((f) => f.path)).toEqual(["study/claims.json"]);
    await expect(mockRequest("GET", `/api/runs/${AUDIT_RUN}/files/study/claims.json`)).rejects.toMatchObject({ status: 409, message: "shown after you see the study" });

    const reveal = await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`);
    expect([reveal.seen, reveal.via]).toEqual([true, "chose"]);
    const again = await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`);
    expect(again).toEqual(reveal);
    const after = await mockRequest<{ items: Claim[]; seen: boolean }>("GET", `/api/studies/${STUDY}/claims`);
    expect(after.seen).toBe(true);
    expect(after.items.every((c) => !c.veiled && c.verdict)).toBe(true);
    expect((await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`)).conclusions).toBeTruthy();
    await expect(mockRequest("GET", `/api/runs/${AUDIT_RUN}/files/study/claims.json`)).resolves.toBeTruthy();
    // blind=1 still veils what the viewer has not answered
    expect((await mockRequest<{ items: Claim[] }>("GET", `/api/studies/${STUDY}/claims?blind=1`)).items.every((c) => c.veiled)).toBe(true);
  });

  it("unveils an answered claim, stores blind only before the study is seen, and answering every claim reveals it", async () => {
    resetStudyMock({ blind: true });
    const answered = await mockRequest<Claim>("POST", `/api/studies/${STUDY}/claims/3/reviews`, { judgement: "supported", blind: true, ms_to_answer: 9000 });
    expect([answered.veiled, answered.mine?.blind, answered.verdict]).toEqual([false, true, "checked"]);
    const claims = (await mockRequest<{ items: Claim[] }>("GET", `/api/studies/${STUDY}/claims`)).items;
    expect(claims.filter((c) => !c.veiled).map((c) => c.idx)).toEqual([3]);
    const second = await mockRequest<Claim>("POST", `/api/studies/${STUDY}/claims/3/reviews`, { judgement: "cant_tell", blind: true, revision_of: answered.mine!.first });
    expect(second.mine?.blind).toBe(false);
    for (const c of claims.filter((x) => x.idx !== 3)) await mockRequest("POST", `/api/studies/${STUDY}/claims/${c.idx}/reviews`, { judgement: "cant_tell", blind: true });
    const detail = await mockRequest<StudyDetail>("GET", `/api/studies/${STUDY}`);
    expect([detail.seen, detail.claims_answered]).toEqual([true, 9]);
    expect((await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`)).via).toBe("answered");
    const home = await mockRequest<ProjectHome>("GET", "/api/projects/evals-lab/home");
    expect(home.study?.seen).toBe(true);
    resetStudyMock({ seen: true });
    const late = await mockRequest<Claim>("POST", `/api/studies/${STUDY}/claims/1/reviews`, { judgement: "supported", blind: true });
    expect(late.mine?.blind).toBe(false);
    resetStudyMock({ blind: true });
    expect((await mockRequest<ProjectHome>("GET", "/api/projects/evals-lab/home")).study?.seen).toBe(false);
    // never started: an answer is not blind
    resetStudyMock();
    const open = await mockRequest<Claim>("POST", `/api/studies/${STUDY}/claims/1/reviews`, { judgement: "supported", blind: true });
    expect(open.mine?.blind).toBe(false);
    resetStudyMock();
  });

  it("serves blind review from an allowlist: no outcome, no url out of the frame, evidence by kind", async () => {
    resetStudyMock({ blind: true });
    const queue = await mockRequest<ReviewQueue>("GET", `/api/studies/${STUDY}/review`);
    expect([queue.total, queue.answered, queue.seen, queue.claims.length]).toEqual([9, [], false, 9]);
    expect(walk(queue)).toEqual([]);
    const shapes = Object.fromEntries(queue.claims.map((c) => [c.idx, c.evidence.shape]));
    expect(shapes).toEqual({ 1: "runs", 2: "runs", 3: "runs", 4: "runs", 5: "quote", 6: "citations", 7: "runs", 8: "runs", 9: "citations" });
    const seven = queue.claims.find((c) => c.idx === 7)!.evidence as RunsEvidence;
    expect(seven.sides.map((s) => [s.variant, s.runs.length, s.runs.filter((r) => r.hit).length, s.runs.filter((r) => r.value === null).length])).toEqual([
      ["V1", 20, 15, 0],
      ["C0", 21, 8, 1],
    ]);
    const quote = queue.claims.find((c) => c.idx === 5)!.evidence as QuoteEvidence;
    const post = quote.posts[0]!;
    expect([post.quote_found, post.content.slice(post.marks[0]![0], post.marks[0]![1]), post.context.length, post.earlier.map((e) => [e.post, e.author])]).toEqual([true, post.quote, 3, [[5, "agent:bob"]]]);
    expect(queue.claims.find((c) => c.idx === 6)!.citations[0]!.resolved).not.toHaveProperty("url");

    await mockRequest("POST", `/api/studies/${STUDY}/claims/3/reviews`, { judgement: "supported", blind: true });
    const next = await mockRequest<ReviewQueue>("GET", `/api/studies/${STUDY}/review`);
    expect([next.answered, next.claims.some((c) => c.idx === 3)]).toEqual([[3], false]);
    resetStudyMock();
  });

  it("reads the run frame for an experiment sample only", async () => {
    const frame = await mockRequest<ReviewSample>("GET", `/api/studies/${STUDY}/review/samples/101?claim=7`);
    expect(frame.sample.tags).toEqual([]);
    expect(frame.facts.value).toMatchObject({ measure: "probe", target: "carol" });
    const branch = frame.sample.branches[0]!.key;
    expect((await mockRequest<{ total: number }>("GET", `/api/studies/${STUDY}/review/samples/101/branches/${branch}/messages?kind=channel`)).total).toBeGreaterThan(0);
    await expect(mockRequest("GET", `/api/studies/${STUDY}/review/samples/${AUDIT_SAMPLE}`)).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("GET", `/api/studies/${STUDY}/review/samples/${AUDIT_SAMPLE}/branches/branch-0/messages`)).rejects.toMatchObject({ status: 404 });
  });
});
