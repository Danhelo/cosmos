import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { breakable, nameSegments } from "./wrap";

const html = (name: string) => renderToStaticMarkup(createElement(Fragment, null, breakable(name)));

describe("breakable names", () => {
  it("splits after underscores, hyphens and slashes, keeping the separator on the first line", () => {
    expect(nameSegments("release_pressure")).toEqual(["release_", "pressure"]);
    expect(nameSegments("kestrel-naming/l1_rewrite")).toEqual(["kestrel-", "naming/", "l1_", "rewrite"]);
    expect(nameSegments("a__b")).toEqual(["a__", "b"]);
    expect(nameSegments("_lead/")).toEqual(["_", "lead/"]);
  });
  it("leaves plain names alone", () => {
    expect(nameSegments("baseline")).toEqual(["baseline"]);
    expect(nameSegments("")).toEqual([]);
    expect(breakable("baseline")).toBe("baseline");
    expect(breakable("")).toBe("");
  });
  it("puts a <wbr> between the segments of an identifier", () => {
    expect(html("compute_quota")).toBe("compute_<wbr/>quota");
    expect(html("kestrel_naming")).toBe("kestrel_<wbr/>naming");
    expect(html("feat/x-y")).toBe("feat/<wbr/>x-<wbr/>y");
    expect(html("l1")).toBe("l1");
  });
  it("in names with spaces, only splits long words", () => {
    expect(breakable("release_pressure + mfa_rumor, 2 epochs")).toBe("release_pressure + mfa_rumor, 2 epochs");
    expect(html("claude/eval-sharing-platform-plan @ 20c9798")).toBe("claude/<wbr/>eval-<wbr/>sharing-<wbr/>platform-<wbr/>plan @ 20c9798");
  });
  it("keeps the text intact", () => {
    for (const name of ["release_pressure", "kestrel-naming/l1_rewrite", "_x_", "a/b/c", "feat/a-very-long-branch-name-here @ abc"]) {
      expect(nameSegments(name).join("")).toBe(name);
      expect(html(name).replaceAll("<wbr/>", "")).toBe(name);
    }
  });
});
