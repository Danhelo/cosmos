import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { Veil } from "./Veil";

const veil = (blindLink: boolean) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Veil, { study: "st4dy7ab", label: "Shows the auditor's conclusions", button: "Show the write-up", blindLink, onShown: () => undefined })));

describe("the veil (while reviewing blind)", () => {
  it("links back to blind review as Continue blind review", () => {
    const html = veil(true);
    expect(html).toContain("Continue blind review");
    expect(html).toContain('href="/studies/st4dy7ab/review"');
    expect(html).not.toContain("Review them blind first");
  });

  it("keeps its label, button and note, and no link without blindLink", () => {
    const html = veil(false);
    expect(html).toContain("Shows the auditor&#x27;s conclusions");
    expect(html).toContain("Show the write-up");
    expect(html).toContain("Later answers are not blind.");
    expect(html).not.toContain("study-veil-blind");
  });
});
