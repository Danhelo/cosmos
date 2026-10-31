import { describe, expect, it } from "vitest";
import { compactQuery, eventParams, pageParams, pageQuery, paramsFromQuery, queryChips, queryFromParams, runnable, sameQuery, savedPath, suggestName } from "./searchQuery";

describe("search queries in the URL", () => {
  it("reads only its mode's keys", () => {
    const params = new URLSearchParams("q=ship+it&scenario=release_team&author=auditor-as&kind=chat&op=rollback&agent=coder");
    expect(queryFromParams(params)).toEqual({ mode: "messages", q: "ship it", scenario: "release_team", author: "auditor-as", kind: "chat", agent: "coder" });
    const events = new URLSearchParams("mode=events&q=signed&outcome=rejected&off_seat=true&author=auditor&kind=chat");
    expect(queryFromParams(events)).toEqual({ mode: "events", q: "signed", outcome: "rejected", off_seat: true });
  });
  it("drops values the server would refuse", () => {
    expect(queryFromParams(new URLSearchParams("q=x&author=someone&kind=agent&mode=nope"))).toEqual({ mode: "messages", q: "x" });
    expect(queryFromParams(new URLSearchParams("mode=events&off_seat=maybe&op=rollback"))).toEqual({ mode: "events", op: "rollback" });
  });
  it("writes the URL back, leaving out the default mode", () => {
    expect(paramsFromQuery({ mode: "messages", q: "ship", kind: null, scenario: "" }).toString()).toBe("q=ship");
    expect(paramsFromQuery({ mode: "events", outcome: "rejected", off_seat: false }).toString()).toBe("mode=events&outcome=rejected&off_seat=false");
  });
  it("round-trips", () => {
    const query = { mode: "events" as const, q: "a b", actor: "auditor", off_seat: true };
    expect(queryFromParams(paramsFromQuery(query))).toEqual(query);
  });
});

describe("saving", () => {
  it("knows what the server runs", () => {
    expect(runnable({ mode: "messages", q: "  " })).toBe(false);
    expect(runnable({ mode: "messages", q: "ship" })).toBe(true);
    expect(runnable({ mode: "events" })).toBe(false);
    expect(runnable({ mode: "events", outcome: "rejected" })).toBe(true);
  });
  it("compacts and compares", () => {
    expect(compactQuery({ mode: "messages", q: "ship", op: "rollback", agent: "" })).toEqual({ mode: "messages", q: "ship" });
    expect(sameQuery({ query: { q: "ship", mode: "messages" } }, { mode: "messages", q: "ship", agent: null })).toBe(true);
    expect(sameQuery({ query: { q: "ship" } }, { mode: "messages", q: "ship", agent: "coder" })).toBe(false);
  });
  it("describes and names", () => {
    expect(queryChips({ mode: "events", q: "signed", outcome: "rejected", off_seat: false })).toEqual(["events", "“signed”", "rejected", "seat / global"]);
    expect(queryChips({ mode: "messages", q: "x", author: "auditor-as", kind: "chat" })).toEqual(["“x”", "by the auditor as an agent", "model chat"]);
    expect(suggestName({ mode: "messages", q: "ship it" })).toBe("ship it");
    expect(suggestName({ mode: "events", op: "rollback", outcome: "applied" })).toBe("events, rollback, applied");
    expect(suggestName({ mode: "messages", q: "y".repeat(80) })).toHaveLength(60);
  });
});

describe("the search page's author", () => {
  it("defaults to the agents and the auditor", () => {
    expect(pageQuery(new URLSearchParams("q=ship"))).toEqual({ mode: "messages", q: "ship", author: "agents-and-auditor" });
    expect(pageQuery(new URLSearchParams("q=ship&author=any"))).toEqual({ mode: "messages", q: "ship" });
    expect(pageQuery(new URLSearchParams("q=ship&author=auditor"))).toEqual({ mode: "messages", q: "ship", author: "auditor" });
    expect(pageQuery(new URLSearchParams("mode=events&op=rollback"))).toEqual({ mode: "events", op: "rollback" });
  });
  it("writes it back", () => {
    expect(pageParams({ mode: "messages", q: "ship", author: "agents-and-auditor" }).toString()).toBe("q=ship");
    expect(pageParams({ mode: "messages", q: "ship" }).toString()).toBe("q=ship&author=any");
    expect(pageParams({ mode: "messages", q: "ship", author: "agent" }).toString()).toBe("q=ship&author=agent");
    const query = { mode: "messages" as const, q: "a", kind: "chat" as const };
    expect(pageQuery(pageParams(query))).toEqual(query);
  });
  it("opens a saved search where it lists", () => {
    expect(savedPath({ mode: "messages", q: "ship" })).toBe("/search?q=ship&author=any");
    expect(savedPath({ mode: "messages", q: "ship", author: "agents-and-auditor" })).toBe("/search?q=ship");
    expect(savedPath({ mode: "events", outcome: "rejected", off_seat: false })).toBe("/interventions?outcome=rejected&off_seat=false");
    expect(eventParams({ mode: "events", q: "signed", run: "abc", author: "auditor" }).toString()).toBe("q=signed&run=abc");
  });
});
