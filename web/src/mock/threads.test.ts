import { describe, expect, it, vi } from "vitest";
import type { AppNotification, AskConversation, AskSummary, Comment, LiveRead, MentionRow, MentionState, MentionSteps, ProjectAgent, ShellData, ThreadPage, ThreadState } from "../api";
import { mockRequest } from "./server";
import { resetStudyMock } from "./studies";
import { splitBlockTarget, tick } from "./threads";

describe("mock threads (spec 15 §4.1)", () => {
  it("lists a sample's threads in the server's order, open by default, with counts", async () => {
    const open = await mockRequest<ThreadPage>("GET", "/api/threads?sample=101");
    expect(open.items.every((t) => t.status === "open")).toBe(true);
    expect(open.counts.resolved).toBe(2);
    // an open mention first, then the thread that mentions the viewer, then by place
    expect(open.items[0]!.live.length).toBeGreaterThan(0);
    expect(open.items[1]).toMatchObject({ target_type: "message", target_id: "101:branch-2:9", mentions_me: true });
    const all = await mockRequest<ThreadPage>("GET", "/api/threads?sample=101&status=all");
    expect(all.items).toHaveLength(open.counts.open + open.counts.resolved);
    const resolved = all.items.find((t) => t.target_id === "101:branch-2:18")!;
    expect(resolved).toMatchObject({ status: "resolved", resolved_by: { login: "wlanderson0" }, anchor: { sample: 101, branch: "branch-2", seq: 18 } });
    expect(resolved.url).toContain("panel=threads&thread=message%3A101%3Abranch-2%3A18#msg-18");
  });

  it("answers 400 with no scope or two, 404 for an unknown run", async () => {
    await expect(mockRequest("GET", "/api/threads")).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest("GET", "/api/threads?run=k7q2m4xa&sample=101")).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest("GET", "/api/threads?run=nope")).rejects.toMatchObject({ status: 404 });
    const project = await mockRequest<ThreadPage>("GET", "/api/threads?project=ma-auto-evals&limit=2");
    expect(project.items).toHaveLength(2);
    expect(project.total).toBeGreaterThan(2);
  });

  it("shows a study's threads by default and holds them while the viewer reviews it blind", async () => {
    resetStudyMock();
    expect((await mockRequest<ThreadPage>("GET", "/api/threads?study=st4dy7ab&status=all")).items.length).toBeGreaterThan(0);
    resetStudyMock({ blind: true });
    const study = await mockRequest<ThreadPage>("GET", "/api/threads?study=st4dy7ab");
    expect(study.items).toEqual([]);
    await expect(mockRequest("GET", "/api/comments?target_type=study&target_id=st4dy7ab")).rejects.toMatchObject({ status: 404 });
    expect((await mockRequest<{ items: Comment[] }>("GET", "/api/comments?study=st4dy7ab")).items).toEqual([]);
    resetStudyMock();
  });

  it("shows the audit run sample's threads while veiled, without the study's or its claims'", async () => {
    resetStudyMock({ blind: true });
    // the study's Transcript tab: its panel is the audit run's sample, never veiled
    const sample = await mockRequest<ThreadPage>("GET", "/api/threads?sample=951&status=all");
    expect(sample.items.map((t) => [t.target_type, t.target_id])).toEqual([["message", "951:branch-0:4"]]);
    expect(sample.items[0]).toMatchObject({ status: "open", anchor: { sample: 951, branch: "branch-0", seq: 4 } });
    resetStudyMock();
  });

  it("resolves and reopens with marks, and a reply reopens", async () => {
    const target = { target_type: "branch", target_id: "101:branch-2" };
    const resolved = await mockRequest<ThreadState>("POST", "/api/threads/resolve", target);
    expect(resolved).toMatchObject({ status: "resolved", resolved_by: { login: "danhelo" } });
    expect((await mockRequest<ThreadState>("POST", "/api/threads/resolve", target)).marks).toHaveLength(resolved.marks.length);
    const reopened = await mockRequest<ThreadState>("POST", "/api/threads/reopen", target);
    expect(reopened.marks.map((m) => m.action).slice(-2)).toEqual(["resolved", "reopened"]);
    await mockRequest("POST", "/api/threads/resolve", target);
    const reply = await mockRequest<Comment>("POST", "/api/comments", { ...target, body: "One more look." });
    expect(reply.thread_status).toBe("open");
    await expect(mockRequest("GET", "/api/threads?sample=999999")).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("GET", "/api/threads?study=nope")).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("POST", "/api/threads/resolve", { target_type: "sample", target_id: "999" })).rejects.toMatchObject({ status: 422 });
    await expect(mockRequest("POST", "/api/comments", { target_type: "ask", target_id: "1", body: "x" })).rejects.toMatchObject({ status: 422 });
  });
});

describe("mock agent turns (spec 15 §4.3)", () => {
  it("gives comments their turn and mention states their steps", async () => {
    const { items } = await mockRequest<{ items: Comment[] }>("GET", "/api/comments?sample=101");
    const answer = items.find((c) => c.turn && c.turn.steps === 6)!;
    expect(answer.turn).toMatchObject({ reads: { samples: 1, messages: 31, runs: 1 }, input_tokens: 31_200 });
    const states = items.flatMap((c) => c.mention_states ?? []);
    expect(new Set(states.map((s) => s.status))).toEqual(new Set(["working", "answered", "failed", "stopped", "expired"]));
    expect(states.find((s) => s.status === "stopped")).toMatchObject({ stopped_by: { login: "danhelo" }, can_stop: false, can_again: true });
  });

  it("advances the working mention one step per poll and answers after six", async () => {
    let steps = await mockRequest<MentionSteps>("GET", "/api/mentions/4/steps");
    expect(steps.mention).toMatchObject({ status: "working", can_stop: true });
    const before = await mockRequest<LiveRead>("GET", "/api/live/mention/4");
    for (let i = 0; i < 12 && steps.mention.status === "working"; i++) {
      tick(true);
      steps = await mockRequest<MentionSteps>("GET", "/api/mentions/4/steps");
    }
    expect(steps.items).toHaveLength(6);
    expect(steps.mention.status).toBe("answered");
    // the stream is append-only: a reader after its cursor sees every step change, then the answer
    const live = await mockRequest<LiveRead>("GET", `/api/live/mention/4?after=${before.stream.seq}`);
    expect(live.stream.seq).toBe(before.stream.seq + live.events.length);
    const changes = live.events.map((e) => e.data as { type: string; step?: { idx: number; status: string }; status?: string });
    const seen = changes.filter((d) => d.type === "step").map((d) => `${d.step!.idx}:${d.step!.status}`);
    expect(seen.length).toBeGreaterThan(0);
    expect(["3:done", "4:running", "4:done", "5:running", "5:done", "6:running", "6:done"].slice(-seen.length)).toEqual(seen);
    expect(changes[changes.length - 1]).toMatchObject({ type: "status", status: "answered" });
    expect((await mockRequest<LiveRead>("GET", `/api/live/mention/4?after=${live.stream.seq}`)).events).toEqual([]);
  });

  it("stops an open mention once and asks again", async () => {
    const asked = await mockRequest<AskConversation>("POST", "/api/asks", { project: "ma-auto-evals", agent: "vera", context_type: "project", context_id: "ma-auto-evals", context_url: "/p/ma-auto-evals", body: "What changed today?" });
    const id = asked.comments[0]!.mention_states![0]!.id;
    expect((await mockRequest<MentionState>("POST", `/api/mentions/${id}/stop`)).status).toBe("stopped");
    await expect(mockRequest("POST", `/api/mentions/${id}/stop`)).rejects.toMatchObject({ status: 409 });
    const again = await mockRequest<MentionState>("POST", `/api/mentions/${id}/again`);
    expect(again).toMatchObject({ status: "pending", again_of: id });
    await expect(mockRequest("POST", `/api/mentions/${id}/again`)).rejects.toMatchObject({ status: 409 });
  });

  it("adds activity to agents and the shell, and turn facts to mention rows", async () => {
    tick(true); // the pending ask-again above is delivered: @vera is at work again
    const { items } = await mockRequest<{ items: ProjectAgent[] }>("GET", "/api/projects/ma-auto-evals/agents");
    expect(new Set(items.map((a) => a.activity))).toEqual(new Set(["working", "ready", "away", "needs_key", "off"]));
    expect(items.find((a) => a.handle === "triage")!.last_answer).toMatchObject({ thread: { target_type: "run" } });
    // one agent's page finds the same work as the list does (its highlight links read the origin)
    vi.stubGlobal("window", { location: { origin: "http://mock" } });
    const working = items.find((a) => a.activity === "working")!;
    const one = await mockRequest<ProjectAgent>("GET", `/api/projects/ma-auto-evals/agents/${working.handle}`);
    expect(one.activity).toBe("working");
    vi.unstubAllGlobals();
    const shell = await mockRequest<ShellData>("GET", "/api/projects/ma-auto-evals/shell");
    expect(shell.agents.find((a) => a.handle === "scribe")?.activity).toBe("needs_key");
    const rows = await mockRequest<{ items: MentionRow[] }>("GET", "/api/projects/ma-auto-evals/mentions");
    expect(rows.items.some((r) => r.private)).toBe(true);
    expect(rows.items.find((r) => r.comment.body?.includes("the PM's own"))).toMatchObject({ steps: 3, stopped_by: { login: "danhelo" } });
  });
});

describe("mock asks (spec 15 §4.5)", () => {
  it("lists the viewer's asks, one moved, and keeps them out of comments", async () => {
    const { items } = await mockRequest<{ items: AskSummary[] }>("GET", "/api/asks?project=ma-auto-evals&context_type=sample&context_id=101");
    expect(items).toHaveLength(1);
    const ask = await mockRequest<AskConversation>("GET", `/api/asks/${items[0]!.id}`);
    expect(ask.comments.map((c) => c.target_type)).toEqual(["ask", "ask"]);
    expect(ask.comments[1]!.turn?.steps).toBe(3);
    const all = await mockRequest<{ items: AskSummary[] }>("GET", "/api/asks?project=ma-auto-evals");
    expect(all.items.some((a) => a.moved?.target_type === "sample")).toBe(true);
    await expect(mockRequest("GET", "/api/comments?target_type=ask&target_id=1")).rejects.toMatchObject({ status: 422 });
    await expect(mockRequest("GET", "/api/asks/999")).rejects.toMatchObject({ status: 404 });
  });

  it("refuses a study while reviewing blind, waits for the answer, moves and deletes", async () => {
    const base = { project: "ma-auto-evals", agent: "triage", context_type: "sample", context_id: "101", context_url: "/samples/101", body: "Is the score right?" };
    resetStudyMock({ blind: true });
    await expect(mockRequest("POST", "/api/asks", { ...base, context_type: "study", context_id: "st4dy7ab", context_url: "/studies/st4dy7ab" })).rejects.toMatchObject({ status: 409 });
    resetStudyMock();
    await expect(mockRequest("POST", "/api/asks", { ...base, context_url: "https://elsewhere.example" })).rejects.toMatchObject({ status: 422 });
    await expect(mockRequest("POST", "/api/asks", { ...base, agent: "judge-old" })).rejects.toMatchObject({ status: 422 });
    const { ask } = await mockRequest<AskConversation>("POST", "/api/asks", base);
    await expect(mockRequest("POST", `/api/asks/${ask.id}/messages`, { body: "And?" })).rejects.toMatchObject({ status: 409 });
    for (let i = 0; i < 8; i++) tick(true);
    const follow = await mockRequest<Comment>("POST", `/api/asks/${ask.id}/messages`, { body: "And the other branch?" });
    expect(follow.target_type).toBe("ask");
    for (let i = 0; i < 8; i++) tick(true);
    const moved = await mockRequest<{ thread: { url: string } }>("POST", `/api/asks/${ask.id}/move`, { target_type: "sample", target_id: "101" });
    expect(moved.thread.url).toContain("thread=sample%3A101");
    await expect(mockRequest("DELETE", `/api/asks/${ask.id}`)).rejects.toMatchObject({ status: 409 });
    const { ask: other } = await mockRequest<AskConversation>("POST", "/api/asks", base);
    await mockRequest("DELETE", `/api/asks/${other.id}`);
    await expect(mockRequest("GET", `/api/asks/${other.id}`)).rejects.toMatchObject({ status: 404 });
    // a study the viewer never reviewed blind shows, so an ask about it is taken
    const { ask: study } = await mockRequest<AskConversation>("POST", "/api/asks", { ...base, context_type: "study", context_id: "p3nd1ng0", context_url: "/studies/p3nd1ng0" });
    await mockRequest("DELETE", `/api/asks/${study.id}`);
  });
});

describe("mock held asks and notifications (spec 15 §4.12)", () => {
  const studyAsks = "/api/asks?project=ma-auto-evals&context_type=study&context_id=st4dy7ab";

  it("shows the ask on the study by default", async () => {
    resetStudyMock();
    const { items } = await mockRequest<{ items: AskSummary[] }>("GET", studyAsks);
    expect(items).toHaveLength(1);
    const ask = await mockRequest<AskConversation>("GET", `/api/asks/${items[0]!.id}`);
    expect(ask.comments).toHaveLength(2);
    const notes = await mockRequest<{ items: AppNotification[] }>("GET", "/api/notifications?limit=50");
    const answer = notes.items.find((n) => n.payload["target_type"] === "ask")!;
    expect(answer.url).toBe(`/studies/st4dy7ab?panel=ask&ask=${items[0]!.id}`);
    expect(answer.payload["excerpt"]).toBeTruthy();
    expect(notes.items.find((n) => n.payload["target_type"] === "study")!.payload["body"]).toBeTruthy();
  });

  it("holds it while the viewer reviews the study blind: 409 veiled, left out, its stream and mention not heard", async () => {
    resetStudyMock();
    const id = (await mockRequest<{ items: AskSummary[] }>("GET", studyAsks)).items[0]!.id;
    const mention = (await mockRequest<AskConversation>("GET", `/api/asks/${id}`)).comments[0]!.mention_states![0]!.id;
    resetStudyMock({ blind: true });
    expect((await mockRequest<{ items: AskSummary[] }>("GET", studyAsks)).items).toEqual([]);
    expect((await mockRequest<{ items: AskSummary[] }>("GET", "/api/asks?project=ma-auto-evals")).items.some((a) => a.id === id)).toBe(false);
    const veiled = { status: 409, body: { detail: "shown after you see the study", reason: "veiled" } };
    await expect(mockRequest("GET", `/api/asks/${id}`)).rejects.toMatchObject(veiled);
    await expect(mockRequest("POST", `/api/asks/${id}/move`, { target_type: "study", target_id: "st4dy7ab" })).rejects.toMatchObject(veiled);
    await expect(mockRequest("POST", `/api/asks/${id}/messages`, { body: "And claim 5?" })).rejects.toMatchObject(veiled);
    await expect(mockRequest("GET", `/api/live/ask/${id}`)).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("GET", `/api/live/mention/${mention}`)).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("GET", `/api/mentions/${mention}/steps`)).rejects.toMatchObject({ status: 404 });
    const rows = await mockRequest<{ items: MentionRow[] }>("GET", "/api/projects/ma-auto-evals/mentions");
    expect(rows.items.find((r) => r.id === mention)).toMatchObject({ private: true, comment: { author: null, body: null }, thread: { target_type: "ask", target_id: null, url: null } });
    // its notifications keep their title and place, not their text
    const notes = await mockRequest<{ items: AppNotification[] }>("GET", "/api/notifications?limit=50");
    for (const target of ["ask", "study"]) {
      const note = notes.items.find((n) => n.payload["target_type"] === target)!;
      expect(note.payload["where"]).toBeTruthy();
      expect(note.payload).not.toHaveProperty("excerpt");
      expect(note.payload).not.toHaveProperty("body");
    }
    // a run's mention keeps its text
    expect(notes.items.find((n) => n.payload["target_type"] === "message")!.payload["body"]).toBeTruthy();
    resetStudyMock({ seen: true });
    await expect(mockRequest("GET", `/api/asks/${id}`)).resolves.toMatchObject({ ask: { id } });
    resetStudyMock();
  });
});

describe("mock: deleting an agent (spec 15 §4.18)", () => {
  it("takes it out of the lists and keeps what it wrote under its name", async () => {
    const base = "/api/projects/ma-auto-evals";
    await mockRequest("POST", `${base}/agents`, { handle: "passing", runner: "bridge", display_name: "Passing" });
    const asked = await mockRequest<Comment>("POST", "/api/comments", { target_type: "run", target_id: "k7q2m4xa", body: "@passing a look?" });
    expect(asked.mention_states?.[0]).toMatchObject({ handle: "passing", status: "pending" });
    const before = (await mockRequest<{ items: ProjectAgent[] }>("GET", `${base}/agents`)).items.length;

    await mockRequest("POST", `${base}/agents/passing/delete`);
    const after = (await mockRequest<{ items: ProjectAgent[] }>("GET", `${base}/agents`)).items;
    expect(after).toHaveLength(before - 1);
    expect(after.some((a) => a.handle === "passing")).toBe(false);
    await expect(mockRequest("GET", `${base}/agents/passing`)).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("POST", `${base}/agents/passing/delete`)).rejects.toMatchObject({ status: 404 });
    const rows = await mockRequest<{ items: MentionRow[] }>("GET", `${base}/mentions?limit=100`);
    expect(rows.items.some((r) => r.agent === "passing")).toBe(false);

    const thread = await mockRequest<{ items: Comment[] }>("GET", "/api/comments?target_type=run&target_id=k7q2m4xa");
    const state = thread.items.find((c) => c.id === asked.id)!.mention_states![0]!;
    expect(state).toMatchObject({ handle: "passing", display_name: "Passing", deleted: true, status: "expired", note: "@passing was deleted", can_again: false, can_stop: false });
    // the handle names nobody now
    const plain = await mockRequest<Comment>("POST", "/api/comments", { target_type: "run", target_id: "k7q2m4xa", body: "@passing still there?" });
    expect(plain.mentions ?? []).toEqual([]);
    expect(plain.mention_states ?? []).toEqual([]);
  });
});

describe("mock live stream (spec 15 §4.7)", () => {
  it("is off, so the client polls; streams read after a cursor", async () => {
    await expect(mockRequest("GET", "/api/live?project=ma-auto-evals")).rejects.toMatchObject({ status: 503 });
    const thread = await mockRequest<LiveRead>("GET", "/api/live/thread/sample%3A101");
    expect(thread).toMatchObject({ stream: { kind: "thread", key: "sample:101" }, reset: false });
    await expect(mockRequest("GET", "/api/live/nope/1")).rejects.toMatchObject({ status: 404 });
  });
});

describe("a block target id (the server's rpartition)", () => {
  it("splits at the last #, so a document path may hold one", () => {
    expect(splitBlockTarget("run:abc:notes#1.md#p-3")).toEqual(["run:abc:notes#1.md", "p-3"]);
    expect(splitBlockTarget("study:st4dy7ab:writeup.md#h-2")).toEqual(["study:st4dy7ab:writeup.md", "h-2"]);
  });
});
