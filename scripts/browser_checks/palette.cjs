// Checks for the command palette (spec 14 §2.6, §5.5): browser_check.cjs calls run() once per configuration.
//
// ⌘K / Ctrl+K and `/` open it with focus in its input, ⌘K again closes it, and Esc closes it with focus back on
// what opened it (the sidebar's Search or ask, the phone bar's search); the groups and their order for an empty
// query (Ask, Recent, Go to, Do) and for text (one Go to group with no Do, the Ask row under it); the Ask row first and
// selected only for a question ("Ask {agent} about this project", "Ask {agent}: “…”"), and choosing it opens the
// side panel's Ask tab; server rows appended below the local ones without moving any row above them; ↑ and ↓
// wrapping, Home and End, the caret staying in the input; Tab kept inside the dialog; a row chosen with the keys
// alone; a study's `Review blind` starting blind review and opening it; no Ask row on a page that holds its panel
// (a study the viewer reviews blind); the review layout's palette
// (Go to with the places, Do with the theme rows, Copy the link and Sign out; no Ask, no Recent, no server rows,
// and on a stack no request at all); "Copy the link to this page" showing the toast "Copied"; no sideways scroll.
//
// Without a server: `node scripts/browser_checks/palette.cjs [--dist web/dist-mock] [--out DIR]` runs the same
// checks against the mock build at 1280 and 390 in both themes (the review layout's requests are not observable
// there: the mock answers inside the page) and exits 1 on a problem.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { checkContext } = require("./theme.cjs");

const QUESTION = "why did the auditor stop?";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[], mock?: boolean }} ctx
 */
async function run(page, cfg, ctx) {
  for (const check of [opens, emptyGroups, typedGroups, appended, keys, chooseByKeys, askHandOff, reviewBlind, held, review, copyLink]) {
    const t0 = Date.now();
    try {
      await check(page, cfg, ctx);
    } catch (err) {
      ctx.problems.push(`palette.cjs ${check.name}@${cfg.name}: ${err.message.split("\n")[0]}`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `palette-${check.name}-failure-${cfg.name}.png`) }).catch(() => undefined);
    }
    await page.keyboard.press("Escape").catch(() => undefined);
    ctx.timings[`palette.${check.name}@${cfg.name}`] = Date.now() - t0;
  }
}

async function open(page, ctx, url, selector = "main h1, main .empty-title") {
  await page.goto(`${ctx.base}${url}`);
  await page.waitForLoadState("networkidle");
  await page.locator(selector).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(200);
}

/** "Meta" on Apple platforms, "Control" elsewhere: the palette's and the panel's chords. */
async function modifier(page) {
  return page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.userAgentData?.platform ?? navigator.platform) ? "Meta" : "Control"));
}

const DIALOG = "dialog.palette[open]";

async function waitOpen(page, how) {
  await page.locator(`${DIALOG} .palette-input`).waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.activeElement?.classList.contains("palette-input"), null, { timeout: 5000 }).catch(() => undefined);
  if (!(await page.evaluate(() => document.activeElement?.classList.contains("palette-input")))) throw new Error(`${how} opens the palette without focus in its input`);
}

async function waitClosed(page, how) {
  await page.locator("dialog.palette").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator("dialog.palette").count()) throw new Error(`${how} leaves the palette open`);
}

async function openByKey(page) {
  await page.keyboard.press(`${await modifier(page)}+k`);
  await waitOpen(page, "⌘K");
}

/** The palette's list as it stands: group heads and rows (id, label, kind text, selected, still). */
async function listed(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("dialog.palette[open] .palette-list > li")].map((li) =>
      li.classList.contains("palette-head")
        ? { head: li.textContent.trim() }
        : {
            id: li.id,
            label: li.querySelector(".palette-label")?.textContent.trim() ?? "",
            kind: li.querySelector(".palette-kind")?.textContent.trim() ?? "",
            selected: li.getAttribute("aria-selected") === "true",
            still: li.classList.contains("palette-still"),
          },
    ),
  );
}

const heads = (items) => items.filter((i) => i.head).map((i) => i.head);
const rows = (items) => items.filter((i) => !i.head);

/** Types `text` into the open palette in one go (as a paste) and waits for the list to settle. */
async function type(page, text, settle = 700) {
  await page.locator(`${DIALOG} .palette-input`).fill(text);
  await page.waitForTimeout(settle);
}

/** Whether the project has an agent the palette can ask (spec 14 §2.6): on a stack from `/shell`, on the mock
 * three agents are switched on. */
async function hasAgents(page, ctx) {
  if (ctx.mock) return true;
  const r = await page.context().request.get(`${ctx.base}/api/projects/${encodeURIComponent(ctx.ids.project)}/shell`);
  return r.ok() && (await r.json()).agents.length > 0;
}

// ⌘K and `/` open it with the caret in the input; ⌘K closes it again; Esc closes it and gives focus back to the
// control that opened it.
async function opens(page, cfg, ctx) {
  const home = `/p/${ctx.ids.project}`;
  await open(page, ctx, home, "main .home-runs");
  await page.evaluate(() => document.activeElement?.blur());
  await openByKey(page);
  await page.keyboard.press(`${await modifier(page)}+k`);
  await waitClosed(page, "⌘K a second time");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("/");
  await waitOpen(page, "/");
  const box = await page.locator(DIALOG).boundingBox();
  if (!box || box.x < -0.5 || box.x + box.width > cfg.viewport.width + 0.5) throw new Error(`the palette leaves the screen: ${JSON.stringify(box)}`);
  if (cfg.viewport.width <= 720 && (Math.round(box.width) !== cfg.viewport.width || Math.round(box.height) < cfg.viewport.height - 1)) {
    throw new Error(`on a phone the palette is ${Math.round(box.width)}×${Math.round(box.height)}, not the full screen`);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`the open palette scrolls the page sideways by ${wide}px`);
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `palette-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
  await waitClosed(page, "Esc");
  // from its button: Esc gives focus back to it
  const button = cfg.viewport.width <= 720 ? "header.topbar-phone button[aria-label='Search or ask']" : "nav.app-nav .app-search";
  await page.locator(button).click();
  await waitOpen(page, "Search or ask");
  await page.keyboard.press("Escape");
  await waitClosed(page, "Esc");
  if (!(await page.evaluate((sel) => document.activeElement?.matches(sel), button))) throw new Error("closing the palette does not give focus back to Search or ask");
}

// An empty query: Ask (with an agent), Recent (when any), Go to (the places, Inbox, Settings, My feedback, Project
// settings, the projects), Do (the page's actions, the theme, the side panel, Send feedback, Copy the link, Sign
// out); the selection on the first row.
async function emptyGroups(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  const items = await listed(page);
  const order = heads(items);
  const want = ["Ask", "Recent", "Go to", "Do"].filter((h) => order.includes(h));
  if (order.join() !== want.join() || !order.includes("Go to") || !order.includes("Do")) throw new Error(`an empty query's groups are ${order.join(", ")}`);
  const agents = await hasAgents(page, ctx);
  if (agents !== order.includes("Ask")) throw new Error(`the Ask group is ${order.includes("Ask") ? "shown" : "missing"} with${agents ? "" : " no"} agents`);
  const labels = rows(items).map((r) => r.label);
  if (agents && !/^Ask .+ about this project$/.test(labels[0])) throw new Error(`Home's Ask row reads "${labels[0]}"`);
  for (const label of ["Home", "Studies", "Runs", "Interventions", "Highlights", "Agents", "Inbox", "Settings", "My feedback", "Project settings", "Send feedback", "Copy the link to this page", "Sign out"]) {
    if (!labels.includes(label)) throw new Error(`an empty query lists no "${label}"`);
  }
  if (!labels.some((l) => /^Switch to the (light|dark) theme$/.test(l))) throw new Error("an empty query offers no theme switch");
  if (!rows(items)[0].selected) throw new Error("the selection does not start on the first row");
}

// Text: one Go to group, no Do, and the Ask row (with an agent) under the matches; a question puts the Ask row
// first and selects it, else the selection is on the first Go to row; nothing matching shows the still row
// "Nothing found".
async function typedGroups(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  const agents = await hasAgents(page, ctx);
  await type(page, "inbox");
  let items = await listed(page);
  if (heads(items).join() !== (agents ? "Go to,Ask" : "Go to")) throw new Error(`typed text gives the groups ${heads(items).join(", ")}`);
  const goto = rows(items).filter((r) => !/^Ask /.test(r.label));
  if (goto[0]?.label !== "Inbox" || !goto[0].selected) throw new Error(`"inbox" selects ${JSON.stringify(rows(items).find((r) => r.selected))}, not the Inbox row`);
  const askRow = rows(items).find((r) => /^Ask /.test(r.label));
  if (agents && !/^Ask .+: “inbox”$/.test(askRow?.label ?? "")) throw new Error(`the Ask row reads "${askRow?.label}"`);
  if (agents) {
    await type(page, QUESTION);
    items = await listed(page);
    const first = rows(items)[0];
    if (!/^Ask /.test(first.label) || !first.selected) throw new Error(`a question selects ${JSON.stringify(rows(items).find((r) => r.selected))}, not the Ask row`);
  }
  await type(page, "zzqxj nothing like this");
  items = await listed(page);
  const still = rows(items).filter((r) => r.still).map((r) => r.label);
  if (still.join() !== "Nothing found") throw new Error(`nothing matching shows ${JSON.stringify(rows(items))}`);
}

// Server rows arrive after the local ones and are appended: every list the palette shows while the answers come in
// starts with the one before it (the Ask row under them aside).
async function appended(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  await page.evaluate(() => {
    const list = document.querySelector("dialog.palette[open] .palette-list");
    const ids = () => [...list.querySelectorAll("li.palette-row:not(.palette-still)")].map((li) => li.id);
    window.__paletteLists = [];
    window.__paletteObserver = new MutationObserver(() => window.__paletteLists.push(ids()));
    window.__paletteObserver.observe(list, { childList: true, subtree: true });
  });
  // "ru": the Runs place locally, and runs and samples from the server
  await type(page, "ru", 1500);
  const lists = await page.evaluate(() => {
    window.__paletteObserver.disconnect();
    return window.__paletteLists.filter((l) => l.length);
  });
  // the lists for "ru" (the empty query's list has Sign out, which "ru" does not match)
  const typed = lists.filter((l) => !l.includes("palette-opt-sign-out"));
  const last = typed[typed.length - 1] ?? [];
  if (!typed.length || !last.includes("palette-opt-place_runs")) throw new Error(`"ru" lists ${last.join(" ")}, without the Runs place`);
  if (!last.some((id) => /^palette-opt-(run|sample|study|finding|highlight|messages)/.test(id))) throw new Error(`"ru" brought no server rows: ${last.join(" ")}`);
  // the Ask row follows the matches, so it moves down as they come; every match keeps its place
  const matches = typed.map((l) => l.filter((id) => id !== "palette-opt-ask"));
  for (let i = 1; i < matches.length; i++) {
    const [before, after] = [matches[i - 1], matches[i]];
    if (before.some((id, j) => after[j] !== id)) throw new Error(`a row moved when the server's rows came: ${before.join(" ")} then ${after.join(" ")}`);
  }
}

// ↑ and ↓ wrap, Home and End go to the first and last row, the caret stays in the input; Tab stays in the dialog
// (the input, then "? all shortcuts" where the footer shows, then back).
async function keys(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  const ids = rows(await listed(page)).filter((r) => !r.still).map((r) => r.id);
  const selected = async () => rows(await listed(page)).find((r) => r.selected)?.id;
  for (const [key, want] of [
    ["ArrowUp", ids[ids.length - 1]],
    ["ArrowDown", ids[0]],
    ["ArrowDown", ids[1]],
    ["End", ids[ids.length - 1]],
    ["ArrowDown", ids[0]],
    ["End", ids[ids.length - 1]],
    ["Home", ids[0]],
  ]) {
    await page.keyboard.press(key);
    const got = await selected();
    if (got !== want) throw new Error(`${key} selects ${got}, not ${want}`);
    if (!(await page.evaluate(() => document.activeElement?.classList.contains("palette-input")))) throw new Error(`${key} moves focus out of the input`);
  }
  const active = await page.locator(`${DIALOG} .palette-input`).getAttribute("aria-activedescendant");
  if (active !== ids[0]) throw new Error(`aria-activedescendant is ${active}, not the selected row`);
  const help = page.locator(`${DIALOG} .palette-help`);
  const stops = (await help.isVisible()) ? ["palette-help", "palette-input"] : ["palette-input"];
  for (const want of [...stops, ...stops]) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => document.activeElement?.className ?? "");
    if (!at.split(" ").includes(want)) throw new Error(`Tab goes to "${at}", not .${want}`);
  }
}

// Keyboard only: typing a place's name and Enter goes there and closes the palette.
async function chooseByKeys(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  await type(page, "inbox");
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname === "/inbox", { timeout: 10000 });
  await waitClosed(page, "Enter on Inbox");
}

// The Ask row hands over to the side panel: chosen with an empty query it opens the Ask tab with focus in its
// composer (`[data-panel-autofocus]`, spec 15's mark).
async function askHandOff(page, cfg, ctx) {
  if (!(await hasAgents(page, ctx))) return;
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  const first = rows(await listed(page))[0];
  if (!/^Ask /.test(first.label)) throw new Error(`the first row is "${first.label}", not the Ask row`);
  await page.keyboard.press("Enter");
  await waitClosed(page, "Enter on the Ask row");
  const panel = cfg.viewport.width <= 720 ? "dialog.panel-sheet[open]" : "aside.side-panel";
  await page.locator(`${panel} [role=tab][aria-selected=true]`).waitFor({ timeout: 10000 });
  const tab = (await page.locator(`${panel} [role=tab][aria-selected=true]`).innerText()).trim();
  if (!tab.startsWith("Ask")) throw new Error(`the Ask row opens the panel on ${tab}, not Ask`);
  // focus goes to the composer spec 15 marks, once the tab has drawn it
  await page.waitForFunction((sel) => document.activeElement?.matches(`${sel} [data-panel-autofocus]`), panel, { timeout: 10000 }).catch(() => undefined);
  if (!(await page.evaluate((sel) => !!document.activeElement?.matches(`${sel} [data-panel-autofocus]`), panel))) throw new Error("the Ask row opens the Ask tab without focus in its composer");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `palette-ask-${cfg.name}.png`) });
}

/** A fresh viewer of the project and the study (a new one each time on a stack: a reveal is for good); on the
 * mock the study of ./studies on `page`. `blind` puts them in blind review: the mock's `?mock_blind=1`, on a stack
 * the review page, which starts it. `url(path)` keeps that state on the mock. */
async function viewerOf(page, ctx, blind) {
  const q = (url) => (ctx.mock && blind ? `${url}${url.includes("?") ? "&" : "?"}mock_blind=1` : url);
  if (ctx.mock) return { page, study: ctx.ids.study, url: q, close: async () => undefined };
  const viewport = page.viewportSize();
  const context = await checkContext(page.context().browser(), { viewport, colorScheme: "light", hasTouch: viewport.width < 500 });
  const login = `palette-viewer-${viewport.width}-${Date.now() % 1000000}`;
  const r = await context.request.get(`${ctx.base}/auth/dev-login?login=${login}&role=viewer&project=${encodeURIComponent(ctx.ids.project)}`);
  if (!r.ok()) throw new Error(`dev-login ${login} -> ${r.status()}`);
  const viewer = { page: await context.newPage(), study: ctx.ids.study, url: q, close: () => context.close() };
  if (blind) await open(viewer.page, ctx, `/studies/${viewer.study}/review`, ".review-claim");
  return viewer;
}

// A study shown to a viewer who never started blind review offers `Review blind`; choosing it starts blind review
// and opens it.
async function reviewBlind(page, cfg, ctx) {
  if (!ctx.ids.study) return;
  const viewer = await viewerOf(page, ctx, false);
  try {
    await open(viewer.page, ctx, `/studies/${viewer.study}`, "main .claims-group-title");
    await openByKey(viewer.page);
    await type(viewer.page, "review blind");
    const selected = rows(await listed(viewer.page)).find((r) => r.selected);
    if (selected?.label !== "Review blind") throw new Error(`"review blind" selects ${selected?.label}`);
    await viewer.page.keyboard.press("Enter");
    await viewer.page.waitForURL((u) => u.pathname === `/studies/${viewer.study}/review`, { timeout: 10000 });
    await viewer.page.locator(".review-claim").waitFor({ timeout: 10000 });
    const lock = await viewer.page.locator(".review-lock-text").innerText();
    if (/do not count as blind/.test(lock)) throw new Error("the palette's Review blind opens a review whose answers are not blind");
  } finally {
    await viewer.close();
  }
}

// A page that holds its panel (a study the viewer reviews blind) offers no Ask row.
async function held(page, cfg, ctx) {
  if (!ctx.ids.study) return;
  const viewer = await viewerOf(page, ctx, true);
  try {
    await open(viewer.page, ctx, viewer.url(`/studies/${viewer.study}`), "main .study-veil");
    await openByKey(viewer.page);
    const items = await listed(viewer.page);
    if (heads(items).includes("Ask") || rows(items).some((r) => /^Ask /.test(r.label))) throw new Error("a held study's palette offers Ask");
    await type(viewer.page, QUESTION);
    if (rows(await listed(viewer.page)).some((r) => /^Ask /.test(r.label))) throw new Error("a held study's palette offers Ask for a question");
    await viewer.page.keyboard.press("Escape");
  } finally {
    await viewer.close();
  }
}

// The review layout (blind review): Go to with the places only, Do with the theme rows, Copy the link and Sign
// out; no Ask, no Recent, no server rows; on a stack the palette sends no request.
async function review(page, cfg, ctx) {
  if (!ctx.ids.study) return;
  const viewer = await viewerOf(page, ctx, true);
  const requests = [];
  const onRequest = (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) requests.push(new URL(req.url()).pathname);
  };
  try {
    await open(viewer.page, ctx, viewer.url(`/studies/${viewer.study}/review`), "main h1");
    if (await viewer.page.locator("nav.app-nav, header.topbar-phone, aside.side-panel").count()) throw new Error("the review layout has the sidebar, the phone bar or the side panel");
    viewer.page.on("request", onRequest);
    await openByKey(viewer.page);
    let items = await listed(viewer.page);
    if (heads(items).join() !== "Go to,Do") throw new Error(`the review layout's palette has the groups ${heads(items).join(", ")}`);
    const labels = rows(items).map((r) => r.label);
    const allowed = /^(Home|Studies|Runs|Interventions|Highlights|Agents|Switch to the (light|dark) theme|Follow the system theme|Copy the link to this page|Sign out)$/;
    const extra = labels.filter((l) => !allowed.test(l));
    if (extra.length) throw new Error(`the review layout's palette offers ${extra.join(", ")}`);
    await type(viewer.page, "ru", 1200);
    items = await listed(viewer.page);
    if (rows(items).some((r) => !/^palette-opt-place_/.test(r.id) && !r.still && !/^Switch|^Follow|^Copy|^Sign/.test(r.label))) throw new Error(`the review layout's palette lists ${rows(items).map((r) => r.label).join(", ")}`);
    if (requests.length) throw new Error(`the review layout's palette sent ${[...new Set(requests)].join(", ")}`);
    await viewer.page.keyboard.press("Escape");
  } finally {
    viewer.page.off("request", onRequest);
    await viewer.close();
  }
}

// "Copy the link to this page" closes the palette and shows the kit toast "Copied".
async function copyLink(page, cfg, ctx) {
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.base).origin })
    .catch(() => undefined);
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  await openByKey(page);
  await type(page, "copy the link");
  const selected = rows(await listed(page)).find((r) => r.selected);
  if (selected?.label !== "Copy the link to this page") throw new Error(`"copy the link" selects ${selected?.label}`);
  await page.keyboard.press("Enter");
  await waitClosed(page, "Copy the link to this page");
  await page.locator(".toast", { hasText: "Copied" }).waitFor({ timeout: 5000 });
}

// ------------------------------------------------------------------ command line: the mock build

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const { mockDist, serve } = require("./mock.cjs");
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "palette-mock"));
  fs.mkdirSync(out, { recursive: true });
  const { chromium } = require("playwright");
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const problems = [];
  try {
    for (const { name, ...options } of [
      { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
      { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
      { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
      { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
    ]) {
      const context = await checkContext(browser, options);
      const page = await context.newPage();
      page.on("pageerror", (err) => problems.push(`${name}: page error: ${err.message}`));
      const found = [];
      await run(page, { name, ...options }, { base, out, ids: { project: "evals-lab", study: "st4dy7ab" }, mock: true, timings: {}, problems: found });
      await context.close();
      problems.push(...found);
      console.log(`palette.cjs@${name}: ${found.length ? `${found.length} problem(s)` : "ok"}`);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  for (const p of problems) console.log(`  PROBLEM ${p}`);
  return problems.length ? 1 : 0;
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

module.exports = { run };
