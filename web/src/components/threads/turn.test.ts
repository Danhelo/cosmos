import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, Me, MentionState } from "../../api";
import { MeContext } from "../../hooks";
import { useStream } from "../../lib/liveStream";
import { AgentTurn } from "./AgentTurn";

vi.mock("../../lib/liveStream", () => ({ useStream: vi.fn() }));

const T0 = "2026-01-01T14:02:11Z";
const T41 = "2026-01-01T14:02:52Z";

const state = (extra: Partial<MentionState> = {}): MentionState => ({
  id: 7,
  handle: "triage",
  display_name: "Triage",
  status: "answered",
  progress: null,
  progress_at: null,
  note: null,
  answer_id: 31,
  created_at: T0,
  steps: 6,
  reads: { branches: 3, messages: 31 },
  started_at: T0,
  finished_at: T41,
  can_stop: true,
  can_again: true,
  ...extra,
});

const answer = { id: 31, author: { kind: "agent", handle: "triage", display_name: "Triage", avatar_url: null, runner: "hosted", owner: "dan", model_label: "m" }, target_type: "run", target_id: "abc", run_slug: "abc", body: "Done.", created_at: T41, edited_at: null } as Comment;

function turn(props: { state: MentionState; answer?: Comment; readOnly?: boolean; me?: Me; link?: string }): string {
  // the router's links and the satellite use layout effects, which a server render warns about and skips
  const warn = console.error;
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
  });
  try {
    const node = createElement(AgentTurn, { state: props.state, answer: props.answer, project: "ma-auto-evals", readOnly: props.readOnly, link: props.link, onChanged: () => undefined });
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(MeContext.Provider, { value: props.me }, node)));
  } finally {
    spy.mockRestore();
  }
}

describe("an agent's turn on a share link (§2.14)", () => {
  afterEach(() => vi.mocked(useStream).mockClear());

  // a share link has no session: the steps and the live stream are members' endpoints, and a 401 from either
  // sends the viewer to the sign-in page
  it("shows the trace's counted label with nothing to press", () => {
    const html = turn({ state: state(), answer, readOnly: true });
    expect(html).toContain("Read 31 messages and 3 branches in 6 steps · 41 s");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("aria-expanded");
  });

  it("follows no stream while its mention is open", () => {
    const html = turn({ state: state({ status: "working", answer_id: null, finished_at: null }), readOnly: true });
    expect(html).toContain("6 steps so far");
    expect(html).not.toContain("<button");
    expect(vi.mocked(useStream).mock.calls.map((call) => call[0])).toEqual([null]);
  });

  it("a member's turn keeps the disclosure, Stop and its stream", () => {
    const done = turn({ state: state(), answer });
    expect(done).toMatch(/<button[^>]*class="trace-toggle"[^>]*aria-expanded="false"/);
    const working = turn({ state: state({ status: "working", answer_id: null, finished_at: null }) });
    expect(working).toContain(">Stop</button>");
    expect(vi.mocked(useStream).mock.calls.map((call) => call[0])).toEqual([null, "mention:7"]);
  });
});

const member = (login: string, role: "member" | "admin" = "member") => ({ login, name: null, avatar_url: null, role, site_role: "member", projects: [{ slug: "ma-auto-evals", name: "ma-auto-evals", role }] }) as unknown as Me;

describe("an agent's answer can be deleted (§2.6)", () => {
  afterEach(() => vi.mocked(useStream).mockClear());

  it("by the agent's owner and admins, through the turn's More menu", () => {
    const owner = turn({ state: state(), answer, me: member("dan"), link: "https://cosmos.test/runs/abc?comment=31" });
    expect(owner).toContain('aria-label="More actions on Triage&#x27;s comment"');
    expect(turn({ state: state(), answer, me: member("ana", "admin"), link: "https://cosmos.test/runs/abc?comment=31" })).toContain("More actions on Triage");
  });

  it("not in an ask, whose turn has no link", () => {
    expect(turn({ state: state(), answer, me: member("dan") })).not.toContain("More actions");
  });

  it("not by anyone else, nor on a share link", () => {
    const link = "https://cosmos.test/runs/abc?comment=31";
    expect(turn({ state: state(), answer, me: member("ana"), link })).not.toContain("More actions");
    expect(turn({ state: state(), answer, me: member("dan"), readOnly: true, link })).not.toContain("More actions");
  });

  it("leaves the line Answer deleted", () => {
    const html = turn({ state: state(), me: member("dan") });
    expect(html).toContain("Answer deleted");
    expect(html).not.toContain("More actions");
  });
});

describe("a working agent's state line", () => {
  afterEach(() => vi.mocked(useStream).mockClear());

  it("says how long ago its latest progress came in, the full date in the title", () => {
    const html = turn({ state: state({ status: "working", answer_id: null, finished_at: null, progress: "Reading branch-2", progress_at: T41 }) });
    expect(html).toMatch(/<p class="mention-state"[^>]*>.*<time class="mention-state-note" dateTime="2026-01-01T14:02:52Z" title="[^"]+">/);
    expect(turn({ state: state({ status: "working", answer_id: null, finished_at: null }) })).not.toContain("<time class=\"mention-state-note\"");
  });
});
