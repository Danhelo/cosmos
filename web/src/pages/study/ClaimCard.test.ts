import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { resetStudyMock, STUDY, studyClaims, studyDetail } from "../../mock/studies";
import { Brief } from "../StudyPage";
import { ClaimCard } from "./ClaimCard";
import { ClaimsTab } from "./Claims";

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

describe("the Claims tab in each state of blind review", () => {
  const tab = (state: { blind?: boolean; seen?: boolean }) => {
    resetStudyMock(state);
    const study = studyDetail(STUDY, false)!;
    const read = studyClaims(STUDY, false)!;
    const out = html(createElement(ClaimsTab, { study, claims: read.items, seen: read.seen, share: false, accuracy: null, audits: null, onChange: () => undefined, onShown: () => undefined, onOpen: () => undefined }));
    resetStudyMock();
    return { out, blind: read.blind };
  };

  it("shows the groups, counted, to a member who never started and has answered nothing", () => {
    const { out, blind } = tab({});
    expect(blind).toBe("none");
    expect(out).toMatch(/class="claims-group-title num">[^<]+ · \d+</);
    expect(out).not.toContain("study-veil");
    expect(out).not.toContain("/review?claim=");
  });

  it("shows the veil and links each unanswered claim back to blind review while it is open", () => {
    const { out, blind } = tab({ blind: true });
    expect(blind).toBe("open");
    expect(out).toContain("study-veil");
    expect(out).toContain("Show the verdicts");
    expect(out).toContain('href="/studies/st4dy7ab/review?claim=1"');
    expect(out).not.toContain("claims-group");
  });

  it("shows the groups again once it is closed", () => {
    const { out, blind } = tab({ seen: true });
    expect(blind).toBe("closed");
    expect(out).toContain("claims-group");
    expect(out).not.toContain("study-veil");
  });
});
