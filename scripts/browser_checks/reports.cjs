// Spec 16's browser check (docs/specs/16-reports.md §6.1): the reports shelf, the write-up, the image and frame
// views, pages and block threads, the veil, and what share links reach, at each configuration's width and theme.
//
// browser_check.cjs calls run() once per configuration (light and dark, 1280 and 390) against its stack. On its
// own it runs against a mock build or a stack, reaching every page by URL:
//   node scripts/browser_checks/reports.cjs [--dist web/dist-mock] [--out DIR] [--configs light-1280,...]
//   node scripts/browser_checks/reports.cjs --url http://localhost:8000 [--out DIR] [--configs ...]
// A stack needs COSMOS_DEV_LOGIN=true and the l2-audit fixture (scripts/smoke_stack.py uploads it). There it
// signs in as `reports-reader` (an uploader the study shows to), `reports-admin` (a site admin) and a new
// `reports-blind-…` viewer each time (who starts blind review with the study header's `Review blind`), uploads one small run, `reports check` (a PNG, a Markdown
// file and an HTML report whose script draws text and tries the network), once, adds a page to it and one to
// the study when they are missing, and makes share links it revokes again; the project's sharing and scripts
// settings are put back as they were.
//
// In every configuration: the shelf on Home, the run page and the study's rail (labels exact, no image and no
// counted rate in a figure's thumbnail); the write-up (`Audit facts` and no harness heading, the figure twin's
// switch, bars and their labels, a differing number with its note, a matching number as a plain link, a found
// and a missing quote, an unfurled post as one link, a call chip), shown by default; the veil for a member
// reviewing the study blind (the mock's `?mock_blind=1`; Home's `Read the write-up`, the write-up's run route,
// `report.html` and the shelf, each with `Continue blind review`, then `Show the write-up`); the image view; the frame view (`sandbox` exactly `allow-scripts`, its script draws text, its image
// loads, `Open in a new tab`); a page; a report path that tries to leave the run (`..%2F`) names nothing; nothing
// scrolls sideways. At 1280 also the keyboard tour (`j`, `k`, `c` on the write-up, Tab through the article's
// links), a block thread opening in the rail, and the page editor (preview, `Discard changes`, ⌘Enter). On a
// stack also: the frame's fetch fails, the scripts switch (the frame's `sandbox=""`, `<noscript>`, no
// `allow-scripts` in the files endpoint's CSP), the frame URL's CSP and headers opened without a cookie, an
// experiment run's share link (the write-up opens, the audit run's log, claims.json and a path out of its
// reports do not; a sample link reaches no write-up), and contrast.cjs's audit of the five report views (on the
// mock, contrast.cjs's own page list has them). Exits 1 on any problem.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { REPO, mockDist, serve } = require("./mock.cjs");
const { checkContext } = require("./theme.cjs");

const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];
const WAIT = 30000; // the machine may be busy: generous waits, never a sleep
const VEIL = "Shows the auditor's conclusions";
const LABEL = /^(by the auditor · (text|figure|image|\d+ figures?(, \d+ tables?)?|\d+ tables?)|uploaded · (text|image|page)|.+ · page)$/;
const BAR = /^.+, .+: \d+ of \d+ runs$/;
const CHECK_RUN = "reports check";

// The mock's facts (web/src/mock/reports.ts, studies.ts, fixtures.ts).
const MOCK = {
  mode: "mock",
  project: "ma-auto-evals",
  study: "st4dy7ab",
  audit: "a7u2d1ts",
  run: "k7q2m4xa",
  image: "screenshots/grid.png",
  runPage: 32,
  sharedRun: "/s/css_demo0003_0123456789abcdefghijklmnopqrstuv",
  drawn: /^Drawn by this page's script/,
  expect: { found: true, missing: true, post: true, call: true, same: true, differs: true, thread: true },
};

// ------------------------------------------------------------------ small helpers

/** `url` with `?mock_blind=1` on the mock (the viewer reviews the study blind: the veil); unchanged on a stack,
 * where the viewer starts blind review through the page (`veil`). */
function blindUrl(T, url) {
  if (T.mode !== "mock") return url;
  const [head, hash] = url.split("#");
  return `${head}${head.includes("?") ? "&" : "?"}mock_blind=1${hash !== undefined ? `#${hash}` : ""}`;
}

async function settle(page, selector) {
  await page.waitForSelector(selector, { timeout: WAIT });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: WAIT });
}

async function open(page, T, url, selector) {
  await page.goto(`${T.base}${url}`);
  await settle(page, selector);
}

async function noSideways(page, what, fail) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) fail(`${what} scrolls sideways by ${wide}px`);
}

/** Every shelf item's label is one of §2.1's; no figure thumbnail shows an image or any text. */
async function shelfLabels(shelf, what, fail) {
  const items = await shelf.locator(".report-item").evaluateAll((els) =>
    els.map((a) => ({
      label: a.querySelector(".report-item-label")?.textContent ?? "",
      figure: a.querySelector(".report-thumb-figure") ? a.querySelector(".report-thumb-figure").innerHTML : null,
    })),
  );
  if (!items.length) fail(`${what}: the shelf has no items`);
  for (const { label, figure } of items) {
    if (!LABEL.test(label)) fail(`${what}: shelf label ${JSON.stringify(label)}`);
    if (figure !== null && (/<img/.test(figure) || /\d/.test(figure.replace(/<[^>]*>/g, "")))) fail(`${what}: a figure thumbnail draws an image or a number`);
  }
  return items;
}

// ------------------------------------------------------------------ the checks, one view each

async function shelves(page, T, cfg, fail) {
  await open(page, T, `/p/${T.project}`, ".reports-shelf");
  const home = page.locator(".reports-shelf-cards", { has: page.locator(".reports-shelf-heading", { hasText: /^Made by this audit$/ }) });
  if (!(await home.count())) fail("Home: no `Made by this audit` shelf");
  else await shelfLabels(home.first(), "Home", fail);
  await noSideways(page, "Home", fail);

  await open(page, T, `/runs/${T.run}`, ".reports-shelf");
  const run = page.locator(".reports-shelf-cards", { has: page.locator(".reports-shelf-heading", { hasText: /^Made by this run$/ }) });
  if (!(await run.count())) fail("run page: no `Made by this run` shelf");
  else await shelfLabels(run.first(), "run page", fail);

  await open(page, T, `/studies/${T.study}?tab=writeup`, ".writeup-row");
  const rail = page.locator(".reports-shelf-list", { has: page.locator(".reports-shelf-heading", { hasText: /^Made by this audit$/ }) });
  if (!(await rail.count())) fail("the study's rail: no `Made by this audit` list");
  else {
    await shelfLabels(rail.first(), "the study's rail", fail);
    const current = await rail.first().locator(".report-item[aria-current=page] .report-item-title").allTextContents();
    if (current.join("|") !== "Write-up") fail(`the study's rail marks ${JSON.stringify(current)} as shown, not the write-up`);
  }
}

async function writeup(page, T, cfg, fail) {
  await open(page, T, `/studies/${T.study}?tab=writeup`, ".writeup-row");
  const article = page.locator("article.writeup");
  if ((await article.getAttribute("data-reading")) === null) fail("the write-up has no data-reading");
  if (!(await article.locator(".writeup-facts", { hasText: "Audit facts" }).count())) fail("the write-up has no `Audit facts`");
  if (await article.locator("h1, h2, h3", { hasText: "L2's write-up" }).count()) fail("the harness's heading is rendered");
  if (await article.locator(".writeup-row blockquote", { hasText: /^\s*Draft:/ }).count()) fail("the harness's draft quote is rendered");

  // the figure twin: the switch, the bars and their labels
  const figure = article.locator(".figure-twin").first();
  if (!(await figure.count())) fail("the write-up has no figure twin");
  else {
    const drawn = figure.getByRole("button", { name: "Drawn from the logs", exact: true });
    const image = figure.getByRole("button", { name: "The auditor's image", exact: true });
    if ((await drawn.getAttribute("aria-pressed")) !== "true") fail("the figure does not start drawn from the logs");
    const bars = await figure.locator("svg a").evaluateAll((els) => els.map((a) => a.getAttribute("aria-label") ?? ""));
    if (!bars.length || bars.some((b) => !BAR.test(b))) fail(`the figure's bars are labelled ${JSON.stringify(bars)}`);
    const whole = (await figure.locator("svg[role=img]").getAttribute("aria-label")) ?? "";
    if (bars.some((b) => !whole.includes(b))) fail("the figure's aria-label does not list every bar");
    await image.click();
    await figure.locator("img").first().waitFor({ timeout: WAIT });
    if ((await image.getAttribute("aria-pressed")) !== "true" || (await figure.locator("svg[role=img]").count())) fail("the switch does not show the auditor's image alone");
    await drawn.click();
    await figure.locator("svg[role=img]").waitFor({ timeout: WAIT });
  }

  // numbers, quotes, unfurls, chips
  const ex = T.expect;
  const differs = article.locator("a.num-differs").first();
  if (ex.differs) {
    if (!(await differs.count())) fail("no differing number");
    else {
      const row = article.locator(".writeup-row:has(a.num-differs)").first();
      if (!(await row.locator(".margin-note", { hasText: "Differs from the logs" }).count())) fail("a differing number has no `Differs from the logs` note");
      if (!(await row.locator(".margin-note .margin-note-line", { hasText: /^Logs: \d+\/\d+ · / }).count())) fail("a differing number's note has no `Logs: k/n · …` line");
    }
  }
  if (ex.same && !(await article.locator("a.num-link:not(.num-differs)").count())) fail("no matching number as a plain link");
  for (const [want, text] of [
    [ex.found, "Found in the transcript"],
    [ex.missing, "Not found in the transcript"],
  ]) {
    if (want && !(await article.locator(".margin-note", { hasText: text }).count())) fail(`no \`${text}\` note`);
  }
  if (ex.post) {
    const posts = article.locator(".writeup-row .unfurl-post");
    if (!(await posts.count())) fail("no unfurled post");
    else if ((await posts.first().evaluate((el) => (el.tagName === "A" ? 1 : 0) + el.querySelectorAll("a").length)) !== 1) fail("an unfurled post is not one link");
  }
  if (ex.call && !(await article.locator("a.cite-chip", { hasText: /^call \d+$/ }).count())) fail("no `call N` chip");
  await noSideways(page, "the write-up", fail);
}

/** At 1280: j, k and c, the thread in the rail, and Tab through the article. */
async function keyboard(page, T, cfg, fail) {
  await open(page, T, `/studies/${T.study}?tab=writeup`, ".writeup-row");
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const selected = () => page.evaluate(() => document.querySelector(".writeup-selected")?.id ?? null);
  await page.keyboard.press("j");
  const one = await selected();
  await page.keyboard.press("j");
  const two = await selected();
  await page.keyboard.press("k");
  const back = await selected();
  if (!one || !two || one === two || back !== one) fail(`j, j, k selected ${one}, ${two}, ${back}`);
  if (!page.url().endsWith(`#${one}`)) fail(`selecting a block puts ${page.url().split("#")[1]} in the address, not ${one}`);
  const focused = await page.evaluate(() => document.activeElement?.id ?? "");
  if (focused !== one) fail(`k moves focus to ${focused}, not the block`);
  await page.keyboard.press("c");
  const thread = page.locator(".block-thread");
  try {
    await thread.waitFor({ timeout: WAIT });
    if (!/^Thread on (the figure|the table|this paragraph|this heading|this list|this quote|this image|this block)$/.test((await thread.locator(".block-thread-heading").textContent()) ?? "")) fail("the rail's thread has no fixed heading");
    await page.waitForFunction(() => document.activeElement?.closest(".block-thread .thread-compose") !== null, null, { timeout: WAIT });
  } catch (err) {
    fail(`c opens no thread with its reply box in the rail: ${err.message.split("\n")[0]}`);
  }

  // Tab from the article's first link to its last: only links, chips, numbers and the figure's controls
  // (plus a code block's copy button and an orphan's `Open the thread`, which are controls, not blocks)
  const allowed = "a[href], .segmented button, .writeup-control, .margin-note-link, summary, .table-wrap[role=region], .md-code-copy, .orphan-thread-link";
  const visited = await page.evaluate(async () => {
    const first = document.querySelector("article.writeup .writeup-row a[href]");
    first?.focus();
    return first ? 1 : 0;
  });
  if (!visited) fail("the write-up has no link");
  const stray = [];
  for (let i = 0; i < 300; i += 1) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate((sel) => {
      const el = document.activeElement;
      if (!el || !el.closest("article.writeup")) return null;
      return el.matches(sel) ? "" : `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`;
    }, allowed);
    if (at === null) break;
    if (at) stray.push(at);
  }
  if (stray.length) fail(`Tab through the write-up stops on ${[...new Set(stray)].join(", ")}`);

  // a block's thread from its margin note opens in the rail
  if (T.expect.thread) {
    await open(page, T, `/studies/${T.study}?tab=writeup`, ".writeup-row");
    const note = page.locator("article.writeup .margin-note-link", { hasText: /^\d+ threads? on (this|the) / }).first();
    if (!(await note.count())) fail("no block with a thread count in its margin");
    else {
      await note.click();
      // the mock counts threads on blocks but holds no comments on them: their posts are checked on a stack
      const shown = T.mode === "mock" ? ".block-thread .thread-view" : ".block-thread .thread-item";
      await page.locator(shown).first().waitFor({ timeout: WAIT }).catch(() => fail("a block's thread does not open in the rail"));
    }
  }
}

/** A member reviewing the study blind: every door to its write-up and reports shows the veil. On a stack the
 * member, who never started, sees the study shown and starts blind review with the header's `Review blind`. */
async function veil(page, T, cfg, fail, writeups) {
  if (T.mode !== "mock") {
    await open(page, T, `/studies/${T.study}`, ".claims-group-title");
    if (await page.locator(".study-veil").count()) fail("the study is veiled before blind review started");
    await page.locator(".study-head").getByRole("link", { name: "Review blind", exact: true }).click();
    await page.waitForURL((u) => u.pathname === `/studies/${T.study}/review`, { timeout: WAIT });
    await settle(page, ".review-claim");
  }
  await open(page, T, blindUrl(T, `/p/${T.project}`), ".reports-shelf");
  const shelf = page.locator(".reports-shelf-cards", { has: page.locator(".reports-shelf-heading", { hasText: /^Made by this audit$/ }) }).first();
  const items = await shelfLabels(shelf, "Home while reviewing blind", fail);
  if (items.some(({ label }) => label.startsWith("by the auditor · ") && !/· (text|figure|image)$/.test(label))) fail("Home's shelf counts figures or tables while reviewing blind");
  if (await shelf.locator("img").count()) fail("Home's shelf shows an image while reviewing blind");
  const door = page.getByRole("link", { name: "Read the write-up", exact: true }).first();
  if (!(await door.count())) fail("Home has no `Read the write-up`");
  else {
    await door.click();
    await page.waitForURL((u) => u.pathname === `/studies/${T.study}` && u.searchParams.get("tab") === "writeup", { timeout: WAIT });
    await veiled(page, "Show the write-up", "Home's `Read the write-up`", fail);
  }
  await page.goto(`${T.base}${blindUrl(T, `/runs/${T.audit}/reports/writeup.md`)}`);
  await page.waitForURL((u) => u.pathname === `/studies/${T.study}` && u.searchParams.get("tab") === "writeup", { timeout: WAIT }).catch(() => fail("the write-up's run route does not go to the Write-up tab"));
  await veiled(page, "Show the write-up", "the write-up's run route", fail);
  await page.goto(`${T.base}${blindUrl(T, `/runs/${T.audit}/reports/report.html`)}`);
  await veiled(page, "Show the report", "the audit's report.html", fail);
  if (await page.locator("iframe").count()) fail("the audit's report.html frames the page while reviewing blind");

  await page.goto(`${T.base}${blindUrl(T, `/studies/${T.study}?tab=writeup`)}`);
  await veiled(page, "Show the write-up", "the Write-up tab", fail);
  if (writeups.length) fail(`the write-up was asked for ${writeups.length} times before \`Show the write-up\``);
  await page.getByRole("button", { name: "Show the write-up", exact: true }).click();
  await page.locator("article.writeup .writeup-row").first().waitFor({ timeout: WAIT }).catch(() => fail("`Show the write-up` does not show it"));
}

async function veiled(page, button, what, fail) {
  try {
    await page.getByText(VEIL, { exact: true }).first().waitFor({ timeout: WAIT });
    await page.getByRole("button", { name: button, exact: true }).first().waitFor({ timeout: WAIT });
    await page.getByRole("link", { name: "Continue blind review", exact: true }).first().waitFor({ timeout: WAIT });
  } catch (err) {
    fail(`${what}: no veil with \`${button}\` (${err.message.split("\n")[0]})`);
  }
  if (await page.locator("article.writeup .writeup-row").count()) fail(`${what}: the write-up renders while reviewing blind`);
}

async function imageView(page, T, cfg, fail) {
  await open(page, T, `/runs/${T.run}/reports/${T.image}`, "main img");
  const img = page.locator("main img").first();
  await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, await img.elementHandle(), { timeout: WAIT }).catch(() => fail("the image view's image does not load"));
  if (!(await page.locator("main", { hasText: /\d+ × \d+ · / }).count())) fail("the image view has no `{width} × {height} · {size}`");
  const download = page.getByRole("link", { name: "Download", exact: true }).first();
  if ((await download.getAttribute("download")) === null) fail("the image view's Download has no download attribute");
  await noSideways(page, "the image view", fail);
}

/** A Markdown file's view (the check run's notes.md, on a stack): the palette offers its raw text as Download. */
async function markdownView(page, T, cfg, fail) {
  await open(page, T, `/runs/${T.run}/reports/notes.md`, "main .report-head-doc");
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.locator("dialog.palette[open] .palette-input");
  await input.waitFor({ timeout: WAIT });
  await input.fill("Download");
  const labels = await page.locator("dialog.palette[open] .palette-list > li .palette-label").allTextContents();
  if (!labels.map((l) => l.trim()).includes("Download")) fail(`the Markdown view's palette offers no \`Download\` (${JSON.stringify(labels)})`);
  await page.keyboard.press("Escape");
}

async function frameView(page, T, cfg, fail) {
  await open(page, T, `/runs/${T.run}/reports/report.html`, "iframe.report-frame");
  const frameEl = page.locator("iframe.report-frame");
  const sandbox = await frameEl.getAttribute("sandbox");
  if (sandbox !== "allow-scripts") fail(`the frame's sandbox is ${JSON.stringify(sandbox)}`);
  if ((await frameEl.getAttribute("referrerpolicy")) !== "no-referrer") fail("the frame has no referrerpolicy no-referrer");
  if (!/, uploaded page$/.test((await frameEl.getAttribute("title")) ?? "")) fail("the frame's title");
  if (!(await page.getByText("Scripts on · no network", { exact: true }).count())) fail("the frame view has no `Scripts on · no network`");
  const inner = page.frameLocator("iframe.report-frame");
  await inner.locator("#drawn").filter({ hasText: T.drawn }).waitFor({ timeout: WAIT }).catch(() => fail("the frame's script draws no text"));
  const loaded = await inner.locator("img").first().evaluate((el) => el.complete && el.naturalWidth > 0).catch(() => false);
  if (!loaded) fail("the image inside the frame does not load");
  if (T.mode === "stack") {
    await inner.locator("#fetched").filter({ hasText: "blocked" }).waitFor({ timeout: WAIT }).catch(() => fail("the frame's fetch to cosmos was not blocked"));
  }
  const newTab = page.getByRole("link", { name: "Open in a new tab", exact: true }).first();
  const href = (await newTab.getAttribute("href")) ?? "";
  const rel = (await newTab.getAttribute("rel")) ?? "";
  if ((await newTab.getAttribute("target")) !== "_blank" || !rel.includes("noopener") || !rel.includes("noreferrer")) fail("`Open in a new tab` is not a new tab without opener and referrer");
  if (!href.startsWith(T.mode === "mock" ? "/mock/" : "/api/frames/cosf_")) fail(`\`Open in a new tab\` opens ${href.slice(0, 20)}`);
  if (T.mode === "stack" && cfg.name === "light-1280") await frameHeaders(page, T, href, fail);
  await noSideways(page, "the frame view", fail);
}

/** The frame URL opened on its own, without a cookie: the frame CSP and headers. */
async function frameHeaders(page, T, href, fail) {
  const { request } = require("playwright");
  const anon = await request.newContext();
  try {
    const r = await anon.get(`${T.base}${href}`);
    const h = r.headers();
    const token = href.split("/")[3];
    const csp =
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
      `img-src data: ${T.base}/api/frames/${token}/; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
    if (r.status() !== 200 || h["content-security-policy"] !== csp) fail(`the frame URL without a cookie: ${r.status()}, CSP ${h["content-security-policy"]}`);
    for (const [k, v] of [
      ["referrer-policy", "no-referrer"],
      ["cache-control", "private, no-store"],
      ["x-frame-options", "SAMEORIGIN"],
      ["x-robots-tag", "noindex"],
    ]) {
      if (h[k] !== v) fail(`the frame URL's ${k} is ${h[k]}`);
    }
  } finally {
    await anon.dispose();
  }
}

/** On a stack, the project's scripts switch: off, the frame and the files endpoint run no script. */
async function scriptsOff(page, T, cfg, fail) {
  const was = await setScripts(T, false);
  try {
    await open(page, T, `/runs/${T.run}/reports/report.html`, "iframe.report-frame");
    const sandbox = await page.locator("iframe.report-frame").getAttribute("sandbox");
    if (sandbox !== "") fail(`with scripts off the frame's sandbox is ${JSON.stringify(sandbox)}`);
    if (!(await page.getByText("Scripts off in this project", { exact: true }).count())) fail("no `Scripts off in this project`");
    const inner = page.frameLocator("iframe.report-frame");
    await inner.locator("noscript, #noscript").first().waitFor({ state: "attached", timeout: WAIT });
    const drawn = await inner.locator("#drawn").textContent().catch(() => "");
    if (T.drawn.test(drawn ?? "")) fail("with scripts off the frame's script still runs");
    const visible = await inner.locator("body").innerText().catch(() => "");
    if (!visible.includes("no script")) fail("with scripts off the page's <noscript> does not show");
    const r = await page.context().request.get(`${T.base}/api/runs/${T.run}/files/report.html`);
    if ((r.headers()["content-security-policy"] ?? "").includes("allow-scripts")) fail("with scripts off the files endpoint still allows scripts");
  } finally {
    await setScripts(T, was);
  }
}

async function setScripts(T, on) {
  const url = `${T.base}/api/projects/${encodeURIComponent(T.project)}`;
  const before = (await (await T.admin.request.get(url)).json()).settings.reports?.scripts ?? true;
  const r = await T.admin.request.patch(url, { data: { settings: { reports: { scripts: on } } }, headers: { Origin: T.base } });
  if (!r.ok()) throw new Error(`PATCH reports.scripts -> ${r.status()}`);
  return before;
}

async function pageView(page, T, cfg, fail) {
  await open(page, T, `/pages/${T.runPage}`, "article.writeup");
  if (!(await page.locator("main h1").count())) fail("a page has no title");
  await noSideways(page, "a page", fail);
}

/** At 1280: the editor's preview, `Discard changes` on Cancel with text, and ⌘Enter (Ctrl+Enter) publishing. */
async function editor(page, T, cfg, fail) {
  await open(page, T, `/pages/new?run=${T.run}`, ".page-editor");
  const title = `Reports check ${cfg.name}`;
  await page.getByLabel("Title", { exact: true }).fill(title);
  const text = page.getByLabel("Text (Markdown)", { exact: true });
  await text.fill("## Seen in the frame\n\nThe frame drew its text and kept its images.");
  await page.locator(".page-editor-preview", { hasText: "The frame drew its text" }).waitFor({ timeout: WAIT }).catch(() => fail("the editor's preview does not follow the text"));
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const dialog = page.getByRole("dialog");
  try {
    await dialog.getByText("Discard changes", { exact: true }).waitFor({ timeout: WAIT });
    await dialog.getByRole("button", { name: "Discard", exact: true }).waitFor({ timeout: WAIT });
    await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
    await dialog.waitFor({ state: "detached", timeout: WAIT });
  } catch (err) {
    fail(`Cancel with text does not ask \`Discard changes\` (${err.message.split("\n")[0]})`);
  }
  if ((await text.inputValue()) === "") fail("`Keep editing` lost the text");
  await noSideways(page, "the page editor", fail);
  await text.focus();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
  await page.waitForURL(/\/pages\/\d+$/, { timeout: WAIT }).catch(() => fail("⌘Enter does not publish the page"));
  await page.locator("main h1", { hasText: title }).waitFor({ timeout: WAIT }).catch(() => fail("the published page does not show its title"));
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  if (T.mode === "stack" && id) await T.admin.request.delete(`${T.base}/api/pages/${id}`, { headers: { Origin: T.base } });
}

/** A report path that tries to leave the run names nothing: the app's not-found page, and a 404 from the API. */
async function traversal(page, T, cfg, fail) {
  await page.goto(`${T.base}/runs/${T.run}/reports/..%2F..%2Fmanifest.json`);
  await page.locator("main .empty-title, main h1").first().waitFor({ timeout: WAIT });
  if (await page.locator("iframe, article.writeup, main img").count()) fail("a report path with ..%2F shows a report");
  if (T.mode === "stack") {
    for (const p of ["..%2Fmanifest.json", "figures%2F..%2F..%2Fx", "%2Fetc%2Fpasswd"]) {
      const r = await page.context().request.get(`${T.base}/api/runs/${T.run}/reports/${p}`);
      if (r.status() !== 404) fail(`GET /api/runs/{slug}/reports/${p} -> ${r.status()}`);
    }
  }
}

/** A run link's app opens its report views read-only. */
async function shared(page, T, cfg, fail) {
  if (!T.sharedRun) return;
  await open(page, T, `${T.sharedRun}/runs/${T.run}/reports/report.html`, "iframe.report-frame");
  if (await page.locator("textarea, .writeup-control").count()) fail("a shared report view offers a comment");
  await noSideways(page, "a shared report view", fail);
}

/** On a stack, at 1280: what an experiment run's share link reaches of the study. */
async function experimentLink(page, T, cfg, fail) {
  const req = T.admin.request;
  const make = async (data) => {
    const r = await req.post(`${T.base}/api/share-links`, { data: { ...data, note: "reports check" }, headers: { Origin: T.base } });
    if (r.status() !== 201) throw new Error(`POST /api/share-links -> ${r.status()}`);
    return r.json();
  };
  const revoke = (link) => req.delete(`${T.base}/api/share-links/${link.id}`, { headers: { Origin: T.base } });
  // sharing is off by default: turned on for this step and left as it was found
  const project = `${T.base}/api/projects/${encodeURIComponent(T.project)}`;
  const sharing = (await (await req.get(project)).json()).settings.sharing ?? { enabled: false, max_days: 30 };
  const share = (value) => req.patch(project, { data: { settings: { sharing: value } }, headers: { Origin: T.base } });
  if (!(await share({ ...sharing, enabled: true })).ok()) throw new Error("PATCH sharing failed");
  try {
    await sharedStudy(page, T, fail, make, revoke);
  } finally {
    await share(sharing);
  }
}

async function sharedStudy(page, T, fail, make, revoke) {
  const run = await make({ target_type: "run", target_id: T.exp, include_files: true, include_comments: true });
  const sample = await make({ target_type: "sample", target_id: String(T.expSample), include_files: true });
  const { request } = require("playwright");
  const anon = await request.newContext();
  try {
    const s = `${T.base}/api/shared/${run.token}`;
    const status = async (url) => (await anon.get(url)).status();
    if ((await status(`${s}/studies/${T.study}/writeup`)) !== 200) fail("an experiment run's link does not read the write-up");
    if ((await status(`${s}/runs/${T.audit}/files/${T.auditLog}`)) !== 404) fail("an experiment run's link reads the audit run's log");
    if ((await status(`${s}/runs/${T.audit}/reports/study/claims.json`)) !== 404) fail("an experiment run's link reads the audit's claims.json");
    if ((await status(`${s}/runs/${T.audit}/reports/..%2Fmanifest.json`)) !== 404) fail("an experiment run's link leaves the audit's reports");
    if ((await status(`${T.base}/api/shared/${sample.token}/studies/${T.study}/writeup`)) !== 404) fail("a sample link reads the write-up");
    await open(page, T, `/s/${run.token}/studies/${T.study}?tab=writeup`, "article.writeup .writeup-row");
    if (await page.getByText(VEIL, { exact: true }).count()) fail("a share link is veiled");
  } finally {
    await anon.dispose();
    await revoke(run);
    await revoke(sample);
  }
}

// ------------------------------------------------------------------ a stack's targets

async function login(context, base, query) {
  const r = await context.request.get(`${base}/auth/dev-login?${new URLSearchParams(query)}`);
  if (!r.ok()) throw new Error(`dev-login ${query.login} -> ${r.status()}`);
}

async function json(context, url) {
  const r = await context.request.get(url);
  if (!r.ok()) throw new Error(`${url.replace(/\/s\/css_[^/]+/, "/s/css_…")} -> ${r.status()}`);
  return r.json();
}

/** The report HTML the stack check uploads: its script draws text and tries cosmos's API (the CSP blocks it). */
const CHECK_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>reports check</title></head><body>
<h1>reports check</h1><p id="drawn">Drawn without scripts.</p><p id="fetched"></p>
<img src="figures/a.png" alt="a figure" width="320" height="200">
<noscript><p>no script</p></noscript>
<script>
document.getElementById("drawn").textContent = "Drawn by its script";
fetch("/api/me").then(function () { document.getElementById("fetched").textContent = "reached"; },
  function () { document.getElementById("fetched").textContent = "blocked"; });
</script></body></html>
`;

async function uploadCheckRun(context, base, project) {
  const found = (await json(context, `${base}/api/runs?q=${encodeURIComponent(CHECK_RUN)}&project=${encodeURIComponent(project)}&status=ready&limit=5`)).items.find((r) => r.name === CHECK_RUN);
  if (found) return found.slug;
  const png = fs.readFileSync(path.join(REPO, "tests", "fixtures", "l2-audit", "audit", "figures", "V1-vs-C0-probe.png"));
  const files = {
    "figures/a.png": png,
    "notes.md": Buffer.from("# Reports check\n\nThe figure:\n\n![a figure](figures/a.png)\n"),
    "report.html": Buffer.from(CHECK_HTML),
  };
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const headers = { Origin: base };
  const entries = Object.entries(files).map(([p, b]) => ({ path: p, sha256: sha(b), size: b.length }));
  const r = await context.request.post(`${base}/api/uploads`, { data: { manifest: { name: CHECK_RUN, project, source: "browser-check" }, files: entries }, headers });
  if (!r.ok()) throw new Error(`POST /api/uploads -> ${r.status()}`);
  const { run_slug: slug, missing } = await r.json();
  for (const b of Object.values(files)) {
    if (missing.includes(sha(b))) await context.request.put(`${base}/api/uploads/${slug}/blobs/${sha(b)}`, { data: b, headers });
  }
  const done = await context.request.post(`${base}/api/uploads/${slug}/finish`, { headers });
  if (!done.ok()) throw new Error(`finish -> ${done.status()}`);
  for (let i = 0; i < 120; i += 1) {
    const run = await json(context, `${base}/api/runs/${slug}`);
    if (run.status === "ready") return slug;
    if (run.status === "failed") throw new Error(`the reports check run failed: ${run.error}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("the reports check run did not become ready");
}

async function ensurePage(context, base, target, title, body) {
  const shelf = await json(context, `${base}/api/${target.run ? "runs" : "studies"}/${target.run ?? target.study}/reports`);
  const have = shelf.items.find((i) => i.kind === "page" && i.title === title);
  if (have) return have.page_id;
  const r = await context.request.post(`${base}/api/pages`, { data: { ...target, title, body }, headers: { Origin: base } });
  if (r.status() !== 201) throw new Error(`POST /api/pages -> ${r.status()}`);
  return (await r.json()).id;
}

/** The stack's targets and the signed-in contexts the checks use (kept for the process). */
let stack = null;
async function stackTargets(browser, base) {
  if (stack) return stack;
  const admin = await browser.newContext();
  await login(admin, base, { login: "reports-admin", role: "admin" });
  let project = null;
  let study = null;
  for (const p of (await json(admin, `${base}/api/projects`)).items ?? []) {
    study = (await json(admin, `${base}/api/projects/${encodeURIComponent(p.slug)}/studies`)).items.find((s) => s.name === "mfa-fixture-audit");
    if (study) {
      project = p.slug;
      break;
    }
  }
  if (!study || !study.audit) throw new Error("upload the l2-audit fixture first (scripts/smoke_stack.py does)");
  const detail = await json(admin, `${base}/api/studies/${study.slug}`);
  const exp = detail.experiments.find((e) => e.run).run.slug;
  const audit = typeof study.audit === "string" ? study.audit : study.audit.slug;
  const auditRun = await json(admin, `${base}/api/runs/${audit}`);
  const expRun = await json(admin, `${base}/api/runs/${exp}`);
  const reader = { login: "reports-reader", role: "uploader", project };
  const state = await browser.newContext();
  await login(state, base, reader);
  const revealed = await state.request.post(`${base}/api/studies/${study.slug}/reveal`, { headers: { Origin: base } });
  if (!revealed.ok()) throw new Error(`POST reveal -> ${revealed.status()}`);
  const run = await uploadCheckRun(state, base, project);
  const runPage = await ensurePage(state, base, { run }, "Reports check page", "## What the frame shows\n\nIts script draws text; its images load.");
  await ensurePage(state, base, { study: study.slug }, "Reports check study page", "Carol reads the channel first.");
  const doc = await json(state, `${base}/api/studies/${study.slug}/writeup`);
  const checks = doc.blocks.flatMap((b) => b.checks);
  const refKind = (key) => doc.refs[key]?.kind;
  const body = doc.blocks.find((b) => b.part === "body" && b.kind === "paragraph");
  if (body && !doc.blocks.some((b) => b.threads.total > 0)) {
    await state.request.post(`${base}/api/comments`, { data: { target_type: "block", target_id: `${doc.key}#${body.id}`, body: "Is this the run with the rollback?" }, headers: { Origin: base } });
  }
  stack = {
    mode: "stack",
    base,
    project,
    study: study.slug,
    audit,
    auditLog: auditRun.files.find((f) => f.kind === "eval").path,
    exp,
    expSample: expRun.samples[0].id,
    run,
    image: "figures/a.png",
    runPage,
    reader,
    admin,
    state,
    sharedRun: null,
    drawn: /^Drawn by its script/,
    expect: {
      found: checks.some((c) => c.kind === "quote" && c.status === "found"),
      missing: checks.some((c) => c.kind === "quote" && c.status === "missing"),
      post: doc.blocks.some((b) => b.part === "body" && b.unfurl && ["post", "message"].includes(refKind(b.unfurl))),
      call: doc.blocks.some((b) => b.part === "body" && b.spans.some((s) => s.kind === "ref" && refKind(s.ref) === "call")),
      same: checks.some((c) => c.kind === "number" && c.status === "same"),
      differs: checks.some((c) => c.kind === "number" && c.status === "differs"),
      thread: true,
    },
  };
  return stack;
}

// ------------------------------------------------------------------ one configuration

async function contrastOf(page, T, cfg, label, report) {
  const { audit } = require("./contrast.cjs");
  report.add(label, await audit(page));
}

/**
 * Runs every check of this module at `cfg`'s width and theme. `T` is MOCK (with its base) or a stack's targets.
 * Returns the problems found, each naming the configuration.
 */
async function runConfig(browser, T, cfg, out) {
  const { name, ...options } = cfg;
  const problems = [];
  const wide = cfg.viewport.width >= 1000;
  let step = "";
  const fail = (msg) => problems.push(`reports.cjs@${name}: ${step}: ${msg}`);
  const report = T.mode === "stack" ? new (require("./contrast.cjs").Report)(name, require("./contrast.cjs").gate()) : null;

  const reader = await checkContext(browser, options);
  const blind = await checkContext(browser, options);
  try {
    if (T.mode === "stack") {
      await login(reader, T.base, T.reader);
      await login(blind, T.base, { login: `reports-blind-${crypto.randomBytes(4).toString("hex")}`, role: "viewer", project: T.project });
    }
    const page = await reader.newPage();
    page.on("pageerror", (err) => fail(`page error: ${err.message}`));
    const steps = [
      ["shelves", shelves],
      ["write-up", writeup],
      ...(wide ? [["keyboard", keyboard]] : []),
      ["image view", imageView],
      ...(T.mode === "stack" ? [["Markdown view", markdownView]] : []),
      ["frame view", frameView],
      ...(T.mode === "stack" && wide ? [["scripts off", scriptsOff]] : []),
      ["page", pageView],
      ...(wide ? [["page editor", editor]] : []),
      ["path traversal", traversal],
      ["shared", shared],
      ...(T.mode === "stack" && cfg.name === "light-1280" ? [["experiment run's link", experimentLink]] : []),
    ];
    for (const [label, check] of steps) {
      step = label;
      try {
        await check(page, T, cfg, fail);
      } catch (err) {
        fail(err.message.split("\n")[0]);
        await page.screenshot({ path: path.join(out, `reports-failure-${label.replace(/\W+/g, "-")}-${name}.png`) }).catch(() => {});
      }
    }
    for (const [label, url, selector] of [
      ["writeup", `/studies/${T.study}?tab=writeup`, ".writeup-row"],
      ["report-image", `/runs/${T.run}/reports/${T.image}`, "main img"],
      ["report-frame", `/runs/${T.run}/reports/report.html`, "iframe.report-frame"],
      ["page", `/pages/${T.runPage}`, "article.writeup"],
      ["page-editor", `/pages/new?run=${T.run}`, ".page-editor"],
    ]) {
      step = `screenshot ${label}`;
      try {
        await open(page, T, url, selector);
        await page.screenshot({ animations: "disabled", path: path.join(out, `reports-${label}-${name}.png`), fullPage: true });
        if (report) await contrastOf(page, T, cfg, label, report);
      } catch (err) {
        fail(err.message.split("\n")[0]);
      }
    }
    if (report) {
      for (const p of report.problems()) problems.push(`reports.cjs@${name}: contrast: ${p}`);
    }

    step = "veil";
    const before = await blind.newPage();
    before.on("pageerror", (err) => fail(`page error: ${err.message}`));
    const writeups = [];
    before.on("request", (req) => /\/api\/studies\/[^/]+\/writeup(\?|$)/.test(req.url()) && writeups.push(req.url()));
    try {
      await veil(before, T, cfg, fail, writeups);
      // the last step pressed `Show the write-up`: only then may the write-up be asked for, once
      if (writeups.length > 1) fail(`the write-up was asked for ${writeups.length} times`);
      await before.screenshot({ animations: "disabled", path: path.join(out, `reports-veil-shown-${name}.png`) });
    } catch (err) {
      fail(err.message.split("\n")[0]);
      await before.screenshot({ path: path.join(out, `reports-failure-veil-${name}.png`) }).catch(() => {});
    }
  } finally {
    await reader.close();
    await blind.close();
  }
  return problems;
}

/** browser_check.cjs's hook: once per configuration, against its stack (its own contexts, not `page`'s). */
async function run(page, cfg, ctx) {
  const T = await stackTargets(page.context().browser(), ctx.base);
  const found = await runConfig(page.context().browser(), T, cfg, ctx.out);
  ctx.problems.push(...found);
  console.log(`reports@${cfg.name}: ${found.length} problem(s)`);
}

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const out = path.resolve(arg("out", "reports-check"));
  fs.mkdirSync(out, { recursive: true });
  const names = (arg("configs") || CONFIGS.map((c) => c.name).join(",")).split(",");
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  let server = null;
  let T;
  try {
    const url = arg("url");
    if (url) {
      T = await stackTargets(browser, url.replace(/\/$/, ""));
    } else {
      const dist = mockDist(arg("dist"));
      if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR, or --url URL for a stack");
      server = await serve(dist);
      T = { ...MOCK, base: `http://127.0.0.1:${server.address().port}` };
    }
    let problems = 0;
    for (const cfg of CONFIGS.filter((c) => names.includes(c.name))) {
      const found = await runConfig(browser, T, cfg, out);
      problems += found.length;
      console.log(`reports@${cfg.name}: ${found.length} problem(s)`);
      for (const p of found) console.log(`  PROBLEM ${p.replace(/css_[a-z0-9]{8}_[a-z0-9]{32}/g, "css_…").replace(/cosf_[A-Za-z0-9_.-]+/g, "cosf_…")}`);
    }
    console.log(`screenshots in ${out}`);
    return problems ? 1 : 0;
  } finally {
    if (stack) {
      await stack.admin.close();
      await stack.state.close();
    }
    await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  }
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
