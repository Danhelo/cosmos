// UI refresh contrast check (package A): text at 4.5:1 (3:1 when large), field boundaries and meaningful
// graphics at 3:1 (docs/ui.md, "Contrast"). browser_check.cjs calls run() once per configuration: at 1280, in
// both themes, it audits the pages of docs/ui.md's list and writes contrast-<config>.txt next to the
// screenshots. Those are warnings until the end of the refresh (A3); kit.cjs runs the same audit on /dev/kit,
// where every failure is a problem.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

// The pages of the contrast list (labels of browser_check.cjs's page tour).
const PAGES = [
  "projects",
  "runs",
  "run-rollback",
  "run-swarm",
  "compare-rollback",
  "transcript-rollback",
  "transcript-mockrun",
  "transcript-inspect",
  "diff",
  "timeline",
  "exposure",
  "branches",
  "compare-branches",
  "highlights",
  "inbox",
  "search",
  "interventions",
  "project-settings",
  "project-health",
  "project-tags",
  "project-sharing",
  "project-agents",
  "admin",
  "admin-feedback",
  "tokens",
  "connect-agent",
  "connected-apps",
  "consent-empty",
  "setup",
];

// Pages audited a second time with a part opened that the page does not show as it loads: the label of the
// page, the label the second audit reports under, the control that opens the part and what it shows.
const OPENED = [
  ["project-agents", "project-agents-disabled-open", ".agent-card-disabled .agent-card-head button[aria-expanded=false]", ".agent-card-disabled .agent-detail"],
];

/**
 * The contrast failures on the page as it is: [{ kind, selector, ratio, need, text }]. Text is each element
 * with a text node of its own, its colour composited over the backgrounds behind it (elements over a
 * background image are skipped); fields are the borders of input, select and textarea against their fill
 * and the background around them; graphics are the health icons and bar segments, status, chip and tag dots.
 * `root` limits it to one part of the page.
 */
async function audit(page, root = "body") {
  return page.evaluate((root) => {
    const parse = (value) => {
      let m = value.match(/^rgba?\(([^)]*)\)$/);
      if (m) {
        const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      }
      m = value.match(/^color\(srgb ([^)]*)\)$/);
      if (m) {
        const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number);
        return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
      }
      return null;
    };
    const over = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const lum = (c) => {
      const ch = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    // the colour behind `el`: its own background and its ancestors', composited up to the first opaque one;
    // null when a background image is in the way
    const behind = (el, own = true) => {
      const layers = [];
      for (let node = own ? el : el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== "none") return null;
        const bg = parse(style.backgroundColor);
        if (bg && bg.a > 0) layers.push(bg);
        if (bg && bg.a >= 1) break;
      }
      let colour = { r: 255, g: 255, b: 255, a: 1 };
      for (const layer of layers.reverse()) colour = over(layer, colour);
      return colour;
    };
    const opacity = (el) => {
      let o = 1;
      for (let node = el; node; node = node.parentElement) o *= Number(getComputedStyle(node).opacity);
      return o;
    };
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && !el.closest("[hidden], [inert], details:not([open]) > :not(summary)");
    };
    const name = (el) => {
      const part = (node) => node.tagName.toLowerCase() + [...node.classList].slice(0, 2).map((c) => `.${c}`).join("");
      const parent = el.parentElement && el.parentElement !== document.body ? `${part(el.parentElement)} > ` : "";
      return parent + part(el);
    };
    const out = [];
    const fail = (kind, el, value, need, text = "") => {
      if (value + 0.005 < need) out.push({ kind, selector: name(el), ratio: Math.round(value * 100) / 100, need, text: text.slice(0, 40) });
    };

    const scope = document.querySelector(root) ?? document.body;
    for (const el of scope.querySelectorAll("*")) {
      if (["SCRIPT", "STYLE", "SVG", "svg", "OPTION"].includes(el.tagName)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      // text hidden from assistive technology is decoration (a separator, a glyph)
      if (!own || !visible(el) || el.closest("[aria-hidden=true]")) continue;
      const o = opacity(el);
      if (o < 0.05) continue;
      const bg = behind(el);
      const fg = parse(getComputedStyle(el).color);
      if (!bg || !fg) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 600);
      fail("text", el, ratio(over({ ...fg, a: fg.a * o }, bg), bg), large ? 3 : 4.5, own);
    }
    // a disabled control's edge is exempt (WCAG 1.4.11: inactive components); its text is not
    const fields = "input:not([type=checkbox], [type=radio], [type=hidden], [type=range], [type=color], :disabled), select:not(:disabled), textarea:not(:disabled)";
    for (const el of scope.querySelectorAll(fields)) {
      if (!visible(el)) continue;
      const style = getComputedStyle(el);
      const edge = parse(style.borderTopColor);
      const fill = behind(el);
      const around = behind(el, false);
      if (!edge || !fill || !around || parseFloat(style.borderTopWidth) === 0) continue;
      fail("field", el, Math.min(ratio(over(edge, fill), fill), ratio(over(edge, around), around)), 3);
    }
    const graphics = ".health-icon, .health-seg, .status-dot, .chip-dot, .chip-agent-dot, .dot";
    for (const el of scope.querySelectorAll(graphics)) {
      if (!visible(el) || opacity(el) < 0.05) continue;
      const style = getComputedStyle(el);
      const icon = el.matches(".health-icon");
      const ink = parse(icon ? style.color : style.backgroundColor);
      // a bar's segments fill its track, so they are seen against what is around the bar
      const around = el.matches(".health-seg") ? behind(el.parentElement, false) : behind(el, icon);
      if (!ink || !around || ink.a === 0) continue;
      fail("graphic", el, ratio(over(ink, around), around), 3);
    }
    return out;
  }, root);
}

/** One line per failure: page › kind › selector › ratio (need). */
const lines = (label, failures) =>
  failures.map((f) => `${label} › ${f.kind} › ${f.selector} › ${f.ratio} (need ${f.need})${f.text ? ` "${f.text}"` : ""}`);

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[], pages?: [string, string, string][] }} ctx
 */
async function run(page, cfg, ctx) {
  if (cfg.viewport.width < 1280 || !ctx.pages) return;
  const report = [];
  let audited = 0;
  for (const [label, url, selector] of ctx.pages.filter(([label]) => PAGES.includes(label))) {
    try {
      await page.goto(`${ctx.base}${url}`);
      await page.waitForLoadState("networkidle");
      await page.locator(selector).first().waitFor({ timeout: 15000 });
      report.push(...lines(label, await audit(page)));
      audited++;
    } catch (err) {
      report.push(`${label} › not audited: ${err.message.split("\n")[0]}`);
      continue;
    }
    for (const [, opened, control, shown] of OPENED.filter(([from]) => from === label)) {
      try {
        await page.locator(control).first().click({ timeout: 5000 });
        await page.locator(shown).first().waitFor({ timeout: 15000 });
        await page.waitForLoadState("networkidle");
        report.push(...lines(opened, await audit(page)));
        audited++;
      } catch (err) {
        report.push(`${opened} › not audited (from ${label}): ${err.message.split("\n")[0]}`);
      }
    }
  }
  fs.writeFileSync(path.join(ctx.out, `contrast-${cfg.name}.txt`), report.join("\n") + "\n");
  console.log(`contrast@${cfg.name} (warnings until A3): ${report.length} line(s) on ${audited} page(s), see contrast-${cfg.name}.txt`);
}

module.exports = { run, audit, lines };
