import { describe, expect, it } from "vitest";
import type { MentionRow, ProjectAgent } from "../../api";
import { activityOf, audienceWords, grantLine, mentionForm, mentionTone, runnerWords, sortAgents, statusWords, switchedOffLine, todayLine, whereLine } from "./lines";

const NOW = new Date("2026-11-12T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

function agent(over: Partial<ProjectAgent> = {}): ProjectAgent {
  return {
    handle: "vera",
    project: "p",
    display_name: "Vera",
    description: "",
    avatar_url: null,
    runner: "bridge",
    model_label: "",
    owner: { login: "ada-park", name: null, avatar_url: null },
    status: "offline",
    last_seen_at: null,
    created_at: ago(100),
    disabled_at: null,
    disabled_by: null,
    can_enable: false,
    settings: { max_pending: 3, max_steps: 8, max_output_tokens: 2000, daily_replies: 50, daily_tokens: 2_000_000, template: null, who_can_mention: "project" },
    webhook: false,
    webhook_secret_set: false,
    key: null,
    usage_today: { replies: 0, input_tokens: 0, output_tokens: 0 },
    open_mentions: 0,
    is_owner: false,
    can_edit: false,
    can_mention: true,
    ...over,
  };
}

describe("runner words and the where line", () => {
  it("names who runs it, with 'your' for the viewer", () => {
    expect(runnerWords(agent())).toBe("On ada-park's machine");
    expect(runnerWords(agent({ is_owner: true }))).toBe("On your machine");
    expect(runnerWords(agent({ runner: "external", owner: { login: "ben-okafor", name: null, avatar_url: null } }))).toBe("External · run by ben-okafor");
    expect(runnerWords(agent({ runner: "external", is_owner: true }))).toBe("External · run by you");
    expect(runnerWords(agent({ runner: "hosted" }))).toBe("Hosted here with ada-park's key");
    const key = { provider: "anthropic" as const, model: "claude-sonnet-4-5", base_url: null, created_at: ago(1), last_used_at: null };
    expect(runnerWords(agent({ runner: "hosted", key, is_owner: true }))).toBe("Hosted here with your Anthropic key");
    expect(runnerWords(agent({ runner: "hosted", key: { ...key, provider: "openai_compatible" } }))).toBe("Hosted here with ada-park's OpenAI-compatible key");
    expect(runnerWords(agent({ owner: null }))).toBe("On a former member's machine");
  });

  it("joins the runner phrase, the model and the owner's description, leaving out what is empty", () => {
    expect(whereLine(agent({ model_label: "claude-opus-4-1", description: "answers questions about transcripts" }))).toBe(
      "On ada-park's machine · claude-opus-4-1 · answers questions about transcripts",
    );
    expect(whereLine(agent())).toBe("On ada-park's machine");
    const key = { provider: "anthropic" as const, model: "claude-sonnet-4-5", base_url: null, created_at: ago(1), last_used_at: null };
    expect(whereLine(agent({ runner: "hosted", key, model_label: "" }))).toBe("Hosted here with ada-park's Anthropic key · claude-sonnet-4-5");
  });
});

describe("who an agent answers", () => {
  const limited = (who: "owner" | "listed", over: Partial<ProjectAgent> = {}) => agent({ settings: { ...agent().settings, who_can_mention: who }, ...over });

  it("says nothing when anyone in the project wakes it", () => {
    expect(audienceWords(agent())).toBeNull();
  });

  it("names who it answers, from the viewer's side", () => {
    expect(audienceWords(limited("owner", { is_owner: true }))).toBe("answers only you");
    expect(audienceWords(limited("owner", { can_mention: false }))).toBe("answers only ada-park");
    expect(audienceWords(limited("listed", { is_owner: true }))).toBe("answers you and the people listed");
    expect(audienceWords(limited("listed"))).toBe("answers ada-park, you and others listed");
    expect(audienceWords(limited("listed", { can_mention: false }))).toBe("answers only people ada-park chose");
  });

  it("joins the where line", () => {
    expect(whereLine(limited("owner", { model_label: "claude-opus-4-1", can_mention: false }))).toBe("On ada-park's machine · answers only ada-park · claude-opus-4-1");
  });
});

describe("activity and status", () => {
  it("takes the server's activity, else derives it", () => {
    expect(activityOf(agent({ activity: "working" }))).toBe("working");
    expect(activityOf(agent({ status: "disabled", disabled_at: ago(1) }))).toBe("off");
    expect(activityOf(agent({ runner: "hosted" }))).toBe("needs_key");
    expect(activityOf(agent({ status: "online" }))).toBe("ready");
    expect(activityOf(agent())).toBe("away");
  });

  it("words each activity with its tone", () => {
    expect(statusWords(agent(), "working", NOW)).toEqual({ text: "working now", tone: "live" });
    expect(statusWords(agent(), "ready", NOW)).toEqual({ text: "ready", tone: "accent" });
    expect(statusWords(agent(), "needs_key", NOW)).toEqual({ text: "needs an API key", tone: "notice" });
    expect(statusWords(agent(), "away", NOW).text).toBe("away · never connected");
    expect(statusWords(agent({ last_seen_at: ago(5) }), "away", NOW).text).toBe("away · seen 5h ago");
  });

  it("says who switched it off and when", () => {
    expect(switchedOffLine(agent({ disabled_at: ago(3), disabled_by: { login: "ada-park", name: null, avatar_url: null } }), NOW)).toBe("Switched off · by ada-park · 3h ago");
    expect(switchedOffLine(agent({ disabled_at: ago(3) }), NOW)).toBe("Switched off · 3h ago");
  });
});

describe("today's line", () => {
  it("counts answers and open mentions, and tokens when known", () => {
    expect(todayLine(agent({ usage_today: { replies: 3, input_tokens: 0, output_tokens: 0 }, open_mentions: 1 }))).toBe("Today: 3 answers, 1 open");
    expect(todayLine(agent({ usage_today: { replies: 1, input_tokens: 1200, output_tokens: 300 } }))).toBe("Today: 1 answer, 0 open, 1.5k tokens");
    expect(todayLine(agent({ runner: "hosted", usage_today: { replies: 7, input_tokens: 150_000, output_tokens: 44_000 } }))).toBe("Today: 7 answers, 0 open, 194k of 2M tokens");
  });
});

describe("the order of the cards", () => {
  it("puts working first, then ready, then the rest by name, and the switched-off ones apart", () => {
    const list = [
      agent({ handle: "c", display_name: "Cleo", activity: "away" }),
      agent({ handle: "z", display_name: "Zed", activity: "ready" }),
      agent({ handle: "o", display_name: "Old", activity: "off", disabled_at: ago(1) }),
      agent({ handle: "a", display_name: "Ana", activity: "needs_key" }),
      agent({ handle: "w", display_name: "Wren", activity: "working" }),
    ];
    const { on, off } = sortAgents(list);
    expect(on.map((a) => a.handle)).toEqual(["w", "z", "a", "c"]);
    expect(off.map((a) => a.handle)).toEqual(["o"]);
  });
});

describe("connected apps and mention rows", () => {
  it("says what an app may do and when it was used", () => {
    expect(grantLine({ scopes: ["cosmos:read", "cosmos:comment"], last_used_at: ago(2) }, NOW)).toBe("reads and comments · used 2h ago");
    expect(grantLine({ scopes: ["cosmos:read"], last_used_at: null }, NOW)).toBe("reads only · never used");
  });

  it("tones a status and hides someone else's private question and a veiled thread", () => {
    expect(mentionTone("working")).toBe("info");
    expect(mentionTone("answered")).toBe("ok");
    expect(mentionTone("failed")).toBe("notice");
    expect(mentionTone("stopped")).toBe("neutral");
    const comment: MentionRow["comment"] = { id: 1, author: { login: "ada-park", avatar_url: null }, body: "hi", deleted: false };
    expect(mentionForm({ comment })).toBe("full");
    expect(mentionForm({ private: true, comment })).toBe("full");
    expect(mentionForm({ private: true, comment: { ...comment, author: null, body: null } })).toBe("private");
    // a row without its author is someone else's private question, also when `private` is missing
    expect(mentionForm({ comment: { ...comment, author: null, body: null } })).toBe("private");
    expect(mentionForm({ hidden: true, comment: { ...comment, body: null } })).toBe("hidden");
  });
});
