// Checks for the side panel's frame (spec 14 §2.7, §5.5): browser_check.cjs calls run() once per configuration.
//
// ⌘J / Ctrl+J opens and closes it; its tabs (Threads, Ask, Details; Details not shown where a page gives no
// section); `openPanel("details", id)` (a run's `#run-warnings` address) opening the Details tab on that section,
// open, in view and focused; `?panel=details` and `?panel=threads&thread=…` opening their tab, kept while it is
// open and removed when it closes; "Open full width" covering `main` and not the sidebar; Esc closing it, but not
// from a text field that holds text; closing setting `inert` and `data-closing` with focus back on its opener at
// once; a study shown by default with its panel not held, and held (a study the viewer reviews blind) showing the
// hold in Threads and Ask; a drawer over a scrim at
// 1000 and a sheet at 390 (no "Open full width"); open by default only above 1100px, and the viewer's choice
// remembered per page kind; a pinned run listed in the sidebar without a reload; `div.app[data-reading]` on a
// sample page and not on Home; Home's Agents block (`section.home-agents`, the Threads tab's lead) with up to three
// agents.
//
// Without a server: `node scripts/browser_checks/panel.cjs [--dist web/dist-mock] [--out DIR]` runs the same
// checks against the mock build at 1280 and 390 in both themes and exits 1 on a problem.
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
    ? [sheet, heldPanel, reading]
    : [chord, tabs, detailsTarget, params, fullWidth, escape, closing, heldPanel, drawer, defaults, pinned, reading, agentsBlock];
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

// Open by default only above 1100px (on Home), closed at 1000; the viewer's choice is remembered per page kind.
async function defaults(page, cfg, ctx) {
  await withStored(page, ctx, ["home"], async () => {
    await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
    if (!(await isOpen(page))) throw new Error("Home's panel is not open by default at 1280");
    const saved = page.viewportSize();
    try {
      await page.setViewportSize({ width: 1000, height: saved.height });
      await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
      if (await isOpen(page)) throw new Error("Home's panel opens by itself at 1000px");
    } finally {
      await page.setViewportSize(saved);
    }
    await open(page, ctx, `/p/${ctx.ids.project}`, "main .home-runs");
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

// ------------------------------------------------------------------ command line: the mock build

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const { mockDist, serve } = require("./mock.cjs");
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
    ]) {
      const context = await checkContext(browser, options);
      const page = await context.newPage();
      page.on("pageerror", (err) => problems.push(`${name}: page error: ${err.message}`));
      const found = [];
      await run(page, { name, ...options }, { base, out, ids: { project: "ma-auto-evals", roll: "k7q2m4xa", study: "st4dy7ab", sample: 101 }, mock: true, timings: {}, problems: found });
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
