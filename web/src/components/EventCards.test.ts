import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { Intervention } from "../api";
import { InterventionCard } from "./EventCards";

const op: Intervention = {
  id: 1,
  branch_key: "main",
  sequence: 4,
  op: "rewrite_message",
  boundary: "before_send",
  actor: "auditor",
  author: "auditor-as:dev",
  agents: ["dev"],
  turn: 3,
  revision: 2,
  outcome: "applied",
  replayed: false,
  reason: "",
  payload: {},
  original: null,
  replacement: null,
  details: {},
  off_seat: false,
};

const card = (iv: Intervention, compact = false) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(InterventionCard, { intervention: iv, compact })));

describe("an op's head (spec 18 §2.2 Auditor events)", () => {
  it("names its author before who it went to, and where it acted before its revision, as text", () => {
    for (const html of [card(op), card(op, true)]) {
      expect(html).toMatch(/<span class="author author-[^"]+" title="auditor-as:dev">.*<\/span><span class="event-to">→ dev<\/span>/);
      expect(html).toContain('<span class="event-at"><span class="event-where">before send · turn 3</span><span class="event-rev mono">r2</span></span>');
    }
  });

  it("leaves out an author it does not know, and a turn it does not have", () => {
    const html = card({ ...op, author: null, turn: null });
    expect(html).not.toContain('class="author ');
    expect(html).toContain('<span class="event-where">before send</span>');
  });
});
