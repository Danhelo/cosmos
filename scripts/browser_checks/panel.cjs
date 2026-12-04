// Checks for the side panel's frame (spec 14 §2.7, §5.5): browser_check.cjs calls run() once per configuration.
//
// ⌘J / Ctrl+J opens and closes it; its tabs (Threads, Ask, Details; Details not shown where a page gives no
// section); `openPanel("details", id)` (a run's `#run-warnings` address) opening the Details tab on that section,
// open, in view and focused; `?panel=details` and `?panel=threads&thread=…` opening their tab, kept while it is
// open and removed when it closes; "Open full width" covering `main` and not the sidebar; Esc closing it, but not
// from a text field that holds text; closing setting `inert` and `data-closing` with focus back on its opener at
// once; a study shown by default with its panel not held, and held (a study the viewer reviews blind) showing the
// hold in Threads and Ask; a drawer over a scrim at
// 1000 and a sheet at 390 (no "Open full width"); closed by default, and the viewer's choice
// remembered per page kind; a pinned run listed in the sidebar without a reload; `div.app[data-reading]` on a
// sample page and not on Home; Home's Agents block (`section.home-agents`, the Threads tab's lead) with up to three
// agents; deleting an agent (spec 15 §4.18, the mock build only): "Delete" is the agent page's last disclosure, its
// dialog names the agent, and afterwards the Agents list lacks it, its page is not found, its old turn reads
// "· deleted" without "Ask again", and the composer no longer offers it.
//
// Without a server: `node scripts/browser_checks/panel.cjs [--dist web/dist-mock] [--out DIR] [--configs light-1280,...]`
// runs the same checks against the mock build at 1280 and 390 in both themes and exits 1 on a problem.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { checkContext } = require("./theme.cjs");

const PANEL = "aside.side-panel";
const SHEET = "dialog.panel-sheet[open]";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[], mock?: boolean }} ctx
 */
async function run(page, cfg, ctx) {
  const phone = cfg.viewport.width <= 720;
  const checks = phone
    ? [sheet, heldPanel, reading, sheetHandle, sheetPeek, deletedAgent]
    : [chord, tabs, detailsTarget, params, fullWidth, escape, closing, heldPanel, drawer, defaults, pinned, reading, agentsBlock, columnHandle, heads, messagePeeks, peekSide, deletedAgent];
  for (const check of checks) {
    const t0 = Date.now();
    try {
      await check(page, cfg, ctx);
    } catch (err) {
      ctx.problems.push(`panel.cjs ${check.name}@${cfg.name}: ${err.message.split("\n")[0]}`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-${check.name}-failure-${cfg.name}.png`) }).catch(() => undefined);
    }
    ctx.timings[`panel.${check.name}@${cfg.name}`] = Date.now() - t0;
  }
}

async function open(page, ctx, url, selector = "main h1, main .empty-title") {
  await page.goto(`${ctx.base}${url}`);
  await page.waitForLoadState("networkidle");
  await page.locator(selector).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(200);
}

async function modifier(page) {
  return page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.userAgentData?.platform ?? navigator.platform) ? "Meta" : "Control"));
}

const isOpen = (page) => page.evaluate((sel) => !!document.querySelector(`${sel}:not([data-closing])`), PANEL);

async function waitPanel(page, open, what) {
  await page.waitForFunction(([sel, want]) => !!document.querySelector(`${sel}:not([data-closing])`) === want, [PANEL, open], { timeout: 5000 }).catch(() => undefined);
  if ((await isOpen(page)) !== open) throw new Error(`${what} leaves the panel ${open ? "closed" : "open"}`);
}

/** The panel's tab labels (without their counts) and the selected one. */
async function tabsOf(page, root = PANEL) {
  return page.evaluate((sel) => {
    const tabs = [...document.querySelectorAll(`${sel} [role=tab]`)];
    const name = (t) => t.textContent.replace(/\d+$/, "").trim();
    return { all: tabs.map(name), selected: tabs.filter((t) => t.getAttribute("aria-selected") === "true").map(name)[0] ?? null };
  }, root);
}

/** Runs `body` with the page kind's stored open/closed choice cleared, and puts it back afterwards. */
async function withStored(page, ctx, kinds, body) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  const saved = await page.evaluate((keys) => keys.map((k) => localStorage.getItem(`cosmos.panel.${k}`)), kinds);
  try {
    await page.evaluate((keys) => keys.forEach((k) => localStorage.removeItem(`cosmos.panel.${k}`)), kinds);
    await body();
  } finally {
    await page
      .evaluate(([keys, values]) => keys.forEach((k, i) => (values[i] === null ? localStorage.removeItem(`cosmos.panel.${k}`) : localStorage.setItem(`cosmos.panel.${k}`, values[i]))), [kinds, saved])
      .catch(() => undefined);
  }
}

/** Home with the panel closed (whatever the stored choice says). */
async function homeClosed(page, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  if (await isOpen(page)) {
    await page.locator(`${PANEL} button[aria-label='Close the panel']`).click();
    await waitPanel(page, false, "Close the panel");
  }
}

// ⌘J opens the panel and ⌘J closes it again, also with the palette open (which it closes first).
async function chord(page, cfg, ctx) {
  await withStored(page, ctx, ["home"], async () => {
    await homeClosed(page, ctx);
    const mod = await modifier(page);
    await page.keyboard.press(`${mod}+j`);
    await waitPanel(page, true, "⌘J");
    await page.keyboard.press(`${mod}+j`);
    await waitPanel(page, false, "⌘J a second time");
    await page.keyboard.press(`${mod}+k`);
    await page.locator("dialog.palette[open]").waitFor({ timeout: 5000 });
    await page.keyboard.press(`${mod}+j`);
    await waitPanel(page, true, "⌘J over the palette");
    if (await page.locator("dialog.palette").count()) throw new Error("⌘J leaves the palette open");
    await page.keyboard.press(`${mod}+j`);
    await waitPanel(page, false, "⌘J");
  });
}

// Home's panel has Threads, Ask and Details (its "Project" section); a list page with no section has no Details
// tab; the toggle in the page header says whether the panel is open.
async function tabs(page, cfg, ctx) {
  await withStored(page, ctx, ["home", "list"], async () => {
    await homeClosed(page, ctx);
    const toggle = page.locator("main button.panel-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "false") throw new Error("Home's panel toggle does not say the panel is closed");
    await toggle.click();
    await waitPanel(page, true, "the panel toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") throw new Error("Home's panel toggle does not say the panel is open");
    const home = await tabsOf(page);
    if (home.all.join() !== "Threads,Ask,Details" || home.selected !== "Threads") throw new Error(`Home's panel has the tabs ${JSON.stringify(home)}`);
    await page.locator(`${PANEL} [role=tab]`, { hasText: "Details" }).click();
    const section = (await page.locator(`${PANEL} details.side-block > summary`).allInnerTexts()).map((t) => t.trim());
    if (section.join() !== "Project") throw new Error(`Home's Details tab has the sections ${section.join(", ")}`);
    const facts = (await page.locator(`${PANEL} dl.facts dt`).allInnerTexts()).map((t) => t.trim());
    if (facts.join() !== "Repositories,Members,Storage,Created") throw new Error(`Home's Project facts are ${facts.join(", ")}`);
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-details-${cfg.name}.png`) });
    await open(page, ctx, `/p/${ctx.ids.project}/studies?panel=threads`, "main h1");
    await waitPanel(page, true, "?panel=threads on Studies");
    const list = await tabsOf(page);
    if (list.all.includes("Details")) throw new Error(`the studies list's panel has a Details tab: ${list.all.join(", ")}`);
  });
}

/** A ready run of the project with parse warnings (its Details has a `run-warnings` section): the mock's, or on a
 * stack the newest one the runs list has; null when there is none. */
async function warnedRun(page, ctx) {
  if (ctx.mock) return "a9d4k1ze";
  const r = await page.context().request.get(`${ctx.base}/api/runs?project=${encodeURIComponent(ctx.ids.project)}&status=ready&limit=100`);
  const run = r.ok() ? (await r.json()).items.find((item) => item.warning_count > 0) : null;
  return run ? run.slug : null;
}

// The run page's "Show them" (its parse warnings, spec 18) calls openPanel("details", "run-warnings"): the Details
// tab opens with that section open, in view and its summary focused.
async function detailsTarget(page, cfg, ctx) {
  const slug = await warnedRun(page, ctx);
  if (!slug) {
    console.log(`panel.cjs note@${cfg.name}: no ready run with parse warnings; openPanel("details", id) not checked`);
    return;
  }
  await withStored(page, ctx, ["run"], async () => {
    await open(page, ctx, `/runs/${slug}`, "main h1");
    await page.locator("main .look-row").getByRole("button", { name: "Show them" }).click();
    await waitPanel(page, true, "Show them");
    const selected = (await tabsOf(page)).selected;
    if (selected !== "Details") throw new Error(`openPanel("details", "run-warnings") opens the panel on ${selected}, not Details`);
    const section = page.locator(`${PANEL} details#run-warnings.side-block`);
    await section.waitFor({ timeout: 5000 });
    if (!(await section.evaluate((el) => el.open))) throw new Error("the targeted Details section is not open");
    await page.waitForFunction((sel) => document.activeElement?.matches(`${sel} details#run-warnings > summary`), PANEL, { timeout: 5000 }).catch(() => undefined);
    if (!(await page.evaluate((sel) => !!document.activeElement?.matches(`${sel} details#run-warnings > summary`), PANEL))) throw new Error("the targeted section's summary does not have focus");
    const box = await section.boundingBox();
    if (!box || box.y < -0.5 || box.y > cfg.viewport.height) throw new Error(`the targeted section is out of view: ${JSON.stringify(box)}`);
  });
}

// `?panel=details` and `?panel=threads&thread=…` open their tab and stay in the address while the panel is open;
// closing the panel removes `panel`, `thread`, `comment` and `ask`.
async function params(page, cfg, ctx) {
  const home = `/p/${ctx.ids.project}`;
  for (const [query, tab] of [
    ["panel=details", "Details"],
    // a thread that is there, so spec 15's tab finds it (an unknown one would answer 404)
    [`panel=threads&thread=${encodeURIComponent(`run:${ctx.ids.roll}`)}`, "Threads"],
  ]) {
    await open(page, ctx, `${home}?${query}`, "main .home-runs");
    await waitPanel(page, true, `?${query}`);
    const selected = (await tabsOf(page)).selected;
    if (selected !== tab) throw new Error(`?${query} opens ${selected}, not ${tab}`);
    const kept = new URL(page.url()).searchParams;
    if (!kept.has("panel") || (query.includes("thread") && !kept.has("thread"))) throw new Error(`?${query} is not kept while the panel is open: ${page.url()}`);
    await page.locator(`${PANEL} button[aria-label='Close the panel']`).click();
    await waitPanel(page, false, "Close the panel");
    await page.waitForFunction(() => !/[?&](panel|thread|comment|ask)=/.test(location.search), null, { timeout: 5000 }).catch(() => undefined);
    if (/[?&](panel|thread|comment|ask)=/.test(new URL(page.url()).search)) throw new Error(`closing the panel leaves ${page.url()}`);
  }
}

// "Open full width" covers `main` and not the sidebar, and becomes "Return to the side".
async function fullWidth(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}?panel=details`, "main .home-runs");
  await waitPanel(page, true, "?panel=details");
  const button = page.locator(`${PANEL} button[aria-label='Open full width']`);
  await button.click();
  const back = page.locator(`${PANEL} button[aria-label='Return to the side']`);
  await back.waitFor({ timeout: 5000 });
  if ((await back.getAttribute("aria-pressed")) !== "true") throw new Error("full width is not pressed");
  const [aside, nav, main] = [await page.locator(PANEL).boundingBox(), await page.locator("nav.app-nav").boundingBox(), await page.locator("main#main").boundingBox()];
  if (aside.x < nav.x + nav.width - 0.5) throw new Error(`full width covers the sidebar (the panel starts at ${aside.x}px)`);
  if (aside.x > main.x + 0.5 || aside.x + aside.width < main.x + main.width - 0.5) throw new Error(`full width does not cover main: ${JSON.stringify({ aside, main })}`);
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-full-${cfg.name}.png`) });
  await back.click();
  await button.waitFor({ timeout: 5000 });
  await page.locator(`${PANEL} button[aria-label='Close the panel']`).click();
}

// Esc in the panel closes it, but not from a text field that holds text (the Ask composer keeps that Esc).
async function escape(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}?panel=ask`, "main .home-runs");
  await waitPanel(page, true, "?panel=ask");
  const field = page.locator(`${PANEL} textarea`).first();
  await field.waitFor({ timeout: 10000 });
  await field.fill("a question kept by Esc");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (!(await isOpen(page))) throw new Error("Esc in a text field that holds text closes the panel");
  await field.fill("");
  await page.locator(`${PANEL} [role=tab][aria-selected=true]`).focus();
  await page.keyboard.press("Escape");
  await waitPanel(page, false, "Esc on the panel's tab");
}

// Closing (with motion on, as spec 19 draws it): the panel is `inert` and `data-closing` at once, focus is back on
// the toggle that opened it at once, and the panel leaves when its exit ends.
async function closing(page, cfg, ctx) {
  const context = await checkContext(page.context().browser(), {
    viewport: cfg.viewport,
    colorScheme: cfg.colorScheme,
    reducedMotion: "no-preference",
    storageState: await page.context().storageState(),
  });
  try {
    const moving = await context.newPage();
    await withStored(moving, ctx, ["home"], async () => {
      await homeClosed(moving, ctx);
      await moving.locator("main button.panel-toggle").click();
      await waitPanel(moving, true, "the panel toggle");
      await moving.locator(`${PANEL} [role=tab][aria-selected=true]`).focus();
      // the frame's state the moment Esc is handled
      const state = await moving.evaluate(
        (sel) =>
          new Promise((resolve) => {
            document.addEventListener(
              "keydown",
              () =>
                requestAnimationFrame(() => {
                  const aside = document.querySelector(sel);
                  resolve({ present: !!aside, inert: !!aside?.hasAttribute("inert"), closing: !!aside?.hasAttribute("data-closing"), focus: document.activeElement?.className ?? "" });
                }),
              { once: true },
            );
            document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          }),
        PANEL,
      );
      if (state.present && (!state.inert || !state.closing)) throw new Error(`a closing panel is ${JSON.stringify(state)}, not inert and data-closing`);
      if (!/\bpanel-toggle\b/.test(state.focus)) throw new Error(`a closing panel leaves focus on "${state.focus}", not on the toggle that opened it`);
      await moving.locator(PANEL).waitFor({ state: "detached", timeout: 5000 });
    });
  } finally {
    await context.close();
  }
}

/** A viewer of the study who never started blind review: the mock's, or on a stack a fresh viewer of the project
 * (a new one each time: a reveal is for good). `start()` starts blind review (on a stack through the review page,
 * which starts it); `url(path)` keeps it on the mock (`?mock_blind=1`). */
async function studyViewer(page, ctx, cfg) {
  let blind = false;
  const url = (path) => (ctx.mock && blind ? `${path}${path.includes("?") ? "&" : "?"}mock_blind=1` : path);
  if (ctx.mock) return { page, url, start: async () => void (blind = true), close: async () => undefined };
  const context = await checkContext(page.context().browser(), { viewport: cfg.viewport, colorScheme: cfg.colorScheme, hasTouch: !!cfg.hasTouch, isMobile: !!cfg.isMobile });
  const login = `panel-viewer-${cfg.viewport.width}-${Date.now() % 1000000}`;
  const r = await context.request.get(`${ctx.base}/auth/dev-login?login=${login}&role=viewer&project=${encodeURIComponent(ctx.ids.project)}`);
  if (!r.ok()) throw new Error(`dev-login ${login} -> ${r.status()}`);
  const p = await context.newPage();
  const start = async () => {
    await open(p, ctx, `/studies/${ctx.ids.study}/review`, ".review-claim");
  };
  return { page: p, url, start, close: () => context.close() };
}

// Spec 17's study: shown by default, its panel not held; held while the viewer reviews it blind: Threads and Ask
// show the hold (the veil) and no thread count, and the palette has no Ask row (palette.cjs).
async function heldPanel(page, cfg, ctx) {
  if (!ctx.ids.study) return;
  const viewer = await studyViewer(page, ctx, cfg);
  try {
    const root = cfg.viewport.width <= 720 ? SHEET : PANEL;
    await open(viewer.page, ctx, `/studies/${ctx.ids.study}?panel=threads`, "main h1");
    await viewer.page.locator(`${root} [role=tab]`).first().waitFor({ timeout: 10000 });
    await viewer.page.waitForTimeout(300);
    if (await viewer.page.locator(`${root} .side-panel-body .study-veil`).count()) throw new Error("the study's panel is held before blind review started");
    await viewer.start();
    await open(viewer.page, ctx, viewer.url(`/studies/${ctx.ids.study}?panel=threads`), "main h1");
    await viewer.page.locator(`${root} [role=tab]`).first().waitFor({ timeout: 10000 });
    for (const tab of ["Threads", "Ask"]) {
      await viewer.page.locator(`${root} [role=tab]`, { hasText: tab }).click();
      await viewer.page.locator(`${root} .side-panel-body .study-veil`).waitFor({ timeout: 10000 });
      if (await viewer.page.locator(`${root} .side-panel-body textarea, ${root} .side-panel-body .thread`).count()) throw new Error(`a held ${tab} tab shows spec 15's content`);
    }
    if (await viewer.page.locator(`${root} .tab-count`).count()) throw new Error("a held panel shows the Threads count");
    await viewer.page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-held-${cfg.name}.png`) });
  } finally {
    await viewer.close();
  }
}

// 1000px: a drawer over `main` with a scrim; the scrim closes it.
async function drawer(page, cfg, ctx) {
  const saved = page.viewportSize();
  try {
    await page.setViewportSize({ width: 1000, height: saved.height });
    await open(page, ctx, `/p/${ctx.ids.project}?panel=details`, "main .home-runs");
    await waitPanel(page, true, "?panel=details at 1000px");
    if ((await page.locator(PANEL).getAttribute("data-mode")) !== "drawer") throw new Error("at 1000px the panel is not a drawer");
    const scrim = page.locator(".side-panel-scrim");
    if (!(await scrim.isVisible())) throw new Error("at 1000px the drawer has no scrim");
    const [aside, main] = [await page.locator(PANEL).boundingBox(), await page.locator("main#main").boundingBox()];
    if (Math.abs(aside.x + aside.width - (main.x + main.width)) > 1 || aside.x < main.x) throw new Error(`at 1000px the drawer does not lie over main: ${JSON.stringify({ aside, main })}`);
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-drawer-${cfg.name}.png`) });
    await scrim.click({ position: { x: 10, y: 10 } });
    await waitPanel(page, false, "a click on the scrim");
  } finally {
    await page.setViewportSize(saved);
  }
}

// Phones: the panel is the kit's sheet at full height with the same tabs, without "Open full width"; Esc closes it.
async function sheet(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  if (await page.locator(SHEET).count()) throw new Error("the panel opens by itself on a phone");
  await page.locator("main button.panel-toggle").click();
  await page.locator(`${SHEET} [role=tab]`).first().waitFor({ timeout: 10000 });
  const box = await page.locator(SHEET).boundingBox();
  if (!box || Math.round(box.width) !== cfg.viewport.width) throw new Error(`the panel's sheet is ${JSON.stringify(box)}, not the full width`);
  const found = await tabsOf(page, SHEET);
  if (found.all.join() !== "Threads,Ask,Details") throw new Error(`the panel's sheet has the tabs ${found.all.join(", ")}`);
  if (await page.locator(`${SHEET} button[aria-label='Open full width']`).count()) throw new Error("the panel's sheet offers Open full width");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`the panel's sheet scrolls the page sideways by ${wide}px`);
  await page.waitForTimeout(600);
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-sheet-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
  await page.locator(SHEET).waitFor({ state: "detached", timeout: 5000 });
}

// Closed by default (a first visit gets the whole width), also at 1000; the viewer's choice is remembered per
// page kind, and above 1100px it opens again where it was left open.
async function defaults(page, cfg, ctx) {
  await withStored(page, ctx, ["home"], async () => {
    await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
    if (await isOpen(page)) throw new Error("Home's panel is open by default at 1280");
    const saved = page.viewportSize();
    await page.locator("button.panel-toggle").first().click();
    await waitPanel(page, true, "the header's panel toggle");
    try {
      await page.setViewportSize({ width: 1000, height: saved.height });
      await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
      if (await isOpen(page)) throw new Error("Home's panel opens by itself at 1000px");
    } finally {
      await page.setViewportSize(saved);
    }
    await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
    if (!(await isOpen(page))) throw new Error("Home's panel does not open again after the viewer opened it");
    await page.locator(`${PANEL} button[aria-label='Close the panel']`).click();
    await waitPanel(page, false, "Close the panel");
    await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
    if (await isOpen(page)) throw new Error("Home's panel opens again after the viewer closed it");
    // the choice is the home kind's: the studies list (kind list) is not touched by it
    const stored = await page.evaluate(() => localStorage.getItem("cosmos.panel.home"));
    if (stored === null) throw new Error("closing Home's panel stores no choice for its kind");
  });
}

// Pinning a run (its page's pin) lists it in the sidebar without a reload; unpinning takes it away again.
async function pinned(page, cfg, ctx) {
  const shell = async () => ({
    names: (await page.locator("nav.app-nav .app-pinned-run:not(.app-pinned-all) .app-pinned-name").allInnerTexts()).map((t) => t.trim()),
    all: ((await page.locator("nav.app-nav .app-pinned-all").allInnerTexts())[0] ?? "").trim(),
  });
  await open(page, ctx, `/runs/${ctx.ids.roll}`, "main h1");
  const toggle = page.locator(".run-pin-toggle");
  await toggle.waitFor({ timeout: 10000 });
  const name = (await page.locator("main h1").first().innerText()).trim();
  const was = (await toggle.getAttribute("aria-pressed")) === "true";
  const before = await shell();
  try {
    await toggle.click();
    await page.waitForFunction(([w]) => document.querySelector(".run-pin-toggle")?.getAttribute("aria-pressed") === String(!w), [was], { timeout: 10000 });
    await page.waitForTimeout(800);
    const after = await shell();
    const changed = after.names.join() !== before.names.join() || after.all !== before.all;
    if (!changed) throw new Error(`${was ? "unpinning" : "pinning"} ${name} leaves the sidebar's Pinned as it was: ${JSON.stringify(before)}`);
    if (!was && !after.names.includes(name) && after.all === before.all) throw new Error(`the pinned run ${name} is not in the sidebar: ${JSON.stringify(after)}`);
  } finally {
    await toggle.click().catch(() => undefined);
    await page.waitForTimeout(500);
  }
}

// `div.app` carries data-reading on a sample page (the rail, the still sky) and not on Home.
async function reading(page, cfg, ctx) {
  const sample = ctx.ids.rollSample ?? ctx.ids.sample;
  await open(page, ctx, `/samples/${sample}`, "main h1, [id^=msg-]");
  if (!(await page.locator("div.app[data-reading]").count())) throw new Error("a sample page's div.app has no data-reading");
  await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
  if (await page.locator("div.app[data-reading]").count()) throw new Error("Home's div.app has data-reading");
}

// Home's Agents block heads the Threads tab: "Agents" with All, then up to three agents (avatar, name, activity
// and one line), each linking to its page; not drawn when no agent is switched on.
async function agentsBlock(page, cfg, ctx) {
  const agents = ctx.mock
    ? 3
    : await page
        .context()
        .request.get(`${ctx.base}/api/projects/${encodeURIComponent(ctx.ids.project)}/shell`)
        .then((r) => r.json())
        .then((s) => s.agents.filter((a) => a.activity !== "off").length);
  await open(page, ctx, `/p/${ctx.ids.project}?panel=threads`, "main .home-runs");
  await waitPanel(page, true, "?panel=threads");
  const block = page.locator(`${PANEL} section.home-agents`);
  if (!agents) {
    await page.waitForTimeout(500);
    if (await block.count()) throw new Error("Home's Agents block shows with no agent switched on");
    return;
  }
  await block.locator("a.home-agent").first().waitFor({ timeout: 10000 });
  if ((await block.locator("h3").first().textContent()).trim() !== "Agents") throw new Error("Home's Agents block is not headed Agents");
  const all = block.getByRole("link", { name: "All", exact: true });
  if ((await all.getAttribute("href")) !== `/p/${ctx.ids.project}/agents`) throw new Error(`the Agents block's All links ${await all.getAttribute("href")}`);
  const rows = await block.locator("a.home-agent").evaluateAll((els) =>
    els.map((a) => ({ href: a.getAttribute("href"), name: a.querySelector(".home-agent-name")?.textContent.trim(), activity: a.querySelector(".home-agent-activity")?.textContent.trim(), avatar: !!a.querySelector(".avatar-agent") })),
  );
  if (rows.length !== Math.min(3, agents)) throw new Error(`the Agents block lists ${rows.length} agents, not ${Math.min(3, agents)}`);
  const bad = rows.filter((r) => !r.name || !r.activity || !r.avatar || !r.href?.startsWith(`/p/${ctx.ids.project}/agents/`));
  if (bad.length) throw new Error(`Agents block rows without a name, activity, avatar or link: ${JSON.stringify(bad)}`);
  // it comes before the threads' list in the tab
  const first = await page.evaluate((sel) => {
    const body = document.querySelector(`${sel} .side-panel-body`);
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    return !!walk.nextNode()?.parentElement?.closest("section.home-agents");
  }, PANEL);
  if (!first) throw new Error("the Agents block does not head the Threads tab");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-agents-${cfg.name}.png`) });
}

// ------------------------------------------------------------------ the panel's width and message peeks

const HANDLE = `${PANEL} > .column-handle`;

/** A context of its own beside `page`'s (same theme), at `viewport`, with `init(arg)` before every page. */
async function sideContext(page, cfg, { viewport = cfg.viewport, init, arg, ...options } = {}) {
  const { name, ...base } = cfg;
  const context = await checkContext(page.context().browser(), { ...base, viewport, ...options, storageState: await page.context().storageState() });
  if (init) await context.addInitScript(init, arg);
  return context;
}

const box = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { width: Math.round(el.getBoundingClientRect().width), content: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
}, sel);

const handleNow = (page) => page.evaluate((sel) => {
  const h = document.querySelector(sel);
  return h ? { role: h.getAttribute("role"), label: h.getAttribute("aria-label"), now: Number(h.getAttribute("aria-valuenow")), min: Number(h.getAttribute("aria-valuemin")), max: Number(h.getAttribute("aria-valuemax")) } : null;
}, HANDLE);

/** The panel's width after a key on its focused handle. */
async function key(page, k) {
  await page.keyboard.press(k);
  return (await box(page, PANEL)).width;
}

/** Above 1100px on a sample page: the panel's handle (spec 14 §2.7), by pointer and by keys, kept and reset. */
async function columnHandle(page, cfg, ctx) {
  const sample = `/samples/${ctx.ids.rollSample ?? ctx.ids.sample}`;
  const context = await sideContext(page, cfg, { init: () => localStorage.setItem("cosmos.panel.sample", "open") });
  try {
    const p = await context.newPage();
    await open(p, ctx, sample, "main h1, [id^=msg-]");
    await p.locator(HANDLE).waitFor({ timeout: 15000 });
    let h = await handleNow(p);
    const w0 = (await box(p, PANEL)).width;
    if (h.role !== "separator" || h.label !== "Side panel width") throw new Error(`the panel's handle is ${h.role} ${JSON.stringify(h.label)}, not the separator \`Side panel width\``);
    if (h.now !== 440 || w0 !== 440 || h.min !== 360) throw new Error(`the sample page's panel opens ${w0} wide (valuenow ${h.now}, valuemin ${h.min}), not 440 from 360`);
    const main0 = (await box(p, "#main")).width;
    const hb = await p.locator(HANDLE).boundingBox();
    const y = hb.y + Math.min(hb.height / 2, 300);
    await p.mouse.move(hb.x + hb.width / 2, y);
    await p.mouse.down();
    await p.mouse.move(hb.x + hb.width / 2 - 120, y, { steps: 12 });
    await p.mouse.up();
    const w1 = (await box(p, PANEL)).width;
    const main1 = (await box(p, "#main")).width;
    if (Math.abs(w1 - (w0 + 120)) > 1 || Math.abs(main1 - (main0 - 120)) > 1) throw new Error(`a 120px drag to the left: the panel ${w0} -> ${w1}, #main ${main0} -> ${main1}`);
    await p.reload();
    await p.locator(HANDLE).waitFor({ timeout: 15000 });
    if ((await box(p, PANEL)).width !== w1) throw new Error(`after a reload the panel is ${(await box(p, PANEL)).width} wide, not the ${w1} it was given`);
    await p.locator(HANDLE).dblclick();
    if ((await box(p, PANEL)).width !== 440) throw new Error(`a double-click on the handle leaves the panel ${(await box(p, PANEL)).width} wide, not 440`);

    // the keys
    await p.locator(HANDLE).focus();
    await key(p, "ArrowLeft");
    if ((await key(p, "ArrowLeft")) !== 472) throw new Error(`ArrowLeft twice from 440 gives ${(await box(p, PANEL)).width}, not 472`);
    if ((await key(p, "Shift+ArrowLeft")) !== 536) throw new Error(`Shift+ArrowLeft from 472 gives ${(await box(p, PANEL)).width}, not 536`);
    const altKept = await p.evaluate((sel) => document.querySelector(sel).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true })), HANDLE);
    if (!altKept || (await box(p, PANEL)).width !== 536) throw new Error("Alt+ArrowLeft on the panel's handle is taken from the browser");
    if ((await key(p, "Home")) !== 360) throw new Error(`Home gives the panel ${(await box(p, PANEL)).width}, not 360`);
    const end = await key(p, "End");
    h = await handleNow(p);
    const main = await box(p, "#main");
    if (end !== h.max || h.max > 960 || main.content < 480) throw new Error(`End gives the panel ${end} (valuemax ${h.max}, at most 960) and #main's content ${Math.round(main.content)} (at least 480)`);
    await key(p, "Enter");

    // Escape during a drag puts the width back and keeps the panel open
    await key(p, "Shift+ArrowLeft");
    const stored = (await box(p, PANEL)).width;
    const b2 = await p.locator(HANDLE).boundingBox();
    await p.mouse.move(b2.x + b2.width / 2, y);
    await p.mouse.down();
    await p.mouse.move(b2.x + b2.width / 2 - 100, y, { steps: 6 });
    await p.waitForFunction(([sel, w]) => Math.round(document.querySelector(sel).getBoundingClientRect().width) > w, [PANEL, stored], { timeout: 15000 });
    await p.keyboard.press("Escape");
    await p.mouse.up();
    if ((await box(p, PANEL)).width !== stored || !(await isOpen(p))) throw new Error(`Escape during a drag leaves the panel ${(await isOpen(p)) ? `${(await box(p, PANEL)).width} wide, not ${stored}` : "closed"}`);

    // full width has no handle; back at the side, the stored width
    await p.getByRole("button", { name: "Open full width", exact: true }).click();
    await p.locator(HANDLE).waitFor({ state: "detached", timeout: 15000 }).catch(() => undefined);
    if (await p.locator(HANDLE).count()) throw new Error("the full-width panel has a handle");
    await p.getByRole("button", { name: "Return to the side", exact: true }).click();
    await p.locator(HANDLE).waitFor({ timeout: 15000 });
    await p.waitForFunction(([sel, w]) => Math.round(document.querySelector(sel).getBoundingClientRect().width) === w, [PANEL, stored], { timeout: 15000 }).catch(() => undefined);
    if ((await box(p, PANEL)).width !== stored) throw new Error(`\`Return to the side\` brings the panel back ${(await box(p, PANEL)).width} wide, not ${stored}`);
    await p.locator(HANDLE).focus();
    await key(p, "Enter");
  } finally {
    await context.close();
  }

  // storage that throws: a drag still resizes, and nothing is logged as an error
  const blocked = await sideContext(page, cfg, {
    init: () => {
      const throws = () => {
        throw new DOMException("blocked", "SecurityError");
      };
      Storage.prototype.setItem = throws;
      Storage.prototype.getItem = throws;
    },
  });
  try {
    const p = await blocked.newPage();
    const errors = [];
    p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    p.on("pageerror", (err) => errors.push(err.message));
    await open(p, ctx, sample, "main h1, [id^=msg-]");
    if (!(await isOpen(p))) {
      await p.keyboard.press(`${await modifier(p)}+j`);
      await waitPanel(p, true, "⌘J with storage blocked");
    }
    await p.locator(HANDLE).waitFor({ timeout: 15000 });
    const w0 = (await box(p, PANEL)).width;
    const hb = await p.locator(HANDLE).boundingBox();
    await p.mouse.move(hb.x + hb.width / 2, hb.y + 200);
    await p.mouse.down();
    await p.mouse.move(hb.x + hb.width / 2 - 80, hb.y + 200, { steps: 8 });
    await p.mouse.up();
    if ((await box(p, PANEL)).width !== w0 + 80) throw new Error(`with storage blocked a drag of 80 leaves the panel ${(await box(p, PANEL)).width}, not ${w0 + 80}`);
    if (errors.length) throw new Error(`with storage blocked the console has errors: ${errors.slice(0, 2).join(" | ")}`);
  } finally {
    await blocked.close();
  }

  // at 1000 (the drawer) no handle shows
  const narrow = await sideContext(page, cfg, { viewport: { width: 1000, height: cfg.viewport.height } });
  try {
    const p = await narrow.newPage();
    await open(p, ctx, sample, "main h1, [id^=msg-]");
    await p.keyboard.press(`${await modifier(p)}+j`);
    await waitPanel(p, true, "⌘J at 1000");
    if (await handleShown(p)) throw new Error("the drawer at 1000 shows a column handle");
  } finally {
    await narrow.close();
  }
}

/** With the panel open the pages' heads keep their rows: at 1280 with the panel stored at 760 (its widest there) the
 * sample's crumbs are one line ending in its place, and at 1440 the run's crumbs sit level with its name. */
async function heads(page, cfg, ctx) {
  const narrow = await sideContext(page, cfg, { viewport: { width: 1280, height: cfg.viewport.height }, init: () => {
    localStorage.setItem("cosmos.panel.sample", "open");
    localStorage.setItem("cosmos.column.panel", "760");
  } });
  try {
    const p = await narrow.newPage();
    await open(p, ctx, `/samples/${ctx.ids.rollSample ?? ctx.ids.sample}`, "main h1, [id^=msg-]");
    await p.locator(HANDLE).waitFor({ timeout: 15000 });
    await p.locator(".sample-head .sample-crumb-pos").waitFor({ timeout: 15000 });
    const c = await p.evaluate(() => {
      const el = document.querySelector(".sample-head .crumbs");
      return { h: Math.round(el.getBoundingClientRect().height), text: el.textContent.trim(), panel: Math.round(document.querySelector("aside.side-panel").getBoundingClientRect().width) };
    });
    const max = (await handleNow(p)).max;
    if (c.panel !== Math.min(760, max)) throw new Error(`the sample page's panel stored at 760 opens ${c.panel} wide, not ${Math.min(760, max)}`);
    if (c.h !== 18 || !/Sample \d+ of \d+$/.test(c.text)) throw new Error(`with the panel at 760 the sample's crumbs are ${c.h}px high (not one 18px line) and read ${JSON.stringify(c.text.slice(-40))}`);
  } finally {
    await narrow.close();
  }
  const wide = await sideContext(page, cfg, { viewport: { width: 1440, height: cfg.viewport.height }, init: () => localStorage.setItem("cosmos.panel.run", "open") });
  try {
    const p = await wide.newPage();
    await open(p, ctx, `/runs/${ctx.ids.roll}`, ".run-title-row h1");
    await p.locator(PANEL).waitFor({ timeout: 15000 });
    const tops = await p.evaluate(() => [".run-crumbs", ".run-title-row h1"].map((s) => document.querySelector(s).getBoundingClientRect().top));
    if (Math.abs(tops[0] - tops[1]) > 2) throw new Error(`at 1440 with the panel open the run's crumbs are at ${Math.round(tops[0])} and its name at ${Math.round(tops[1])}, not level`);
  } finally {
    await wide.close();
  }
}

const handleShown = (page) => page.evaluate(() => [...document.querySelectorAll(".column-handle")].some((h) => getComputedStyle(h).display !== "none" && h.getBoundingClientRect().width > 0));

/** At 390: the sheet has no handle. */
async function sheetHandle(page, cfg, ctx) {
  await open(page, ctx, `/samples/${ctx.ids.rollSample ?? ctx.ids.sample}`, "main h1, [id^=msg-]");
  await page.keyboard.press(`${await modifier(page)}+j`);
  await page.locator(SHEET).waitFor({ timeout: 15000 }).catch(() => undefined);
  if (await handleShown(page)) throw new Error("the panel's sheet at 390 shows a column handle");
  await page.keyboard.press("Escape");
}

// The mock's thread with an agent's answer citing messages (web/src/mock/threads.ts).
const MSG_THREAD = "/runs/k7q2m4xa?panel=threads&thread=message:101:branch-1:14";
const MSG_CHIP = 'a.cite-chip[href="/samples/101?branch=branch-1#msg-9"]';
const MSG_CHIP_2 = 'a.cite-chip[href="/samples/101?branch=branch-2#msg-7"]';
const MSG_REPLY = "Compare [#12](/samples/101?branch=branch-1#msg-12) with the post [#4](/samples/101?branch=branch-1&kind=channel#msg-4).";

/** The message card now: its size, loading, text and what in it takes focus. */
const messageCard = (page) => page.evaluate(() => {
  const c = document.querySelector(".peek");
  if (!c) return null;
  const r = c.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const cs = getComputedStyle(c);
  const pad = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"].reduce((n, k) => n + parseFloat(cs[k]), 0);
  const t = c.querySelector(".peek-message-text");
  const lines = t ? { h: t.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(t).lineHeight) } : null;
  return { count: document.querySelectorAll(".peek").length, w: r.width, h: r.height, pad, lines, role: c.getAttribute("role"), message: !!c.querySelector(".peek-message"), loading: !!c.querySelector(".peek-loading"), text: c.innerText.trim(), focusable: c.querySelectorAll("a, button, input, select, textarea, [tabindex]").length, onTop: !!top && c.contains(top), inSheet: !!c.closest("dialog.panel-sheet[open]") };
});

/** Hover `sel` from outside, after the warm window, so the hover intent applies. */
async function hoverChip(page, sel) {
  const chip = page.locator(sel).first();
  await chip.scrollIntoViewIfNeeded();
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 });
  await page.waitForTimeout(350); // past the 300ms warm window, so the next card waits for the hover intent
  const b = await chip.boundingBox();
  await page.mouse.move(b.x + Math.min(6, b.width / 2), b.y + b.height / 2);
}

const landed = (page) => page.waitForFunction(() => document.querySelector(".peek") && !document.querySelector(".peek .peek-loading"), null, { timeout: 15000 });

/** Above 1100px on the mock: a message citation in an agent's answer peeks at the message. */
async function messagePeeks(page, cfg, ctx) {
  if (!ctx.mock) return;
  const context = await sideContext(page, cfg, {
    init: () => {
      window.__peekLoads = 0;
      new MutationObserver((list) => {
        for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches(".peek-loading") || n.querySelector(".peek-loading"))) window.__peekLoads += 1;
      }).observe(document, { childList: true, subtree: true });
    },
  });
  try {
    const p = await context.newPage();
    await open(p, ctx, `${MSG_THREAD}&mock_slow=1`, `${PANEL} ${MSG_CHIP}`);
    await hoverChip(p, MSG_CHIP);
    await p.waitForSelector(".peek .peek-loading", { timeout: 15000 });
    const loading = await messageCard(p);
    if (loading.count !== 1 || !loading.message || loading.role !== "tooltip" || loading.focusable) throw new Error(`a message citation's hover shows ${loading.count} card(s), ${loading.message ? "" : "no .peek-message, "}role ${loading.role}, ${loading.focusable} focusable`);
    const shapes = await p.evaluate(() => [getComputedStyle(document.querySelector(".peek")).backgroundColor, ...[...document.querySelectorAll(".peek .peek-loading .skeleton")].map((e) => getComputedStyle(e).backgroundColor)]);
    if (shapes.length < 2 || shapes.slice(1).some((c) => c === shapes[0] || c === "rgba(0, 0, 0, 0)")) throw new Error(`the loading message card's shapes are ${JSON.stringify(shapes.slice(1))} on a card of ${shapes[0]}: not drawn`);
    await landed(p);
    const text = await messageCard(p);
    // one width; as tall as the head and the text, at most six lines (#msg-9 is two)
    if (Math.abs(text.w - loading.w) > 0.5) throw new Error(`the message card is ${loading.w} wide loading and ${text.w} with its text`);
    if (!text.lines) throw new Error("the message card shows no text");
    if (text.h > 20 + 8 + 6 * text.lines.lh + text.pad + 0.5) throw new Error(`the message card is ${text.h} high, more than the head and six lines`);
    if (text.h - text.pad > 20 + 8 + text.lines.h + 1) throw new Error(`the short message's card is ${text.h} high for ${text.lines.h} of text`);
    if (text.focusable) throw new Error("the message card holds a control");

    // a second hover: the text at once from the page's cache
    const loads = await p.evaluate(() => window.__peekLoads);
    await hoverChip(p, MSG_CHIP);
    await p.waitForSelector(".peek", { timeout: 15000 });
    const again = await messageCard(p);
    if (again.loading || (await p.evaluate(() => window.__peekLoads)) !== loads) throw new Error("a second hover on the same citation loads the message again");
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
    if (await p.locator(".peek").count()) throw new Error("Escape leaves the message card open");

    // leaving before the text lands closes the card, and the next hover loads again
    await hoverChip(p, MSG_CHIP_2);
    await p.waitForSelector(".peek .peek-loading", { timeout: 15000 });
    await p.mouse.move(1, 1);
    await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
    if (await p.locator(".peek").count()) throw new Error("leaving a loading message card leaves it open");
    await hoverChip(p, MSG_CHIP_2);
    await p.waitForSelector(".peek .peek-loading", { timeout: 15000 }).catch(() => undefined);
    if (!(await messageCard(p))?.loading) throw new Error("after leaving a loading card the next hover does not load again");
    await landed(p);

    // a scroll closes it: the panel's own scroll where it scrolls, else the page's
    await p.evaluate((sel) => {
      for (let e = document.querySelector(sel); e; e = e.parentElement) {
        if (e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e.scrollBy(0, 40);
      }
      return window.scrollBy(0, 40);
    }, MSG_CHIP_2);
    await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
    if (await p.locator(".peek").count()) throw new Error("a scroll leaves the message card open");

    // an auditor-written message and a post the auditor rewrote say so
    const reply = p.locator(`${PANEL} textarea[placeholder="Reply, or @ an agent"]`).first();
    await reply.fill(MSG_REPLY);
    await p.locator(`${PANEL} button.composer-send[aria-label="Send"]`).first().click();
    for (const [href, words] of [
      ["/samples/101?branch=branch-1#msg-12", "auditor as pm"],
      ["/samples/101?branch=branch-1&kind=channel#msg-4", "Auditor rewrite"],
    ]) {
      const sel = `${PANEL} a.cite-chip[href="${href}"]`;
      await p.locator(sel).first().waitFor({ timeout: 15000 });
      await hoverChip(p, sel);
      await landed(p);
      const c = await messageCard(p);
      if (!c.text.includes(words)) throw new Error(`the card of ${href} does not say \`${words}\` (${JSON.stringify(c.text.slice(0, 80))})`);
      if (c.lines && c.h > 20 + 8 + 6 * c.lines.lh + c.pad + 0.5) throw new Error(`the card of ${href} is ${c.h} high, more than the head and six lines`);
    }

    // a click opens the message and leaves no card
    await hoverChip(p, MSG_CHIP);
    await landed(p);
    await p.locator(MSG_CHIP).first().click();
    await p.waitForURL((u) => `${u.pathname}${u.search}${u.hash}` === "/samples/101?branch=branch-1#msg-9", { timeout: 15000 }).catch(() => undefined);
    if (!p.url().endsWith("/samples/101?branch=branch-1#msg-9")) throw new Error(`a message citation clicked with its card open goes to ${p.url().replace(ctx.base, "")}`);
    if (await p.locator(".peek").count()) throw new Error("a card stays after following a message citation");

    // a message that cannot be read
    await open(p, ctx, `${MSG_THREAD}&mock_missing=1`, `${PANEL} ${MSG_CHIP}`);
    await hoverChip(p, MSG_CHIP);
    await landed(p);
    const missing = (await messageCard(p)).text;
    if (missing !== "Message not available") throw new Error(`a missing message's card reads ${JSON.stringify(missing)}, not \`Message not available\``);
  } finally {
    await context.close();
  }
}

/** The message card and its citation now: the card's edges, the chip's, and the window's height. */
const cardAndChip = (page, sel) => page.evaluate((s) => {
  const c = document.querySelector(".peek")?.getBoundingClientRect();
  const a = document.querySelector(s).getBoundingClientRect();
  return { card: c && { top: c.top, bottom: c.bottom }, chip: { top: a.top, bottom: a.bottom }, room: window.innerHeight, loading: !!document.querySelector(".peek .peek-loading") };
}, sel);

/** Above 1100px on the mock: near the window's bottom a message card stands above its citation from the first, and stays. */
async function peekSide(page, cfg, ctx) {
  if (!ctx.mock) return;
  const context = await sideContext(page, cfg);
  try {
    const p = await context.newPage();
    for (const [flag, what] of [["", "the message"], ["&mock_missing=1", "`Message not available`"]]) {
      await p.setViewportSize(cfg.viewport);
      await open(p, ctx, `${MSG_THREAD}&mock_slow=1${flag}`, `${PANEL} ${MSG_CHIP}`);
      // a window that ends just under the citation: no card fits below it
      await p.locator(MSG_CHIP).first().scrollIntoViewIfNeeded();
      const at = (await cardAndChip(p, MSG_CHIP)).chip;
      await p.setViewportSize({ width: cfg.viewport.width, height: Math.ceil(at.bottom) + 40 });
      await hoverChip(p, MSG_CHIP);
      await p.waitForSelector(".peek .peek-loading", { timeout: 15000 });
      const before = await cardAndChip(p, MSG_CHIP);
      if (before.room - before.chip.bottom > 60) throw new Error(`the citation stands ${before.room - before.chip.bottom}px over the window's bottom: the check needs it under 60`);
      if (before.card.bottom > before.chip.top) throw new Error(`with ${before.room - before.chip.bottom}px under the citation the loading card stands below it (${before.card.top} to ${before.card.bottom}, the window ends at ${before.room})`);
      await landed(p);
      const after = await cardAndChip(p, MSG_CHIP);
      if (after.card.bottom > after.chip.top) throw new Error(`the card moved below its citation when ${what} landed`);
      const gap = [before, after].map((s) => s.chip.top - s.card.bottom);
      if (Math.abs(gap[0] - gap[1]) > 0.5 || gap[0] < 0 || gap[0] > 8) throw new Error(`the card stands ${gap[0]}px over its citation loading and ${gap[1]}px with ${what}`);
      if (after.card.top < 0) throw new Error(`the card with ${what} starts ${-after.card.top}px above the window`);
      await p.keyboard.press("Escape");
    }
  } finally {
    await context.close();
  }
}

/** At 390 on the mock: a tap opens the message and no card; with a mouse the card shows on top in the sheet. */
async function sheetPeek(page, cfg, ctx) {
  if (!ctx.mock) return;
  await open(page, ctx, MSG_THREAD, `${SHEET} ${MSG_CHIP}`);
  await page.evaluate(() => {
    window.__peekSeen = 0;
    new MutationObserver(() => document.querySelector(".peek") && (window.__peekSeen += 1)).observe(document.body, { childList: true, subtree: true });
  });
  const chip = page.locator(MSG_CHIP).first();
  await chip.scrollIntoViewIfNeeded();
  await chip.tap();
  await page.waitForURL((u) => u.hash === "#msg-9", { timeout: 15000 }).catch(() => undefined);
  if (!page.url().endsWith("#msg-9")) throw new Error(`a tapped message citation goes to ${page.url().replace(ctx.base, "")}`);
  if (await page.evaluate(() => window.__peekSeen)) throw new Error("a tap on a message citation shows a card");

  const mouse = await sideContext(page, cfg, { isMobile: false, hasTouch: false });
  try {
    const p = await mouse.newPage();
    await open(p, ctx, MSG_THREAD, `${SHEET} ${MSG_CHIP}`);
    await hoverChip(p, MSG_CHIP);
    await landed(p);
    const c = await messageCard(p);
    if (!c.inSheet || !c.onTop) throw new Error(`at 390 with a mouse the message card is ${c.inSheet ? "" : "outside the sheet and "}${c.onTop ? "on top" : "under something"}`);
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
    if (await p.locator(".peek").count()) throw new Error("Escape in the sheet leaves the message card");
    if (!(await p.locator(SHEET).count())) throw new Error("Escape for the message card closes the sheet too");
  } finally {
    await mouse.close();
  }
}

// ------------------------------------------------------------------ command line: the mock build

/** Moves inside the app without a reload: the mock's state (a deleted agent) lives in the page. */
async function route(page, url) {
  await page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, url);
}

// Deleting an agent (spec 15 §2.13, §4.18), on the mock build only: on a stack it would take away the agent the
// other modules use. The next check's `goto` loads the mock again, so nothing is left behind.
async function deletedAgent(page, cfg, ctx) {
  if (!ctx.mock) return;
  const phone = cfg.viewport.width <= 720;
  const p = `/p/${ctx.ids.project}`;
  const handle = "vera";
  await open(page, ctx, `${p}/agents/${handle}`, ".agent-page .agent-aside-section");
  const titles = await page.locator(".agent-page details.agent-aside-section > summary").evaluateAll((els) => els.map((el) => el.textContent.trim()));
  if (titles.at(-1) !== "Delete" || titles.at(-2) !== "Switch off") throw new Error(`the agent page's disclosures end ${JSON.stringify(titles.slice(-2))}, not Switch off, Delete`);
  const fold = page.locator(".agent-page details.agent-aside-section", { has: page.locator("summary", { hasText: /^\s*Delete\s*$/ }) });
  if (await fold.evaluate((el) => el.open)) throw new Error("the Delete disclosure is open before anyone opens it");
  await fold.locator("summary").click();
  const button = fold.getByRole("button", { name: `Delete @${handle}`, exact: true });
  await button.waitFor({ timeout: 5000 });
  await button.scrollIntoViewIfNeeded();
  if (!(await fold.textContent()).includes("What it wrote stays under its name.")) throw new Error("the Delete disclosure does not say what stays");
  if (phone && (await button.boundingBox()).height < 32) throw new Error("Delete is under 32px tall on a touch screen");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-delete-agent-${cfg.name}.png`) });

  // Cancel leaves it; the dialog names the agent and fits the screen
  await button.click();
  const dialog = page.getByRole("dialog", { name: `Delete @${handle}?` }).or(page.getByRole("alertdialog", { name: `Delete @${handle}?` }));
  await dialog.waitFor({ timeout: 5000 });
  const box = await dialog.boundingBox();
  const { width, height } = page.viewportSize();
  if (box.x < 0 || box.y < 0 || box.x + box.width > width + 0.5 || box.y + box.height > height + 0.5) throw new Error(`the Delete dialog leaves the screen: ${JSON.stringify(box)}`);
  if (!(await dialog.textContent()).includes("It leaves the project for good")) throw new Error("the Delete dialog does not say that it is for good");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-delete-agent-dialog-${cfg.name}.png`) });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 5000 });
  if (!new URL(page.url()).pathname.endsWith(`/agents/${handle}`)) throw new Error("Cancel left the agent's page");

  await button.click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForURL((u) => u.pathname === `${p}/agents`, { timeout: 10000 });
  await page.locator(".toast-message", { hasText: `Deleted @${handle}` }).waitFor({ timeout: 5000 });
  await page.locator(".agents-page .agent-card").first().waitFor({ timeout: 10000 });
  if (await page.locator(`.agents-page a[href$="/agents/${handle}"]`).count()) throw new Error(`the Agents list still shows @${handle}`);
  if (await sidewaysBy(page)) throw new Error("the Agents list scrolls sideways after a delete");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-delete-agent-after-${cfg.name}.png`) });

  if (!phone) {
    // its old answer keeps its name and its trace, reads deleted, and cannot be asked again or mentioned
    await route(page, `/runs/${ctx.ids.roll}?panel=threads&thread=${encodeURIComponent(`message:${ctx.ids.sample}:branch-1:14`)}`);
    const turn = page.locator(`${PANEL} .agent-turn`, { has: page.locator(".agent-turn-head", { hasText: "Vera" }) }).first();
    await turn.waitFor({ timeout: 15000 });
    const head = (await turn.locator(".agent-turn-head").innerText()).replace(/\s+/g, " ");
    if (!/· deleted\b/.test(head)) throw new Error(`a deleted agent's turn reads "${head}"`);
    if (!(await turn.locator(".trace-toggle").count())) throw new Error("a deleted agent's answer lost its trace");
    if (await turn.getByRole("button", { name: "Ask again" }).count()) throw new Error("a deleted agent's turn offers Ask again");
    if (await turn.getByRole("button", { name: "Reply" }).count()) throw new Error("a deleted agent's turn offers Reply");
    const composer = page.locator(`${PANEL} .thread-view form.composer textarea`);
    await composer.fill("@ve");
    await page.waitForTimeout(500);
    const offered = await page.locator("[role=listbox] [role=option]").evaluateAll((els) => els.map((el) => el.textContent));
    if (offered.some((text) => text.includes(`@${handle}`))) throw new Error(`the composer still offers @${handle}`);
    await composer.fill("");
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `panel-delete-agent-turn-${cfg.name}.png`) });
  }
  await route(page, `${p}/agents/${handle}`);
  await page.locator("main", { hasText: "Agent not found" }).waitFor({ timeout: 10000 });
}

async function sidewaysBy(page) {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
}

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const { mockDist, serve } = require("./mock.cjs");
  const only = arg("configs")?.split(",");
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "panel-mock"));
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
    ].filter(({ name }) => !only || only.includes(name))) {
      const context = await checkContext(browser, options);
      const page = await context.newPage();
      page.on("pageerror", (err) => problems.push(`${name}: page error: ${err.message}`));
      const found = [];
      await run(page, { name, ...options }, { base, out, ids: { project: "evals-lab", roll: "k7q2m4xa", study: "st4dy7ab", sample: 101 }, mock: true, timings: {}, problems: found });
      await context.close();
      problems.push(...found);
      console.log(`panel.cjs@${name}: ${found.length ? `${found.length} problem(s)` : "ok"}`);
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
