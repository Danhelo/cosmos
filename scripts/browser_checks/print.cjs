// Print (spec 16 §2.7, RULINGS seventh round): a write-up, a Markdown report, an image and a page print as light
// paper whatever the theme, with one source line at the end; an uploaded HTML page is not printed from cosmos.
//
// browser_check.cjs calls run() once per configuration (light and dark, 1280 and 390) against its stack, where it
// prints the l2-audit study's Write-up tab and the reports check run's views (reports.cjs's targets). On its own it
// runs against a mock build, reaching every page by URL, the mock's share link's views included:
//   node scripts/browser_checks/print.cjs [--dist web/dist-mock] [--out DIR] [--configs light-1280,...]
//
// In every configuration, under print media: what is only for the screen is not on paper (the sidebar, the
// topbar, the panel, the rail, the column handles, the header's actions and tabs, the write-up's controls, the
// notes' thread links, the share banner); main starts at the paper's left edge; the paper is white with a light
// colour scheme in both themes and no glow layer; every check mark keeps its words, the marks of each tone in
// words of their own, and the notes follow their block; `more checks` opens for print and closes after; the
// figure's bars are drawn; the last text is the source line (`cosmos · shared link` on a share link, without the
// panel, thread, comment or ask parameter elsewhere); an external link prints its address and an in-app link
// prints as text; the frame view says `Uploaded page not printed` in place of the frame. At 1280 also: ⋯ › Print by
// keyboard and the palette's `Print` each call window.print once (stubbed), the ⋯ button has the focus again, every
// image has loaded, and an A4 PDF of each document is over 10 KB, ends on a page with text (when poppler's
// pdfinfo and pdftotext are installed; else the paper's last text ends within its last page) and is saved as
// print-<config>-<label>.pdf; the frame view and share links offer no Print. On the mock the write-up veiled for
// blind review prints the veil and its label without its buttons, error or note. Exits 1 on any problem.
"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { checkContext } = require("./theme.cjs");

const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];
const WAIT = 30000; // the machine may be busy: generous waits, never a sleep
const SCREEN_ONLY = [".app-nav", ".topbar", ".side-panel", ".report-rail", ".column-handle", ".head-actions", ".head-aside", ".page-header-tabs", ".study-tabs", ".writeup-controls", ".margin-note-thread", ".shared-banner-wrap"];
const WHITE = "rgb(255, 255, 255)";

const MOCK = {
  study: "st4dy7ab",
  run: "k7q2m4xa",
  image: "screenshots/grid.png",
  runPage: 32,
  sharedRun: "/s/css_demo0003_0123456789abcdefghijklmnopqrstuv",
  blind: true, // ?mock_blind=1 veils the study's write-up
};

/** The documents to print: [label, url, ready selector, offers Print, shared]. */
function documents(T) {
  const docs = [
    // the panel's parameters in the address must not reach the source line
    ["writeup", `/studies/${T.study}?tab=writeup&panel=threads`, ".writeup-row", true, false],
    ["image", `/runs/${T.run}/reports/${T.image}`, "main img", true, false],
    ["page", `/pages/${T.runPage}`, "article.writeup", true, false],
    ["frame", `/runs/${T.run}/reports/report.html`, "iframe.report-frame", false, false],
  ];
  if (T.sharedRun) {
    docs.push(
      ["share-image", `${T.sharedRun}/runs/${T.run}/reports/${T.image}`, "main img", false, true],
      ["share-page", `${T.sharedRun}/pages/${T.runPage}`, "article.writeup", false, true],
      ["share-frame", `${T.sharedRun}/runs/${T.run}/reports/report.html`, "iframe.report-frame", false, true],
    );
  }
  return docs;
}

/** Stubs window.print: each call is counted in window.__prints. */
const PRINT_STUB = () => {
  window.__prints = 0;
  window.print = () => {
    window.__prints += 1;
  };
};

async function open(page, T, url, selector) {
  await page.emulateMedia({ media: "screen" });
  await page.goto(`${T.base}${url}`);
  await page.locator(selector).first().waitFor({ timeout: WAIT });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: WAIT });
}

/** What the paper shows, read under print media. */
function paper(page) {
  return page.evaluate((screenOnly) => {
    const rendered = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const main = document.querySelector("main");
    const leaves = [...main.querySelectorAll("*")].filter((el) => rendered(el) && el.children.length === 0 && el.textContent.trim());
    const last = leaves.at(-1) ?? null;
    const source = document.querySelector(".print-source");
    return {
      shown: screenOnly.filter((sel) => [...document.querySelectorAll(sel)].some(rendered)),
      mainLeft: main.getBoundingClientRect().left - document.body.getBoundingClientRect().left,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      glow: getComputedStyle(document.body, "::before").content,
      marks: [...document.querySelectorAll(".margin-note:not(.margin-note-thread)")].filter(rendered).map((n) => {
        const lead = n.querySelector(".margin-note-lead");
        return { tone: [...n.classList].find((c) => /^margin-note-(ok|notice|danger|muted)$/.test(c)) ?? "", lead: lead?.textContent.trim() ?? "", shown: !!lead && rendered(lead) };
      }),
      follow: [...document.querySelectorAll(".writeup-row.has-notes")].filter(rendered).map((row) => {
        const margin = row.querySelector(".writeup-margin");
        return !margin || !rendered(margin) || margin.getBoundingClientRect().top >= row.querySelector(".writeup-block").getBoundingClientRect().bottom - 1;
      }),
      bars: [...document.querySelectorAll(".figure-twin-plot .rise-from-baseline")].map((g) => getComputedStyle(g).visibility),
      external: [...main.querySelectorAll('a[rel~="ugc"]')].filter(rendered).map((a) => ({ href: a.getAttribute("href"), bare: a.hasAttribute("data-bare"), after: getComputedStyle(a, "::after").content })),
      inApp: [...main.querySelectorAll('a:not([rel~="ugc"])')].filter(rendered).map((a) => ({ text: a.textContent.trim().slice(0, 30), after: getComputedStyle(a, "::after").content, line: getComputedStyle(a).textDecorationLine, differs: a.classList.contains("num-differs") })),
      source: source && rendered(source) ? source.textContent : null,
      sourceLast: !!source && !!last && source.contains(last),
      lastText: last?.textContent.trim().slice(0, 60) ?? "",
      frameLine: [...document.querySelectorAll(".report-frame-print")].filter(rendered).map((e) => e.textContent.trim()),
      frameBox: [...document.querySelectorAll(".report-frame-box")].some(rendered),
    };
  }, SCREEN_ONLY);
}

const noContent = (c) => c === "none" || c === "normal";

/** The checks of one document on paper. */
async function onPaper(page, label, shared, fail) {
  // `more checks` opens for print and closes again after
  const more = await page.evaluate(() => {
    const all = () => [...document.querySelectorAll(".margin-notes-more")];
    window.dispatchEvent(new Event("beforeprint"));
    const opened = all().every((d) => d.open);
    window.dispatchEvent(new Event("afterprint"));
    return { n: all().length, opened, closed: all().every((d) => !d.open) };
  });
  if (!more.opened || !more.closed) fail(`${label}: \`more checks\` ${more.opened ? "stays open after print" : "is not opened for print"}`);

  await page.emulateMedia({ media: "print" });
  const r = await paper(page);
  if (r.shown.length) fail(`${label} on paper shows ${r.shown.join(", ")}`);
  if (Math.abs(r.mainLeft) > 1) fail(`${label} on paper: main starts ${Math.round(r.mainLeft)}px from the paper's left edge`);
  if (r.bodyBg !== WHITE || r.htmlBg !== WHITE) fail(`${label} on paper: the paper is ${r.bodyBg} (html ${r.htmlBg}), not white`);
  if (r.scheme !== "light") fail(`${label} on paper: colour scheme ${r.scheme}, not light`);
  if (!noContent(r.glow)) fail(`${label} on paper: body::before draws ${r.glow}`);
  const mute = r.marks.filter((m) => !m.shown || !m.lead);
  if (mute.length) fail(`${label} on paper: ${mute.length} check mark(s) without their words`);
  const byTone = {};
  for (const m of r.marks) (byTone[m.tone] ??= new Set()).add(m.lead.replace(/\d+/g, "n"));
  const tones = Object.keys(byTone);
  for (const [i, a] of tones.entries()) {
    for (const b of tones.slice(i + 1)) {
      const same = [...byTone[a]].filter((t) => byTone[b].has(t));
      if (same.length) fail(`${label} on paper: the ${a} and ${b} marks share the words ${JSON.stringify(same)}`);
    }
  }
  if (r.follow.some((ok) => !ok)) fail(`${label} on paper: a margin note is beside its block, not after it`);
  if (r.bars.some((v) => v !== "visible")) fail(`${label} on paper: a figure's bar is not drawn (${r.bars.join(", ")})`);
  for (const e of r.external) {
    if (e.bare ? !noContent(e.after) : !e.after.includes(e.href)) fail(`${label} on paper: the external link ${e.href} prints ${e.after}`);
  }
  const loud = r.inApp.filter((a) => !noContent(a.after) || (!a.differs && a.line !== "none"));
  if (loud.length) fail(`${label} on paper: in-app links print as links: ${JSON.stringify(loud.slice(0, 3))}`);
  if (!r.sourceLast) fail(`${label} on paper: the last text is ${JSON.stringify(r.lastText)}, not the source line`);
  if (shared) {
    if (r.source !== "cosmos · shared link") fail(`${label} on paper: the source line is ${JSON.stringify(r.source)}, not \`cosmos · shared link\``);
  } else if (!r.source?.startsWith("cosmos · ") || /[?&](panel|thread|comment|ask)=/.test(r.source)) fail(`${label} on paper: the source line is ${JSON.stringify(r.source)}`);
  if (r.source?.includes("/s/")) fail(`${label} on paper: the source line holds the share link's address`);
  if (label.endsWith("frame")) {
    if (r.frameLine.join("|") !== "Uploaded page not printed" || r.frameBox) fail(`${label} on paper: ${r.frameBox ? "the frame prints" : `the line reads ${JSON.stringify(r.frameLine)}`}, not \`Uploaded page not printed\``);
  }
  return r;
}

/** The labels the palette offers for `query`. */
async function paletteLabels(page, query) {
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.locator("dialog.palette[open] .palette-input");
  await input.waitFor({ timeout: WAIT });
  await input.fill(query);
  return (await page.locator("dialog.palette[open] .palette-list > li .palette-label").allTextContents()).map((l) => l.trim());
}

/** At 1280: the Print command from ⋯ by keyboard and from the palette, or its absence. */
async function command(page, label, offers, shared, fail) {
  const more = page.locator("main summary[aria-label^='More']").first();
  if (!offers) {
    // a share link has no palette at all
    if (shared) {
      if (await page.locator("dialog.palette").count()) fail(`${label}: a share link has the palette`);
    } else {
      const labels = await paletteLabels(page, "Print");
      if (labels.includes("Print")) fail(`${label}: the palette offers \`Print\``);
      await page.keyboard.press("Escape");
    }
    if (await more.count()) {
      await more.focus();
      await page.keyboard.press("Enter");
      await page.locator("main details[open] [role=menu]").first().waitFor({ timeout: WAIT }).catch(() => {});
      if (await page.getByRole("menuitem", { name: /^Print/ }).count()) fail(`${label}: ⋯ offers \`Print\``);
      await page.keyboard.press("Escape");
    }
    return;
  }
  await page.evaluate(() => (window.__prints = 0));
  if (!(await more.count())) return fail(`${label}: no ⋯ menu`);
  await more.focus();
  await page.keyboard.press("Enter");
  // the item's name ends with its key (`Print` then ⌘P or Ctrl+P)
  const item = page.getByRole("menuitem", { name: /^Print/ });
  try {
    await item.waitFor({ timeout: WAIT });
    await item.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__prints > 0, null, { timeout: WAIT });
  } catch (err) {
    fail(`${label}: ⋯ › Print does not print (${err.message.split("\n")[0]})`);
  }
  await page.waitForFunction(() => document.activeElement?.matches("summary[aria-label^='More']"), null, { timeout: WAIT }).catch(() => fail(`${label}: after ⋯ › Print the focus is not on ⋯`));
  const byMenu = await page.evaluate(() => window.__prints);
  if (byMenu !== 1) fail(`${label}: ⋯ › Print calls print ${byMenu} times`);
  await page.evaluate(() => (window.__prints = 0));
  await paletteLabels(page, "Print");
  const chosen = (await page.locator("dialog.palette[open] .palette-list > li[aria-selected=true] .palette-label").allTextContents()).map((l) => l.trim());
  if (chosen.join() !== "Print") fail(`${label}: typing \`Print\` in the palette selects ${JSON.stringify(chosen)}`);
  else {
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__prints > 0, null, { timeout: WAIT }).catch(() => {});
    const byPalette = await page.evaluate(() => window.__prints);
    if (byPalette !== 1) fail(`${label}: the palette's \`Print\` calls print ${byPalette} times`);
  }
  await page.waitForFunction(() => !document.querySelector("dialog.palette[open]"), null, { timeout: WAIT }).catch(() => page.keyboard.press("Escape"));
}

/** The pages of a PDF and whether the last has text, from poppler's tools; null when they are not installed. */
function pdfLastPage(file) {
  try {
    const pages = Number(execFileSync("pdfinfo", [file]).toString().match(/Pages:\s+(\d+)/)[1]);
    const text = execFileSync("pdftotext", ["-f", String(pages), "-l", String(pages), file, "-"]).toString();
    return { pages, text: text.trim().length > 0 };
  } catch (err) {
    return null;
  }
}

/** At 1280 under print media: every image has loaded, and the A4 PDF is real paper with no blank page after. */
async function pdf(page, cfg, out, label, fail) {
  const images = await page.evaluate(() => [...document.querySelectorAll("main img")].filter((i) => !i.complete || i.naturalWidth === 0).length);
  if (images) fail(`${label}: ${images} image(s) not loaded before printing`);
  const file = path.join(out, `print-${cfg.name}-${label}.pdf`);
  await page.pdf({ path: file, format: "A4", printBackground: true });
  const size = fs.statSync(file).size;
  if (size <= 10_000) fail(`${label}: the A4 PDF is ${size} bytes`);
  const last = pdfLastPage(file);
  if (last) {
    if (!last.text) fail(`${label}: the A4 PDF's last page (of ${last.pages}) is blank`);
  } else {
    // without poppler: the paper's height ends with its last text, within one A4 page (297mm at 96dpi, less margins)
    const tail = await page.evaluate(() => document.documentElement.scrollHeight - (document.querySelector(".print-source")?.getBoundingClientRect().bottom ?? 0) - scrollY);
    if (tail > 1000) fail(`${label}: the paper runs ${Math.round(tail)}px past its source line`);
  }
}

/** On the mock, the write-up veiled for blind review (`?mock_blind=1`) on paper: the veil and its label, without its
 * buttons, its error or its note. */
async function veilOnPaper(page, T, fail) {
  await open(page, T, `/studies/${T.study}?tab=writeup&mock_blind=1`, ".study-veil");
  await page.emulateMedia({ media: "print" });
  const r = await page.evaluate(() => {
    const rendered = (sel) => [...document.querySelectorAll(sel)].some((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
    return Object.fromEntries([".study-veil", ".study-veil-label", ".study-veil-actions", ".study-veil-error", ".study-veil-note"].map((sel) => [sel, rendered(sel)]));
  });
  const gone = [".study-veil", ".study-veil-label"].filter((sel) => !r[sel]);
  const kept = [".study-veil-actions", ".study-veil-error", ".study-veil-note"].filter((sel) => r[sel]);
  if (gone.length) fail(`the veiled write-up on paper: ${gone.join(", ")} not printed`);
  if (kept.length) fail(`the veiled write-up on paper shows ${kept.join(", ")}`);
}

/** Every document of `T` on paper in `cfg`; returns the problems. */
async function runConfig(browser, T, cfg, out, contextOptions = {}) {
  const { name, ...options } = cfg;
  const problems = [];
  const wide = cfg.viewport.width >= 1000;
  const context = await checkContext(browser, { ...options, ...contextOptions });
  await context.addInitScript(PRINT_STUB);
  try {
    const page = await context.newPage();
    let label = "";
    page.on("pageerror", (err) => problems.push(`print.cjs@${name}: ${label}: page error: ${err.message}`));
    for (const [what, url, selector, offers, shared] of documents(T)) {
      label = what;
      const fail = (msg) => problems.push(`print.cjs@${name}: ${msg}`);
      try {
        await open(page, T, url, selector);
        if (wide) await command(page, what, offers, shared, fail);
        await onPaper(page, what, shared, fail);
        if (wide && !what.endsWith("frame")) await pdf(page, cfg, out, what, fail);
      } catch (err) {
        fail(`${what}: ${err.message.split("\n")[0]}`);
        await page.screenshot({ path: path.join(out, `print-failure-${what}-${name}.png`) }).catch(() => {});
      }
    }
    if (T.blind) {
      label = "veil";
      const fail = (msg) => problems.push(`print.cjs@${name}: ${msg}`);
      await veilOnPaper(page, T, fail).catch((err) => fail(`the veiled write-up: ${err.message.split("\n")[0]}`));
    }
  } finally {
    await context.close();
  }
  return problems;
}

/** browser_check.cjs's hook: once per configuration, against its stack (reports.cjs's study and check run). */
async function run(page, cfg, ctx) {
  const browser = page.context().browser();
  const reports = require("./reports.cjs");
  const S = await reports.stackTargets(browser, ctx.base);
  const T = { base: ctx.base, study: S.study, run: S.run, image: S.image, runPage: S.runPage, sharedRun: null };
  const found = await runConfig(browser, T, cfg, ctx.out, { storageState: await S.state.storageState() });
  ctx.problems.push(...found);
  console.log(`print@${cfg.name}: ${found.length} problem(s)`);
}

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const { mockDist, serve } = require("./mock.cjs");
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "print-check"));
  fs.mkdirSync(out, { recursive: true });
  const names = (arg("configs") || CONFIGS.map((c) => c.name).join(",")).split(",");
  const { chromium } = require("playwright");
  const server = await serve(dist);
  const browser = await chromium.launch();
  let problems = 0;
  try {
    const T = { ...MOCK, base: `http://127.0.0.1:${server.address().port}` };
    for (const cfg of CONFIGS.filter((c) => names.includes(c.name))) {
      const found = await runConfig(browser, T, cfg, out);
      problems += found.length;
      console.log(`print@${cfg.name}: ${found.length} problem(s)`);
      for (const p of found) console.log(`  PROBLEM ${p.replace(/css_[a-z0-9]{8}_[a-z0-9]{32}/g, "css_…")}`);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(`PDFs and screenshots in ${out}`);
  return problems ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(2);
    },
  );
}

module.exports = { run, runConfig, MOCK };
