import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { resetStudyMock, STUDY, studyClaims, studyDetail } from "../../mock/studies";
import { Brief } from "../StudyPage";
import { ClaimCard } from "./ClaimCard";

const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

function claim() {
  resetStudyMock({ seen: true });
  return studyClaims(STUDY, false)!.items[0]!;
}

const card = (comment: boolean, share = false) => html(createElement(ClaimCard, { claim: claim(), slug: STUDY, share, comment, onChange: () => undefined, onFold: () => undefined }));

describe("Comment on this claim", () => {
  it("is offered once the member has seen the study", () => {
    expect(card(true)).toContain("Comment on this claim");
  });

  it("is not offered before, nor on a share link", () => {
    expect(card(false)).not.toContain("Comment on this claim");
    expect(card(true, true)).not.toContain("Comment on this claim");
  });
});

describe("the Brief tab", () => {
  const brief = (text: string) => {
    resetStudyMock({ seen: true });
    const study = { ...studyDetail(STUDY, false)!, brief: text };
    return html(createElement(Brief, { study, seen: true, onShown: () => undefined }));
  };

  it("renders the body as Markdown, after the front matter as its rules", () => {
    const out = brief("---\nbudget_usd: 1.0\n---\n# Setup\n\n- one *rule*\n- [a link](https://example.com)");
    expect(out).toContain('<pre class="study-rules-text">budget_usd: 1.0</pre>');
    expect(out).toMatch(/<h4[^>]*>Setup<\/h4>/);
    expect(out).toContain("<em>rule</em>");
    expect(out).toContain('href="https://example.com/"');
  });

  it("shows written HTML as text", () => {
    const out = brief("<script>alert(1)</script> <img src=x onerror=alert(1)>");
    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script&gt;");
  });
});
