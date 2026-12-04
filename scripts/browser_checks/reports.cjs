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
  project: "evals-lab",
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
  if (!(await page.getByText("Interactive: its scripts run, with no network access", { exact: true }).count())) fail("the frame view has no `Interactive: its scripts run, with no network access`");
  const inner = page.frameLocator("iframe.report-frame");
  await inner.locator("#drawn").filter({ hasText: T.drawn }).waitFor({ timeout: WAIT }).catch(() => fail("the frame's script draws no text"));
  const loaded = await inner.locator("img").first().evaluate((el) => el.complete && el.naturalWidth > 0).catch(() => false);
  if (!loaded) fail("the image inside the frame does not load");
  if (T.mode === "stack") {
    await inner.locator("#fetched").filter({ hasText: "blocked" }).waitFor({ timeout: WAIT }).catch(() => fail("the frame's fetch to cosmos was not blocked"));
  }
  // the page taking the frame elsewhere (here: loading itself again) shows the bar with Reload, which loads it again
  if (await page.locator(".report-frame-away").count()) fail("the frame shows `This report left its page` before it went anywhere");
  await inner.locator("body").evaluate((body) => body.ownerDocument.defaultView.location.reload()).catch(() => undefined);
  const away = page.locator(".report-frame-away");
  await away.waitFor({ timeout: WAIT }).catch(() => fail("a second load of the frame shows no `This report left its page`"));
  if (await away.count()) {
    await away.getByRole("button", { name: "Reload the report", exact: true }).click();
    await away.waitFor({ state: "detached", timeout: WAIT }).catch(() => fail("`Reload the report` leaves the bar"));
    await inner.locator("#drawn").filter({ hasText: T.drawn }).waitFor({ timeout: WAIT }).catch(() => fail("`Reload the report` does not load the page again"));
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

// ------------------------------------------------------------------ the comforts (RULINGS, seventh round)
// The reports rail's width (spec 16 §2.2), the evidence peek (§2.3), reading mode and the outline, on the mock's
// own documents: their headings, numbers and chips are the mock's, so these steps run on the mock build only.

const WIDE_SIDEBAR = JSON.stringify({ reading: "wide", other: "wide" });
const RAIL_HANDLE = ".writeup-rail > .column-handle";
const TRIGGERS = "a.num-link, a.cite-chip";
const writeupUrl = (T) => `/studies/${T.study}?tab=writeup`;

/** Runs `fn(page)` in a context of its own: the configuration's theme at `width` × `height`, `init(arg)` before
 * every page; a page error fails the step. */
async function aside(page, cfg, fail, { width, height, init, arg, ...options }, fn) {
  const { name, viewport, ...base } = cfg;
  const context = await checkContext(page.context().browser(), { ...base, viewport: { width: width ?? viewport.width, height: height ?? viewport.height }, ...options });
  try {
    if (init) await context.addInitScript(init, arg);
    const p = await context.newPage();
    p.on("pageerror", (err) => fail(`page error: ${err.message}`));
    return await fn(p);
  } finally {
    await context.close();
  }
}

const storeInit = (pairs) => {
  try {
    for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, v);
  } catch (e) {
    // no storage here
  }
};

const widthOf = (p, sel) => p.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? Math.round(el.getBoundingClientRect().width) : null;
}, sel);

const handleOf = (p, sel) => p.evaluate((s) => {
  const h = document.querySelector(s);
  if (!h) return null;
  const n = (k) => Number(h.getAttribute(k));
  return { role: h.getAttribute("role"), label: h.getAttribute("aria-label"), now: n("aria-valuenow"), min: n("aria-valuemin"), max: n("aria-valuemax"), shown: getComputedStyle(h).display !== "none" && h.getBoundingClientRect().width > 0 };
}, sel);

const handleShown = (p) => p.evaluate(() => [...document.querySelectorAll(".column-handle")].some((h) => getComputedStyle(h).display !== "none" && h.getBoundingClientRect().width > 0));

/** A pointer drag of `dx` px on the handle `sel`, in steps; the pointer is let go over `y` (default its middle). */
async function dragHandle(p, sel, dx, y) {
  const b = await p.locator(sel).boundingBox();
  const x = b.x + b.width / 2;
  const at = y ?? b.y + Math.min(b.height / 2, 300);
  await p.mouse.move(x, at);
  await p.mouse.down();
  await p.mouse.move(x + dx, at, { steps: 12 });
  await p.mouse.up();
}

/** At 1280 and 1440 with the wide sidebar, the Write-up tab's reports rail: 340 by default with each margin note
 * beside its block, a drag, the keys' limits, and the report view's rail across its frame. */
async function railWidth(page, T, cfg, fail) {
  for (const width of [1280, 1440]) {
    await aside(page, cfg, fail, { width, init: storeInit, arg: { "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
      const at = `the Write-up tab at ${width}`;
      await open(p, T, writeupUrl(T), RAIL_HANDLE);
      const h = await handleOf(p, RAIL_HANDLE);
      const rail = await widthOf(p, ".writeup-rail");
      if (h.role !== "separator" || h.label !== "Reports width") fail(`${at}: the rail's handle is ${h.role} ${JSON.stringify(h.label)}, not the separator \`Reports width\``);
      if (rail !== 340 || h.now !== 340) fail(`${at}: the reports rail opens ${rail} wide (valuenow ${h.now}), not 340`);
      const beside = await p.evaluate(() => {
        const row = document.querySelector(".writeup-row.has-notes");
        const m = row?.querySelector(".writeup-margin")?.getBoundingClientRect();
        const b = row?.querySelector(".writeup-block")?.getBoundingClientRect();
        return m && b ? { top: Math.abs(m.top - b.top), gap: m.left - b.right } : null;
      });
      if (!beside || beside.top > 2 || beside.gap <= 0) fail(`${at}: the first margin note is not beside its block (${JSON.stringify(beside)})`);
      await dragHandle(p, RAIL_HANDLE, -100);
      if ((await widthOf(p, ".writeup-rail")) !== 440) fail(`${at}: a 100px drag to the left leaves the rail ${await widthOf(p, ".writeup-rail")} wide, not 440`);
      const after = await p.evaluate(() => ({ resizing: document.documentElement.hasAttribute("data-resizing"), selected: getSelection().toString() }));
      if (after.resizing || after.selected) fail(`${at}: after the drag :root keeps data-resizing (${after.resizing}) or text is selected (${JSON.stringify(after.selected.slice(0, 30))})`);
      await p.locator(RAIL_HANDLE).focus();
      await p.keyboard.press("End");
      const end = await handleOf(p, RAIL_HANDLE);
      const main = await widthOf(p, ".writeup-main");
      const want = width === 1280 ? 510 : 560;
      if (end.max !== want || (await widthOf(p, ".writeup-rail")) !== want || main < 480) fail(`${at}: End gives the rail ${await widthOf(p, ".writeup-rail")} (valuemax ${end.max}, want ${want}) and the article ${main} (at least 480)`);
      await p.keyboard.press("Enter");
      if ((await widthOf(p, ".writeup-rail")) !== 340) fail(`${at}: Enter does not put the rail back to 340`);
    });
  }

  // the report view: a drag from the rail across the frame resizes to the end, and both homes share one width
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
    await open(p, T, `/runs/${T.run}/reports/report.html`, ".report-rail > .column-handle");
    const F = ".report-rail > .column-handle";
    const h = await handleOf(p, F);
    const before = await widthOf(p, ".report-rail");
    const hb = await p.locator(F).boundingBox();
    const fb = await p.locator("iframe.report-frame").boundingBox();
    const dx = -(h.max - before + 40);
    await p.mouse.move(hb.x + hb.width / 2, hb.y + 300);
    await p.mouse.down();
    await p.mouse.move(hb.x + hb.width / 2 + dx, hb.y + 300, { steps: 16 });
    const over = hb.x + dx > fb.x && hb.x + dx < fb.x + fb.width;
    await p.mouse.up();
    const got = await widthOf(p, ".report-rail");
    if (!over || got !== h.max) fail(`the report view: a drag across the frame${over ? "" : " (the pointer missed the frame)"} leaves the rail ${got}, not its widest ${h.max}`);
    const after = await p.evaluate(() => ({ resizing: document.documentElement.hasAttribute("data-resizing"), selected: getSelection().toString() }));
    if (after.resizing || after.selected) fail("the report view: after the drag :root keeps data-resizing or text is selected");
    await open(p, T, writeupUrl(T), RAIL_HANDLE);
    const shared = await widthOf(p, ".writeup-rail");
    if (shared !== Math.min(got, (await handleOf(p, RAIL_HANDLE)).max)) fail(`the Write-up tab's rail is ${shared} after the report view's was set to ${got}: the two homes do not share one width`);
    await p.locator(RAIL_HANDLE).focus();
    await p.keyboard.press("Enter");
  });

  // at 1000 no handle; at 1100 a stored width leaves the Write-up tab at --w-reading
  for (const width of [1000, 1100]) {
    await aside(page, cfg, fail, { width, init: storeInit, arg: { "cosmos.column.reports": "520" } }, async (p) => {
      await open(p, T, writeupUrl(T), ".writeup-row");
      if (await handleShown(p)) fail(`the Write-up tab at ${width} shows a column handle`);
      const panel = await widthOf(p, ".study-panel-writeup");
      if (panel === null || panel > 960) fail(`the Write-up tab at ${width} with a stored rail width is ${panel} wide, more than 960`);
    });
  }

  // the panel stored open: no rail while the write-up loads, and the outline folds above the text
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.study": "open" } }, async (p) => {
    let drawn = false;
    await p.exposeFunction("__railDrawn", () => (drawn = true));
    await p.addInitScript(() => {
      new MutationObserver(() => document.querySelector(".report-rail") && window.__railDrawn?.()).observe(document, { childList: true, subtree: true });
    });
    await open(p, T, writeupUrl(T), ".writeup-row");
    if (!(await p.locator("aside.side-panel").count())) fail("the Write-up tab with the panel stored open shows no side panel");
    if (drawn) fail("the Write-up tab draws its rail while the side panel is open");
    if (await p.locator(".report-rail .doc-outline").count()) fail("with the side panel open the rail's outline is drawn");
    if (!(await p.locator(".doc-outline-fold").count())) fail("with the side panel open the outline's fold does not show");
  });

  // the report view's rail: its body holds still above 1100px, the handle runs the height of the window
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
    await open(p, T, `/runs/${T.run}/reports/notes.md`, ".report-rail > .column-handle");
    await p.evaluate(() => window.scrollTo(0, 900));
    await p.waitForFunction(() => window.scrollY > 0, null, { timeout: WAIT });
    const r = await p.evaluate(() => {
      const rail = document.querySelector(".report-rail").getBoundingClientRect();
      const h = document.querySelector(".report-rail > .column-handle").getBoundingClientRect();
      const body = document.querySelector(".report-rail-body");
      return { y: scrollY, top: h.top, bottom: h.bottom, left: h.left, railLeft: rail.left, hw: h.width, vh: innerHeight, bodyTop: Math.round(body.getBoundingClientRect().top), first: body.firstElementChild?.matches("nav.doc-outline") && !!body.querySelector(":scope > nav.doc-outline ~ .reports-shelf") };
    });
    if (r.top > 0 || r.bottom < r.vh || Math.abs(r.left + r.hw / 2 - r.railLeft) > r.hw) fail(`notes.md scrolled ${r.y}px: the rail's handle spans ${Math.round(r.top)}..${Math.round(r.bottom)} at ${Math.round(r.left)}, not the window's height at the rail's edge ${Math.round(r.railLeft)}`);
    if (r.bodyTop !== 16) fail(`notes.md scrolled ${r.y}px: the rail's body is at ${r.bodyTop}px, not held at 16px`);
    if (!r.first) fail("notes.md: the rail's body does not hold the outline first, before the shelf");
  });
  await aside(page, cfg, fail, { width: 1100 }, async (p) => {
    await open(p, T, `/runs/${T.run}/reports/notes.md`, ".report-rail-body");
    const s = await p.evaluate(() => {
      const cs = getComputedStyle(document.querySelector(".report-rail-body"));
      return `${cs.position} ${cs.maxHeight}`;
    });
    if (s !== "static none") fail(`notes.md at 1100: the rail's body is ${s}, not static with no max-height`);
  });
}

/** Records, in the page, when the pointer entered a trigger and when each card appeared (performance.now). */
const PEEK_WATCH = () => {
  window.__entered = null;
  window.__cards = [];
  addEventListener("pointerover", (e) => {
    if (e.target instanceof Element && e.target.closest("a.num-link, a.cite-chip")) window.__entered = e.timeStamp;
  }, true);
  let last = null;
  new MutationObserver(() => {
    const card = document.querySelector(".peek");
    if (card && card !== last) window.__cards.push(performance.now());
    last = card;
  }).observe(document, { childList: true, subtree: true });
};

async function hoverCentre(p, loc) {
  const b = await loc.boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
}

const peekCount = (p) => p.locator(".peek").count();
const peekGone = (p) => p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: WAIT });
const peekShown = (p) => p.waitForSelector(".peek", { timeout: WAIT });

/** The card now: its id, role, label, text, what in it takes focus, its box, and the trigger it describes. */
const cardNow = (p) => p.evaluate(() => {
  const cards = document.querySelectorAll(".peek");
  const c = cards[0];
  if (!c) return { count: 0 };
  const owner = document.querySelector(`[aria-describedby="${CSS.escape(c.id)}"]`);
  const r = c.getBoundingClientRect();
  return { count: cards.length, id: c.id, role: c.getAttribute("role"), label: c.getAttribute("aria-label"), text: c.textContent, focusable: c.querySelectorAll("a, button, input, select, textarea, [tabindex]").length, owner: owner?.getAttribute("href") ?? null, title: owner ? owner.getAttribute("title") : "none", box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, vw: document.documentElement.clientWidth, vh: innerHeight };
});

/** Tabs from the top of the write-up's article until a trigger matching `sel` has the focus. */
async function tabTo(p, sel) {
  for (let i = 0; i < 300; i += 1) {
    if (await p.evaluate((s) => document.activeElement?.matches(s) ?? false, sel)) return true;
    await p.keyboard.press("Tab");
  }
  return false;
}

/** At 1280: the evidence peek on the write-up's numbers and chips, by pointer and by keyboard. */
async function peeks(page, T, cfg, fail) {
  await aside(page, cfg, fail, { init: PEEK_WATCH }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup a.num-link");
    const nums = p.locator(".writeup a.num-link");
    await nums.first().scrollIntoViewIfNeeded();
    await p.mouse.move(1, 1);

    // hover intent: nothing before the 400ms, then one card that describes its number and holds no control
    await hoverCentre(p, nums.first());
    await peekShown(p);
    const after = await p.evaluate(() => window.__cards.at(-1) - window.__entered);
    if (after < 390) fail(`the write-up: a number's card shows ${Math.round(after)}ms after the pointer came, before the hover intent's 400ms`);
    let c = await cardNow(p);
    if (c.count !== 1 || c.role !== "tooltip" || c.label !== null) fail(`the write-up: a number's hover shows ${c.count} card(s), role ${c.role}, aria-label ${c.label}`);
    if (c.owner !== (await nums.first().getAttribute("href"))) fail("the write-up: the hovered number's aria-describedby does not name its card");
    if (!/Logs: /.test(c.text) || c.focusable) fail(`the write-up: a number's card ${c.focusable ? "holds a control" : "has no `Logs: ` line"}`);
    if (c.title !== null) fail("the write-up: a number with a card keeps a title");

    // the warm second open: the next number shows its card at once, one card at a time
    await hoverCentre(p, nums.nth(1));
    await p.waitForFunction((href) => document.querySelectorAll(".peek").length === 1 && document.querySelector(`[aria-describedby="${CSS.escape(document.querySelector(".peek").id)}"]`)?.getAttribute("href") === href, await nums.nth(1).getAttribute("href"), { timeout: WAIT });
    const warm = await p.evaluate(() => window.__cards.at(-1) - window.__entered);
    if (warm >= 390) fail(`the write-up: the next number's card waits ${Math.round(warm)}ms, not opened at once`);
    if ((await peekCount(p)) !== 1) fail("the write-up: two cards show at once");

    // the pointer crosses into the card and it stays; leaving the card closes it
    c = await cardNow(p);
    const tb = await nums.nth(1).boundingBox();
    await p.mouse.move(tb.x + tb.width / 2, tb.y + tb.height - 1);
    await p.mouse.move(c.box.left + Math.min(40, (c.box.right - c.box.left) / 2), (c.box.top + c.box.bottom) / 2, { steps: 8 });
    await p.waitForTimeout(400); // the card must still be there after its close grace has long passed
    if ((await peekCount(p)) !== 1) fail("the write-up: the card closes while the pointer is on it");
    await p.mouse.move(1, 1);
    await peekGone(p).catch(() => fail("the write-up: leaving the card does not close it"));

    // a wheel scroll closes a hovered card
    const chip = p.locator(".writeup a.cite-chip").first();
    await chip.scrollIntoViewIfNeeded();
    await hoverCentre(p, chip);
    await peekShown(p);
    await p.mouse.wheel(0, 120);
    await peekGone(p).catch(() => fail("the write-up: a wheel scroll leaves the card open"));
    await p.mouse.move(1, 1);

    // the call's chip: no title; its card shows the call, at most six cells, then `and {m} more`
    const call = p.locator(".writeup a.cite-chip", { hasText: /^call \d+$/ }).first();
    if (await call.count()) {
      if ((await call.getAttribute("title")) !== null) fail("the write-up: the call's chip keeps a title");
      await call.scrollIntoViewIfNeeded();
      await hoverCentre(p, call);
      await peekShown(p);
      const cells = await p.locator(".peek .unfurl-cells > li").count();
      const more = /and \d+ more/.test((await cardNow(p)).text);
      if (!cells || cells > 6 || (more && cells !== 6)) fail(`the write-up: the call's card shows ${cells} cells${more ? " and `and {m} more`" : ""}`);
      await p.mouse.move(1, 1);
      await peekGone(p);
    }

    // `?` with a card open: the shortcuts dialog, no card; one Escape closes the dialog
    await nums.first().scrollIntoViewIfNeeded();
    await hoverCentre(p, nums.first());
    await peekShown(p);
    await p.keyboard.press("?");
    await p.locator("dialog.keys-dialog[open]").waitFor({ timeout: WAIT }).catch(() => fail("the write-up: ? with a card open shows no shortcuts"));
    if (await peekCount(p)) fail("the write-up: the card stays over the shortcuts dialog");
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector("dialog.keys-dialog[open]"), null, { timeout: WAIT }).catch(() => fail("the write-up: one Escape does not close the shortcuts"));

    // a click with the card open follows the link and leaves no card
    await p.mouse.move(1, 1);
    await hoverCentre(p, nums.first());
    await peekShown(p);
    const href = await nums.first().getAttribute("href");
    await nums.first().click();
    await p.waitForURL((u) => `${u.pathname}${u.search}${u.hash}` === href, { timeout: WAIT }).catch(() => fail(`the write-up: a number clicked with its card open goes to ${p.url().replace(T.base, "")}, not ${href}`));
    if (await peekCount(p)) fail("the write-up: a card is left after following its number");
  });

  // keyboard: focus opens at once, Escape closes and keeps focus and place; a passing pointer keeps it
  await aside(page, cfg, fail, { init: PEEK_WATCH }, async (p) => {
    await open(p, T, `${writeupUrl(T)}#b-p-1`, ".writeup a.num-link");
    const hash = await p.evaluate(() => location.hash);
    if (!(await tabTo(p, ".writeup a.num-link"))) return fail("the write-up: Tab reaches no number");
    await peekShown(p).catch(() => fail("the write-up: a number focused by Tab shows no card"));
    await p.keyboard.press("Escape");
    await peekGone(p).catch(() => fail("the write-up: Escape leaves a focused number's card"));
    const s = await p.evaluate(() => ({ num: document.activeElement?.matches(".writeup a.num-link"), hash: location.hash, desc: document.activeElement?.getAttribute("aria-describedby") }));
    if (!s.num || s.hash !== hash || s.desc !== null) fail(`the write-up: after Escape the focus is ${s.num ? "" : "not "}on the number, the address ${s.hash} (was ${hash}), aria-describedby ${s.desc}`);
    await p.keyboard.press("Shift+Tab");
    await p.keyboard.press("Tab");
    await peekShown(p).catch(() => fail("the write-up: focus leaving and coming back to a number shows no card"));
    const held = (await cardNow(p)).owner;
    const other = p.locator(".writeup a.cite-chip").first();
    if (await other.isVisible()) {
      await hoverCentre(p, other);
      await p.waitForTimeout(120); // a pointer passing, shorter than the hover intent
      await p.mouse.move(1, 1);
      await p.waitForTimeout(500); // past the intent and the close grace: the focused card is still the one
      const now = await cardNow(p);
      if (now.count !== 1 || now.owner !== held) fail("the write-up: a pointer passing over a chip takes the focused number's card away");
    }
  });

  // with the side panel open and focus in it, Escape closes a hovered card and not the panel
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.study": "open" } }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup a.num-link");
    await p.locator("#side-panel-column").waitFor({ timeout: WAIT });
    await p.evaluate(() => document.querySelector("#side-panel-column :is(button, a, [tabindex='0'])")?.focus());
    const n = p.locator(".writeup a.num-link").first();
    await n.scrollIntoViewIfNeeded();
    await hoverCentre(p, n);
    await peekShown(p);
    await p.keyboard.press("Escape");
    await peekGone(p).catch(() => fail("the write-up: Escape with focus in the side panel leaves the card"));
    if (!(await p.locator("#side-panel-column").count())) fail("the write-up: Escape for a card closes the side panel too");
  });

  // a short window at 1440: a trigger below the fold, reached by Tab, keeps its card once scrolled into view
  await aside(page, cfg, fail, { width: 1440, height: 260 }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup a.num-link");
    const below = await p.evaluate(() => {
      const t = [...document.querySelectorAll(".writeup a.num-link, .writeup a.cite-chip")].find((a) => a.getBoundingClientRect().top > innerHeight);
      if (!t) return false;
      t.setAttribute("data-below", "");
      return true;
    });
    if (!below) return fail("the write-up at 1440 × 260: no number or chip below the fold");
    if (!(await tabTo(p, "[data-below]"))) return fail("the write-up at 1440 × 260: Tab does not reach the trigger below the fold");
    await peekShown(p).catch(() => {});
    await p.waitForTimeout(300); // the scroll that brought it into view has ended: the card must still be there
    const c = await cardNow(p);
    if (c.count !== 1 || c.box.top < 0 || c.box.bottom > c.vh || c.box.left < 0 || c.box.right > c.vw) fail(`the write-up at 1440 × 260: the focused trigger's card after its scroll: ${c.count} card(s) at ${JSON.stringify(c.box ?? null)}`);
  });
}

/** At 390 on touch: a tap on a chip follows it and never shows a card. */
async function peekTouch(page, T, cfg, fail) {
  await open(page, T, writeupUrl(T), ".writeup a.cite-chip");
  await page.evaluate(() => {
    window.__peekSeen = 0;
    new MutationObserver(() => document.querySelector(".peek") && (window.__peekSeen += 1)).observe(document.body, { childList: true, subtree: true });
  });
  const chip = page.locator(".writeup a.cite-chip").first();
  await chip.scrollIntoViewIfNeeded();
  const href = await chip.getAttribute("href");
  await chip.tap();
  await page.waitForURL((u) => `${u.pathname}${u.search}${u.hash}` === href, { timeout: WAIT }).catch(() => fail(`the write-up on touch: a tapped chip goes to ${page.url().replace(T.base, "")}, not ${href}`));
  if (await page.evaluate(() => window.__peekSeen ?? 0)) fail("the write-up on touch: a tap shows a card");
}

/** In blind review (the veiled write-up, then the review page) no card ever shows. */
async function peekBlind(page, T, cfg, fail) {
  await aside(page, cfg, fail, {}, async (p) => {
    for (const url of [blindUrl(T, writeupUrl(T)), `/studies/${T.study}/review`]) {
      await p.goto(`${T.base}${url}`);
      await p.waitForFunction(() => document.querySelector(".review-claim, .study-veil, .veil") && !document.querySelector(".skeleton"), null, { timeout: WAIT });
      await p.evaluate(() => {
        window.__peekSeen = 0;
        new MutationObserver(() => document.querySelector(".peek") && (window.__peekSeen += 1)).observe(document.body, { childList: true, subtree: true });
      });
      const triggers = p.locator(TRIGGERS);
      for (let i = 0; i < Math.min(await triggers.count(), 4); i += 1) {
        const t = triggers.nth(i);
        if (!(await t.isVisible())) continue;
        await t.scrollIntoViewIfNeeded();
        await hoverCentre(p, t);
        await p.waitForTimeout(600); // past the hover intent: a card would show by now
        await p.mouse.move(1, 1);
      }
      if (await p.evaluate(() => window.__peekSeen)) fail(`${url.split("?")[0]} in blind review shows a card`);
    }
  });
}

/** Whether reading mode is drawn, what it hides, the toggle, the stored flag, the panel's toggle and the focus. */
const readingNow = (p) => p.evaluate(() => {
  const shown = (sel) => [...document.querySelectorAll(sel)].some((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden");
  const t = document.querySelector(".reading-toggle");
  let stored = null;
  try {
    stored = sessionStorage.getItem("cosmos.reading-mode");
  } catch (e) {
    stored = null;
  }
  return {
    on: !!document.querySelector("div.app[data-reading-mode]"),
    nav: shown(".app-nav"),
    panel: shown(".side-panel"),
    rail: shown(".report-rail"),
    toggle: t ? t.getAttribute("aria-pressed") : null,
    active: !!t?.classList.contains("btn-active"),
    expanded: document.querySelector(".panel-toggle")?.getAttribute("aria-expanded") ?? null,
    stored,
    focus: document.activeElement?.matches("main#main") ? "main" : (document.activeElement?.tagName ?? ""),
  };
});

const readingOn = (p, on) => p.waitForFunction((want) => !!document.querySelector("div.app[data-reading-mode]") === want, on, { timeout: WAIT });

/** The first block (or the title) in view and its top. */
const firstInView = (p) => p.evaluate(() => {
  const el = [...document.querySelectorAll('main [id^="b-"]')].find((e) => e.getBoundingClientRect().bottom > 0);
  return el ? { id: el.id, top: el.getBoundingClientRect().top } : null;
});

async function blur(p) {
  await p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
}

/** At 1280: reading mode on the write-up, a Markdown report and a page, and what ends it. */
async function readingMode(page, T, cfg, fail) {
  await aside(page, cfg, fail, {}, async (p) => {
    for (const [what, url, selector, column] of [
      ["the Write-up tab", writeupUrl(T), ".writeup-row", ".page.study-page"],
      ["notes.md", `/runs/${T.run}/reports/notes.md`, ".writeup-row", ".report-main"],
      ["a page", `/pages/${T.runPage}`, "article.writeup", ".report-main"],
    ]) {
      await open(p, T, url, selector);
      await blur(p);
      // a third of the way down: room to keep the place when the wider column makes the page shorter
      await p.evaluate(() => window.scrollTo(0, Math.min(700, (document.documentElement.scrollHeight - innerHeight) / 3)));
      await p.waitForFunction(() => window.scrollY > 0, null, { timeout: WAIT });
      const box = await p.locator("article.writeup").boundingBox();
      const place = await firstInView(p);
      await p.keyboard.press("f");
      await readingOn(p, true).catch(() => fail(`${what}: f does not start reading mode`));
      const s = await readingNow(p);
      if (s.nav || s.panel || s.rail) fail(`${what} in reading mode: still shows ${[s.nav && "the sidebar", s.panel && "the panel", s.rail && "the rail"].filter(Boolean).join(", ")}`);
      if (s.toggle !== "true" || !s.active) fail(`${what} in reading mode: the toggle is aria-pressed ${s.toggle}${s.active ? "" : " without btn-active"}`);
      if (s.stored !== "on") fail(`${what} in reading mode: sessionStorage holds ${s.stored}, not on`);
      const gaps = await p.evaluate((sel) => {
        const m = document.querySelector("main#main").getBoundingClientRect();
        const c = document.querySelector(sel).getBoundingClientRect();
        return [c.left - m.left, m.right - c.right];
      }, column);
      if (Math.abs(gaps[0] - gaps[1]) > 1) fail(`${what} in reading mode: the column is not centred (gaps ${gaps.map(Math.round)})`);
      const kept = await firstInView(p);
      if (!place || !kept || kept.id !== place.id || Math.abs(kept.top - place.top) > 2) fail(`${what}: entering reading mode moves the reading place (${JSON.stringify(place)} -> ${JSON.stringify(kept)})`);
      await p.keyboard.press("f");
      await readingOn(p, false).catch(() => fail(`${what}: a second f does not end reading mode`));
      const back = await p.locator("article.writeup").boundingBox();
      if (Math.abs(back.x - box.x) > 1 || Math.abs(back.width - box.width) > 1) fail(`${what}: f twice leaves the article at ${Math.round(back.x)}+${Math.round(back.width)}, not ${Math.round(box.x)}+${Math.round(box.width)}`);
      if ((await readingNow(p)).stored !== null) fail(`${what}: sessionStorage keeps the flag after reading mode ends`);
      await p.keyboard.press("f");
      await readingOn(p, true);
      await p.keyboard.press("Escape");
      await readingOn(p, false).catch(() => fail(`${what}: Esc does not end reading mode`));
    }

    // Esc with the ⋯ menu open closes the menu and keeps the mode
    await open(p, T, `/pages/${T.runPage}`, "article.writeup");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    const more = p.locator("main summary[aria-label^='More']").first();
    if (await more.count()) {
      await more.click();
      await p.locator("main details[open] [role=menu]").first().waitFor({ timeout: WAIT });
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector("main details[open] [role=menu]"), null, { timeout: WAIT }).catch(() => fail("a page in reading mode: Esc does not close the ⋯ menu"));
      if (!(await readingNow(p)).on) fail("a page in reading mode: Esc with the ⋯ menu open ends reading mode");
    } else fail("a page: no ⋯ menu");
    // focus in what reading mode hides moves to main (Esc on the ⋯ button is the menu's: blurred first)
    await blur(p);
    await p.keyboard.press("Escape");
    await readingOn(p, false);
    await p.locator(".app-nav a").first().focus();
    await p.keyboard.press("f");
    await readingOn(p, true);
    if ((await readingNow(p)).focus !== "main") fail("a page: f with focus in the sidebar leaves the focus hidden, not on main");
    await p.keyboard.press("f");
    await readingOn(p, false);

    // the palette's row enters and, reopened, leaves; f typed in its field is text
    for (const [label, on] of [["Reading mode", true], ["Leave reading mode", false]]) {
      await p.keyboard.press("ControlOrMeta+k");
      const input = p.locator("dialog.palette[open] .palette-input");
      await input.waitFor({ timeout: WAIT });
      const row = p.locator("dialog.palette[open] .palette-list > li", { has: p.locator(".palette-label", { hasText: new RegExp(`^${label}$`) }) });
      if (!(await row.count())) {
        fail(`a page: the palette has no \`${label}\``);
        await p.keyboard.press("Escape");
        break;
      }
      await row.first().click();
      await readingOn(p, on).catch(() => fail(`a page: the palette's \`${label}\` does not ${on ? "start" : "end"} reading mode`));
    }
    await p.keyboard.press("ControlOrMeta+k");
    await p.locator("dialog.palette[open] .palette-input").waitFor({ timeout: WAIT });
    await p.keyboard.type("f");
    if ((await readingNow(p)).on) fail("a page: f typed in the palette's field starts reading mode");
    await p.keyboard.press("Escape");

    // the HTML frame at full width
    await open(p, T, `/runs/${T.run}/reports/report.html`, "iframe.report-frame");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true).catch(() => fail("the frame view: f does not start reading mode"));
    const full = await p.evaluate(() => [document.querySelector(".report-page-frame .report-main")?.getBoundingClientRect().width, document.querySelector("main#main").getBoundingClientRect().width].map(Math.round));
    if (full[0] !== full[1]) fail(`the frame view in reading mode: the report is ${full[0]} wide in a main of ${full[1]}`);
    // from one document to another (the frame to the image) the mode stays
    await p.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/runs/${T.run}/reports/${T.image}`);
    await p.locator("main img").first().waitFor({ timeout: WAIT });
    if (!(await readingNow(p)).on) fail("going from the frame view to the image view ends reading mode");
    await p.keyboard.press("f");
    await readingOn(p, false);

    // no mode where it is not offered: f does nothing and there is no toggle
    for (const [what, url, selector] of [
      ["the run page", `/runs/${T.run}`, "main h1"],
      ["the Claims tab", `/studies/${T.study}?tab=claims`, ".claims-group-title"],
      ["a sample", "/samples/101", "main .transcript-main, main h1"],
    ]) {
      await open(p, T, url, selector);
      await blur(p);
      await p.keyboard.press("f");
      const s = await readingNow(p);
      if (s.on || s.toggle !== null || s.stored !== null) fail(`${what}: f ${s.on ? "starts reading mode" : ""}${s.toggle !== null ? " (a toggle shows)" : ""}`);
      if (what === "the run page") {
        await p.keyboard.press("ControlOrMeta+k");
        await p.locator("dialog.palette[open] .palette-input").waitFor({ timeout: WAIT });
        const labels = (await p.locator("dialog.palette[open] .palette-list > li .palette-label").allTextContents()).map((l) => l.trim());
        if (labels.includes("Reading mode")) fail("the run page: the palette offers `Reading mode`");
        await p.keyboard.press("Escape");
      }
    }

    // the Write-up tab, then blind review and Back: the mode is over and forgotten
    await open(p, T, writeupUrl(T), ".writeup-row");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/studies/${T.study}/review`);
    await p.locator(".review-claim").first().waitFor({ timeout: WAIT });
    await p.goBack();
    // the review page started blind review, so the tab no longer shows the write-up: only the mode is asked here
    await p.waitForURL((u) => u.searchParams.get("tab") === "writeup", { timeout: WAIT });
    await settle(p, ".study-tabs");
    const s = await readingNow(p);
    if (s.on || s.stored !== null) fail("blind review and Back to the Write-up tab: reading mode comes back");
  });

  // the panel: hidden while reading and back with its tab and thread; its toggle, ⌘J and c end the mode
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.study": "open" } }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup-row");
    await p.locator("aside.side-panel").waitFor({ timeout: WAIT });
    await blur(p);
    await p.keyboard.press("j");
    await p.keyboard.press("c");
    await p.locator("aside.side-panel .thread-compose, aside.side-panel .block-thread").first().waitFor({ timeout: WAIT }).catch(() => fail("the Write-up tab: c with the panel open opens no thread in the panel"));
    const panelText = () => p.evaluate(() => ({ tab: document.querySelector(".side-panel [role=tab][aria-selected=true]")?.textContent ?? null, thread: new URLSearchParams(location.search).get("thread"), text: document.querySelector(".side-panel")?.innerText.split("\n").slice(0, 6).join("|") ?? null }));
    const was = await panelText();
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    let s = await readingNow(p);
    if (s.panel || s.expanded !== "false") fail(`the Write-up tab in reading mode: the panel ${s.panel ? "shows" : "is hidden"}, its toggle aria-expanded ${s.expanded}`);
    await p.keyboard.press("f");
    await readingOn(p, false);
    const now = await panelText();
    if (!was.thread || now.tab !== was.tab || now.thread !== was.thread || now.text !== was.text) fail(`the Write-up tab: after reading mode the panel shows ${JSON.stringify(now.tab)}, not its thread on ${JSON.stringify(was.tab)}`);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.locator(".panel-toggle").first().click();
    await readingOn(p, false).catch(() => fail("the Write-up tab: the panel's toggle while reading does not end reading mode"));
    if (!(await readingNow(p)).panel) fail("the Write-up tab: the panel's toggle while reading does not show the panel");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.keyboard.press("ControlOrMeta+j");
    await readingOn(p, false).catch(() => fail("the Write-up tab: ⌘J while reading does not end reading mode"));
    if (!(await readingNow(p)).panel) fail("the Write-up tab: ⌘J while reading closes the panel instead of showing it");

    // c on a selected block while reading: the thread in the panel, the mode over
    await p.locator(".panel-toggle").first().click();
    await p.waitForFunction(() => !document.querySelector("aside.side-panel:not([data-closing])"), null, { timeout: WAIT });
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.keyboard.press("j");
    await p.keyboard.press("c");
    await readingOn(p, false).catch(() => fail("the Write-up tab: c while reading does not end reading mode"));
    if (!(await readingNow(p)).panel) fail("the Write-up tab: c while reading does not open the thread in the panel");
  });

  // ?panel= ends the mode, opened fresh or added on the page; a reload of a ?panel= URL keeps it
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.page": "closed" } }, async (p) => {
    await open(p, T, `/pages/${T.runPage}`, "article.writeup");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.evaluate(() => {
      history.pushState(history.state, "", `${location.pathname}?panel=threads`);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    });
    await readingOn(p, false).catch(() => fail("a page: ?panel= added while reading does not end reading mode"));
    if (!(await readingNow(p)).panel) fail("a page: ?panel= added while reading does not show the panel");
    await p.evaluate(() => sessionStorage.setItem("cosmos.reading-mode", "on"));
    await open(p, T, `/runs/${T.run}/reports/notes.md?panel=threads`, ".writeup-row");
    let s = await readingNow(p);
    if (s.on || !s.panel || s.stored !== null) fail("a ?panel= link opened while reading keeps reading mode or shows no panel");
    await blur(p);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.reload();
    await settle(p, ".writeup-row");
    s = await readingNow(p);
    if (!s.on || s.panel) fail("a reload of a ?panel= URL while reading ends reading mode");
  });

  // a reload in reading mode with the panel stored closed: div.app carries the attribute when it first appears
  await aside(page, cfg, fail, {
    init: () => {
      try {
        sessionStorage.setItem("cosmos.reading-mode", "on");
        localStorage.setItem("cosmos.panel.study", "closed");
      } catch (e) {
        // no storage here
      }
      new MutationObserver((_, obs) => {
        const app = document.querySelector("div.app");
        if (app) {
          window.__firstApp = app.hasAttribute("data-reading-mode");
          obs.disconnect();
        }
      }).observe(document, { childList: true, subtree: true });
    },
  }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup-row");
    if ((await p.evaluate(() => window.__firstApp)) !== true) fail("the Write-up tab opened in reading mode: div.app first appears without data-reading-mode");
  });

  // a share link's report views: f hides the rail, the share banner stays
  if (T.sharedRun) {
    await aside(page, cfg, fail, {}, async (p) => {
      for (const [what, url, selector] of [
        ["the shared image view", `${T.sharedRun}/runs/${T.run}/reports/${T.image}`, "main img"],
        ["the shared frame view", `${T.sharedRun}/runs/${T.run}/reports/report.html`, "iframe.report-frame"],
      ]) {
        await open(p, T, url, selector);
        await blur(p);
        await p.keyboard.press("f");
        await p.waitForSelector("div.app.app-shared[data-reading-mode]", { timeout: WAIT }).catch(() => fail(`${what}: f does not start reading mode`));
        const s = await readingNow(p);
        if (s.rail) fail(`${what} in reading mode: the rail shows`);
        if (!(await p.locator(".shared-banner-wrap").isVisible())) fail(`${what} in reading mode: the share banner is hidden`);
        await p.keyboard.press("f");
      }
    });
  }
}

/** At 390: no toggle, and a stored flag draws nothing. */
async function readingPhone(page, T, cfg, fail) {
  await open(page, T, `/pages/${T.runPage}`, "article.writeup");
  await page.evaluate(() => sessionStorage.setItem("cosmos.reading-mode", "on"));
  await open(page, T, `/pages/${T.runPage}`, "article.writeup");
  await page.keyboard.press("f");
  const s = await readingNow(page);
  if (s.toggle !== null || s.on) fail(`a page on a phone: ${s.toggle !== null ? "a reading toggle shows" : ""}${s.on ? " reading mode is drawn" : ""}`);
  await page.evaluate(() => sessionStorage.removeItem("cosmos.reading-mode"));
}

/** The outline's entries, their marks and depths, and where a row's top is. */
const outlineNow = (p) => p.evaluate(() => {
  const links = [...document.querySelectorAll(".doc-outline a")];
  return links.map((a) => ({ text: a.textContent.trim(), id: decodeURIComponent(a.getAttribute("href").slice(3)), depth: Number(a.dataset.depth), current: a.getAttribute("aria-current") }));
});
const marked = (entries) => entries.filter((e) => e.current === "location").map((e) => e.id);

/** At 1280: the outline first in the rail, its mark along the reading line, and choosing an entry. */
async function outline(page, T, cfg, fail) {
  await aside(page, cfg, fail, {}, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup-row");
    const first = await p.evaluate(() => {
      const body = document.querySelector(".report-rail .report-rail-body");
      return body?.firstElementChild?.matches("nav.doc-outline") && !!body.querySelector(":scope > nav.doc-outline ~ .reports-shelf");
    });
    if (!first) fail("the Write-up tab: the rail's body does not start with the outline, before the shelf");
    let entries = await outlineNow(p);
    const headings = await p.evaluate((ids) => ids.map((id) => document.getElementById(`b-${id}`)?.querySelector("h1, h2, h3, h4, h5, h6")?.textContent.replace(/\s+/g, " ").trim() ?? null), entries.map((e) => e.id));
    const want = ["What the probes found", "Who wrote it first", "Over the rounds"];
    if (JSON.stringify(entries.map((e) => e.text)) !== JSON.stringify(want) || JSON.stringify(headings) !== JSON.stringify(want)) fail(`the Write-up tab's outline reads ${JSON.stringify(entries.map((e) => e.text))} for the headings ${JSON.stringify(headings)}`);
    if (marked(entries).length) fail("the Write-up tab at the top: an outline entry is marked");
    await blur(p);
    await p.keyboard.press("End");
    await p.waitForFunction(() => document.querySelectorAll(".doc-outline a[aria-current=location]").length === 1, null, { timeout: WAIT }).catch(() => {});
    const last = await p.evaluate(() => {
      const line = innerHeight * 0.334;
      const ids = [...document.querySelectorAll(".doc-outline a")].map((a) => decodeURIComponent(a.getAttribute("href").slice(3)));
      return ids.filter((id) => document.getElementById(`b-${id}`).getBoundingClientRect().top <= line).at(-1) ?? null;
    });
    entries = await outlineNow(p);
    if (JSON.stringify(marked(entries)) !== JSON.stringify([last])) fail(`the Write-up tab after End: marked ${JSON.stringify(marked(entries))}, not the last entry on the reading line (${last})`);
    await p.keyboard.press("Home");
    await p.waitForFunction(() => !document.querySelector(".doc-outline a[aria-current]"), null, { timeout: WAIT }).catch(() => fail("the Write-up tab after Home: an outline entry stays marked"));

    // a deep link to the second heading marks the second entry alone
    const second = entries[1]?.id;
    await p.goto("about:blank");
    await open(p, T, `${writeupUrl(T)}#b-${encodeURIComponent(second)}`, ".writeup-row");
    await p.waitForFunction((id) => [...document.querySelectorAll(".doc-outline a[aria-current=location]")].map((a) => decodeURIComponent(a.getAttribute("href").slice(3))).join() === id, second, { timeout: WAIT }).catch(async () => fail(`the Write-up tab at #b-${second}: marked ${JSON.stringify(marked(await outlineNow(p)))}, not the second entry alone`));

    // clicking the third entry, and Enter on it: a third of the way down, focused, the address and selection kept
    for (const how of ["click", "Enter"]) {
      await open(p, T, writeupUrl(T), ".writeup-row");
      const hash = await p.evaluate(() => location.hash);
      const link = p.locator(".doc-outline a").nth(2);
      const id = (await outlineNow(p))[2].id;
      if (how === "click") await link.click();
      else {
        await link.focus();
        await p.keyboard.press("Enter");
      }
      await p.waitForFunction((i) => document.activeElement?.id === `b-${i}`, id, { timeout: WAIT }).catch(() => {});
      const r = await p.evaluate((i) => {
        const row = document.getElementById(`b-${i}`);
        return { off: Math.abs(row.getBoundingClientRect().top - innerHeight / 3), end: scrollY >= document.documentElement.scrollHeight - innerHeight - 1, active: document.activeElement === row, hash: location.hash, selected: document.querySelectorAll(".writeup-selected").length };
      }, id);
      if ((r.off > 4 && !r.end) || !r.active || r.hash !== hash || r.selected) fail(`the Write-up tab: ${how} on the third outline entry: ${Math.round(r.off)}px from a third down, ${r.active ? "" : "not "}focused, address ${r.hash}, ${r.selected} selected`);
    }
  });

  // the other documents' outlines: entries and depths, and none where there are under three headings or a frame
  await aside(page, cfg, fail, {}, async (p) => {
    await open(p, T, `/runs/${T.run}/reports/notes.md`, ".writeup-row");
    const notes = await outlineNow(p);
    if (JSON.stringify(notes.map((e) => e.depth)) !== "[0,0,1,1,0]") fail(`notes.md's outline has depths ${JSON.stringify(notes.map((e) => e.depth))}, not [0,0,1,1,0]`);
    const clamp = await p.evaluate(() => {
      const text = document.querySelectorAll(".doc-outline a")[1].querySelector("span");
      const lh = parseFloat(getComputedStyle(text).lineHeight);
      return { lines: Math.round(text.getBoundingClientRect().height / lh), clamp: getComputedStyle(text).webkitLineClamp, cut: text.scrollHeight > text.clientHeight + 1 };
    });
    if (clamp.clamp !== "2" || clamp.lines !== 2 || !clamp.cut) fail(`notes.md's second outline entry shows ${clamp.lines} lines (line clamp ${clamp.clamp}${clamp.cut ? ", cut" : ""}), not cut at 2`);
    await open(p, T, "/pages/32", "article.writeup");
    if ((await outlineNow(p)).length !== 3) fail(`/pages/32's outline has ${(await outlineNow(p)).length} entries, not 3`);
    for (const [url, selector] of [
      ["/pages/31", "article.writeup"],
      [`/runs/${T.run}/reports/report.html`, "iframe.report-frame"],
    ]) {
      await open(p, T, url, selector);
      if (await p.locator(".doc-outline, .doc-outline-fold").count()) fail(`${url} draws an outline`);
    }
  });
}

/** At 390: the outline's fold above the text, closed; its links big enough for a finger; choosing one lands it. */
async function outlineFold(page, T, cfg, fail) {
  await open(page, T, writeupUrl(T), ".writeup-row");
  const fold = await page.evaluate(() => {
    const f = document.querySelector(".doc-outline-fold");
    const r = document.querySelector(".writeup-row");
    return f ? { open: f.open, before: !!(f.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) } : null;
  });
  if (!fold || fold.open || !fold.before) return fail(`the Write-up tab on a phone: the outline's fold is ${fold ? `${fold.open ? "open" : "closed"}${fold.before ? "" : " after the text"}` : "missing"}`);
  await page.locator(".doc-outline-fold > summary").click();
  await page.locator(".doc-outline-fold[open] a").first().waitFor({ timeout: WAIT });
  const heights = await page.locator(".doc-outline-fold a").evaluateAll((as) => as.map((a) => Math.round(a.getBoundingClientRect().height)));
  if (heights.some((h) => h < 32)) fail(`the outline's fold on a phone: links ${JSON.stringify(heights)}px tall, under 32`);
  const edges = await page.evaluate(() => [document.querySelector(".doc-outline-fold > summary > .disclosure-icon"), document.querySelector('.doc-outline-fold a[data-depth="0"] > span')].map((e) => Math.round(e?.getBoundingClientRect().left ?? -1)));
  if (edges[0] < 0 || edges[0] !== edges[1]) fail(`the outline's fold on a phone: its chevron starts at ${edges[0]} and its entries at ${edges[1]}, not one edge`);
  await noSideways(page, "the Write-up tab with the outline open", fail);
  const id = (await outlineNow(page))[2].id;
  await page.locator(".doc-outline-fold a").nth(2).click();
  await page.waitForFunction(() => !document.querySelector(".doc-outline-fold[open]"), null, { timeout: WAIT }).catch(() => fail("the outline's fold on a phone stays open after a choice"));
  const r = await page.evaluate((i) => ({ off: Math.abs(document.getElementById(`b-${i}`).getBoundingClientRect().top - innerHeight / 3), end: scrollY >= document.documentElement.scrollHeight - innerHeight - 1 }), id);
  if (r.off > 4 && !r.end) fail(`the outline's fold on a phone: the chosen heading lands ${Math.round(r.off)}px from a third down`);
}

/** At 1280, the rail's edges: the outline's entries start on its heading's edge, and a shelf row's rounded ends are
 * inside the body that scrolls. */
async function railEdges(page, T, cfg, fail) {
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
    await open(p, T, `/runs/${T.run}/reports/notes.md`, ".report-rail .doc-outline a");
    const r = await p.evaluate(() => {
      const left = (sel) => Math.round(document.querySelector(sel)?.getBoundingClientRect().left ?? -1);
      const body = document.querySelector(".report-rail-body").getBoundingClientRect();
      const row = document.querySelector('.report-rail .report-item[aria-current="page"]');
      const b = row?.getBoundingClientRect();
      return { heading: left(".report-rail .doc-outline-heading"), entry: left('.report-rail .doc-outline a[data-depth="0"] > span'), row: b ? { left: b.left, right: b.right, radius: getComputedStyle(row).borderTopLeftRadius } : null, body: { left: body.left, right: body.right } };
    });
    if (r.heading < 0 || r.heading !== r.entry) fail(`notes.md: the rail's outline heading starts at ${r.heading} and its entries at ${r.entry}, not one edge`);
    if (!r.row) fail("notes.md: the shelf marks no row as the page shown");
    else if (r.row.left < r.body.left || r.row.right > r.body.right || r.row.radius === "0px") fail(`notes.md: the shelf's row ${Math.round(r.row.left)}..${Math.round(r.row.right)} (radius ${r.row.radius}) is cut by the rail's body ${Math.round(r.body.left)}..${Math.round(r.body.right)}`);
  });
}

/** At 1280, the reports rail's handle by pointer: it takes no focus, holds every key but Esc while it drags, and a
 * drag the window narrows under keeps the width last drawn. */
async function handleDrag(page, T, cfg, fail) {
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
    await open(p, T, writeupUrl(T), RAIL_HANDLE);
    await dragHandle(p, RAIL_HANDLE, -60);
    const after = await p.evaluate((sel) => ({ handle: document.activeElement === document.querySelector(sel), visible: document.querySelector(":focus-visible")?.className ?? null }), RAIL_HANDLE);
    if (after.handle || after.visible !== null) fail(`the Write-up tab: after a drag the handle ${after.handle ? "has the focus" : "lets go"}${after.visible !== null ? ` and ${JSON.stringify(after.visible)} shows focus` : ""}`);
    const b = await p.locator(RAIL_HANDLE).boundingBox();
    const y = b.y + Math.min(b.height / 2, 300);
    await p.mouse.move(b.x + b.width / 2, y);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width / 2 - 40, y, { steps: 6 });
    await p.keyboard.press("f");
    const reading = await p.evaluate(() => document.querySelector("div.app")?.hasAttribute("data-reading-mode"));
    await p.mouse.up();
    if (reading) fail("the Write-up tab: f during a drag starts reading mode");
    await p.locator(RAIL_HANDLE).focus();
    await p.keyboard.press("Enter");
    await blur(p);

    // narrowed past 1100 during a drag: the drag ends at the width shown, and that width is kept
    const c = await p.locator(RAIL_HANDLE).boundingBox();
    const cy = c.y + Math.min(c.height / 2, 300);
    await p.mouse.move(c.x + c.width / 2, cy);
    await p.mouse.down();
    await p.mouse.move(c.x + c.width / 2 - 100, cy, { steps: 12 });
    await p.waitForFunction(() => Math.round(document.querySelector(".writeup-rail").getBoundingClientRect().width) === 440, null, { timeout: WAIT }).catch(() => {});
    const shown = await widthOf(p, ".writeup-rail");
    await p.setViewportSize({ width: 1000, height: p.viewportSize().height });
    await p.waitForFunction(() => !document.querySelector(".writeup-rail > .column-handle")?.getClientRects().length, null, { timeout: WAIT }).catch(() => {});
    await p.mouse.up();
    const stored = await p.evaluate(() => localStorage.getItem("cosmos.column.reports"));
    if (shown !== 440 || stored !== "440") fail(`the Write-up tab: a drag to ${shown} that the window narrows under keeps ${JSON.stringify(stored)}, not "440"`);
  });
}

/** At 1280, focus through reading mode: what held it and leaves gives it to main, the palette gives it back to
 * what opened it, a focused number's card follows its number, and a margin note's thread line opens the panel. */
async function readingFocus(page, T, cfg, fail) {
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.study": "closed", "cosmos.sidebar": WIDE_SIDEBAR } }, async (p) => {
    const focusNow = () => p.evaluate(() => (document.activeElement?.matches("main#main") ? "main" : (document.activeElement?.getAttribute("href") ?? document.activeElement?.tagName ?? "")));
    await open(p, T, writeupUrl(T), ".report-rail .doc-outline a");

    // the rail's outline, then f: the outline leaves, the focus is on main; the fold, then Esc: the same
    await p.locator(".report-rail .doc-outline a").first().focus();
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.waitForFunction(() => document.activeElement?.matches("main#main"), null, { timeout: WAIT }).catch(() => {});
    if ((await focusNow()) !== "main") fail(`the Write-up tab: f with focus on the rail's outline leaves the focus on ${await focusNow()}, not main`);
    const summary = p.locator(".doc-outline-fold > summary");
    if (!(await summary.count())) fail("the Write-up tab in reading mode: no outline fold");
    else {
      await summary.focus();
      await p.keyboard.press("Escape");
      await readingOn(p, false);
      await p.waitForFunction(() => document.activeElement?.matches("main#main"), null, { timeout: WAIT }).catch(() => {});
      if ((await focusNow()) !== "main") fail(`the Write-up tab: Esc with focus on the outline's fold leaves the focus on ${await focusNow()}, not main`);
    }

    // the palette's `Reading mode`: the focus goes back to what opened it, or to main when that has left
    const choose = async () => {
      await p.keyboard.press("ControlOrMeta+k");
      await p.locator("dialog.palette[open] .palette-input").waitFor({ timeout: WAIT });
      await p.locator("dialog.palette[open] .palette-list > li", { has: p.locator(".palette-label", { hasText: /^Reading mode$/ }) }).first().click();
      await readingOn(p, true);
      await p.waitForFunction(() => !document.querySelector("dialog.palette[open]"), null, { timeout: WAIT });
    };
    const chip = p.locator(".writeup a.cite-chip").first();
    const href = await chip.getAttribute("href");
    await chip.focus();
    await choose();
    await p.waitForFunction((h) => document.activeElement?.getAttribute("href") === h, href, { timeout: WAIT }).catch(() => {});
    if ((await focusNow()) !== href) fail(`the Write-up tab: the palette's \`Reading mode\` from a focused chip leaves the focus on ${await focusNow()}, not the chip`);
    await p.keyboard.press("Escape");
    await readingOn(p, false);
    await p.locator(".report-rail .doc-outline a").first().focus();
    await choose();
    await p.waitForFunction(() => document.activeElement?.matches("main#main"), null, { timeout: WAIT }).catch(() => {});
    if ((await focusNow()) !== "main") fail(`the Write-up tab: the palette's \`Reading mode\` from the rail's outline leaves the focus on ${await focusNow()}, not main`);

    // a margin note's thread line while reading: the block's thread in the panel, the mode over
    const line = p.locator(".writeup .margin-note-thread .margin-note-link").first();
    if (!(await line.count())) fail("the Write-up tab: no margin note's thread line");
    else {
      await line.click();
      await readingOn(p, false).catch(() => fail("the Write-up tab: a margin note's thread line while reading does not end reading mode"));
      await p.locator("aside.side-panel").waitFor({ timeout: WAIT }).catch(() => {});
      const q = await p.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));
      if (q.panel !== "threads" || !/^block:/.test(q.thread ?? "") || !(await readingNow(p)).panel) fail(`the Write-up tab: a margin note's thread line while reading gives panel=${q.panel} thread=${q.thread}, ${(await readingNow(p)).panel ? "" : "no panel"}`);
    }
  });

  // a number focused at the top, then f: its card moves with it
  await aside(page, cfg, fail, { init: storeInit, arg: { "cosmos.panel.study": "closed" } }, async (p) => {
    await open(p, T, writeupUrl(T), ".writeup a.num-link");
    const offset = () => p.evaluate(() => {
      const c = document.querySelector(".peek")?.getBoundingClientRect();
      const t = document.activeElement?.getBoundingClientRect();
      return c && t ? Math.round(c.left - t.left) : null;
    });
    if (!(await tabTo(p, ".writeup a.num-link"))) return fail("the Write-up tab: Tab reaches no number");
    await peekShown(p);
    const before = await offset();
    const x0 = await p.evaluate(() => document.activeElement.getBoundingClientRect().left);
    await p.keyboard.press("f");
    await readingOn(p, true);
    await p.waitForFunction((x) => Math.abs(document.activeElement.getBoundingClientRect().left - x) > 4, x0, { timeout: WAIT }).catch(() => {});
    await p.waitForFunction((d) => {
      const c = document.querySelector(".peek")?.getBoundingClientRect();
      return !!c && Math.abs(c.left - document.activeElement.getBoundingClientRect().left - d) <= 1;
    }, before, { timeout: WAIT }).catch(() => {});
    const after = await offset();
    const x1 = await p.evaluate(() => document.activeElement.getBoundingClientRect().left);
    if (Math.abs(x1 - x0) <= 4) fail("the Write-up tab: f does not move a focused number, so its card's place is not checked");
    if (before === null || after === null || Math.abs(after - before) > 1) fail(`the Write-up tab: after f a focused number's card is ${after}px from it, not the ${before} it was`);
  });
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
      ...(T.mode === "mock" && wide ? [["rail width", railWidth], ["rail edges", railEdges], ["handle drag", handleDrag], ["evidence peek", peeks], ["reading mode", readingMode], ["reading focus", readingFocus], ["outline", outline]] : []),
      ...(T.mode === "mock" && !wide ? [["peek on touch", peekTouch], ["reading mode on a phone", readingPhone], ["outline fold", outlineFold]] : []),
      ...(T.mode === "mock" ? [["peek in blind review", peekBlind]] : []),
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

module.exports = { run, runConfig, MOCK, stackTargets };
