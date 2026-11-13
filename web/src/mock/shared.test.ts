import { describe, expect, it } from "vitest";
import type { RunDetail, SharedComments, SharedInfo, ThreadPage } from "../api";
import { pickThreadCard } from "../lib/runAside";
import { SHARE_DEMO_TOKEN, SHARE_RUN_TOKEN } from "./fixtures";
import { mockRequest } from "./server";
import { AUDIT_RUN, resetStudyMock } from "./studies";

// The mock's share links and run threads (docs/specs/18 §6.4).
describe("mock share links and run threads (spec 18 §6.4)", () => {
  it("opens a shared run with comments and files at a fixed token", async () => {
    const info = await mockRequest<SharedInfo>("GET", `/api/shared/${SHARE_RUN_TOKEN}`);
    expect(info).toMatchObject({ target_type: "run", run_slug: "k7q2m4xa", include_comments: true, include_files: true });
    const shared = await mockRequest<SharedComments>("GET", `/api/shared/${SHARE_RUN_TOKEN}/comments?run=k7q2m4xa`);
    expect(shared.items.length).toBeGreaterThan(0);
    // one state per thread, the resolved ones among them
    const keys = new Set(shared.items.map((c) => `${c.target_type}:${c.target_id}`));
    expect(shared.threads.map((t) => `${t.target_type}:${t.target_id}`).sort()).toEqual([...keys].sort());
    const resolved = shared.threads.find((t) => t.target_id === "101:branch-2:18")!;
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolved_at).not.toBeNull();
    expect(shared.threads.find((t) => t.target_type === "run")!).toMatchObject({ status: "open", resolved_at: null });
  });

  it("sends a shared sample's threads with its comments", async () => {
    const shared = await mockRequest<SharedComments>("GET", `/api/shared/${SHARE_DEMO_TOKEN}/comments?sample=101`);
    expect(shared.items.every((c) => c.target_type !== "run")).toBe(true);
    expect(shared.threads.some((t) => t.target_id === "101:branch-2:9" && t.status === "open")).toBe(true);
  });

  it("has on one run a thread that mentions the viewer, a newer one that does not, and a resolved one", async () => {
    const open = await mockRequest<ThreadPage>("GET", "/api/threads?run=k7q2m4xa&status=open");
    const mention = open.items.find((t) => t.mentions_me)!;
    expect(open.items.some((t) => !t.mentions_me && t.last_at > mention.last_at)).toBe(true);
    expect(open.counts.resolved).toBeGreaterThan(0);
    // the run aside's card picks the thread that mentions the viewer
    expect(pickThreadCard(open.items)).toMatchObject({ target_type: mention.target_type, target_id: mention.target_id });
  });

  it("sends the audit run's finding by default and once the viewer has seen the study, not while reviewing blind", async () => {
    resetStudyMock();
    expect((await mockRequest<RunDetail>("GET", `/api/runs/${AUDIT_RUN}`)).findings).toHaveLength(1);
    resetStudyMock({ blind: true });
    expect((await mockRequest<RunDetail>("GET", `/api/runs/${AUDIT_RUN}`)).findings).toEqual([]);
    resetStudyMock({ seen: true });
    const seen = await mockRequest<RunDetail>("GET", `/api/runs/${AUDIT_RUN}`);
    expect(seen.findings).toHaveLength(1);
    expect(seen.findings![0]).toMatchObject({ title: expect.any(String), body: expect.any(String) });
    resetStudyMock();
  });
});
