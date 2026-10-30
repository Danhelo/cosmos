// UI refresh checks for the shell, lists, run, settings, admin and account pages (package B): the topbar and
// project strip heights on phones, header actions, the h1 edge, list rows above the fold. browser_check.cjs
// calls run() once per configuration.
//
// B1 (the shell): the header's scope (a project's switcher, pages and search only on that project's pages;
// "All projects" elsewhere), the phone topbar (at most 56px) and project strip (at most 44px, its open page
// fully in view), no sideways scroll with the switcher, Help, avatar menu or bell open, touch targets of 40px
// in the topbar on touch screens, the Help menu (the key overlay and the feedback dialog open from it, Esc
// closes them and focus goes back to Help), the site admin's attention row and dot, the settings sections as a
// select on phones, `/setup` sending a signed-in site admin to Site admin › Server once the server is claimed,
// and, at 1280, page titles that start at only two x positions.
"use strict";

const path = require("node:path");

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {
  const phone = cfg.viewport.width < 720;
  const checks = [scope, menus, helpMenu, attention, setupRedirect, ...(phone ? [phoneTopbar, settingsSelect, touchTargets] : [titleEdge])];
  for (const check of checks) {
    const t0 = Date.now();
    try {
      await check(page, cfg, ctx);
    } catch (err) {
      ctx.problems.push(`shell.cjs ${check.name}@${cfg.name}: ${err.message.split("\n")[0]}`);
      await page.screenshot({ path: path.join(ctx.out, `shell-${check.name}-failure-${cfg.name}.png`) }).catch(() => undefined);
    }
    ctx.timings[`shell.${check.name}@${cfg.name}`] = Date.now() - t0;
  }
}

async function open(page, ctx, url, selector = "main h1, main .empty-title") {
  await page.goto(`${ctx.base}${url}`);
  await page.waitForLoadState("networkidle");
  await page.locator(selector).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(200);
}

async function sideways(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function onScreen(page, locator, what) {
  const box = await locator.boundingBox();
  const width = page.viewportSize().width;
  if (!box || box.x < -0.5 || box.x + box.width > width + 0.5) throw new Error(`${what} leaves the screen: ${JSON.stringify(box)}`);
}

/** The switcher's label, whether the header has the project's pages and its search. */
async function header(page) {
  return {
    label: (await page.locator(".switcher > summary").getAttribute("aria-label")) ?? "",
    pages: await page.locator("header.topbar .topbar-nav, .project-strip").count(),
    search: await page.locator("header.topbar .header-search").count(),
  };
}

// A project's pages carry its switcher, pages and search; the others say "All projects"; the search page
// has no second search in the header.
async function scope(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  for (const url of [p, `/runs/${ctx.ids.roll}`, `${p}/settings/members`]) {
    await open(page, ctx, url);
    const h = await header(page);
    if (h.label.startsWith("All projects") || !h.pages || !h.search) throw new Error(`${url}: the header is not the project's (${JSON.stringify(h)})`);
  }
  await open(page, ctx, `${p}/search`);
  if ((await header(page)).search) throw new Error("the search page has a second search box in the header");
  for (const url of ["/", "/inbox", "/settings/tokens", "/admin"]) {
    await open(page, ctx, url);
    const h = await header(page);
    if (!h.label.startsWith("All projects") || h.pages || h.search) throw new Error(`${url}: the header shows a project (${JSON.stringify(h)})`);
  }
}

// The switcher, Help, the avatar menu and the bell: each opens on screen, without sideways scroll.
async function menus(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  for (const [what, summary, panel] of [
    ["the switcher", ".switcher > summary", ".switcher-menu"],
    ["the Help menu", ".help-menu > summary", ".help-menu .menu"],
    ["the avatar menu", ".user-menu > summary", ".user-menu .menu"],
    ["the bell", ".bell > summary", ".bell-menu"],
  ]) {
    await page.locator(summary).click();
    const box = page.locator(panel).first();
    // a panel is in the page while closed and gets its content once open: wait for the content
    await box.locator("a, button, [role=menuitem]").first().waitFor({ timeout: 10000 });
    await onScreen(page, box, what);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${what} open scrolls the page sideways by ${wide}px`);
    await page.screenshot({ path: path.join(ctx.out, `shell-${what.replace(/^the /, "").replace(/ /g, "-")}-${cfg.name}.png`) });
    // Esc closes it; failing that, its button does
    await page.keyboard.press("Escape");
    if (await page.locator(`${summary.replace(" > summary", "")}[open]`).count()) await page.locator(summary).click();
  }
}

/** Focus is on Help's summary (where a dialog opened from Help gives it back). */
async function focusOnHelp(page) {
  return page.evaluate(() => document.activeElement?.closest(".help-menu") !== null && document.activeElement?.tagName === "SUMMARY");
}

// Help: Keyboard shortcuts opens the key overlay and Send feedback the feedback dialog; Esc closes each and
// focus goes back to Help. The feedback dialog is the kit's: radius 10 (its top corners on a phone's sheet).
async function helpMenu(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  for (const [item, dialog] of [
    ["Keyboard shortcuts", "dialog.keys-dialog[open]"],
    ["Send feedback", "dialog.fb-dialog[open]"],
  ]) {
    await page.locator(".help-menu > summary").click();
    await page.locator(".help-menu .menu").getByRole("menuitem", { name: item }).click();
    const opened = page.locator(dialog);
    await opened.waitFor({ timeout: 10000 });
    if (item === "Send feedback") {
      const radius = await opened.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
      if (radius !== "10px") throw new Error(`the feedback dialog's corner is ${radius}, not 10px`);
      await page.screenshot({ path: path.join(ctx.out, `shell-help-feedback-${cfg.name}.png`) });
    }
    await page.keyboard.press("Escape");
    await page.waitForFunction((sel) => !document.querySelector(sel), dialog, { timeout: 5000 }).catch(() => undefined);
    if (await page.locator(dialog).count()) throw new Error(`Esc leaves ${item} open`);
    if (!(await focusOnHelp(page))) throw new Error(`after ${item} focus is not back on Help`);
    if (await page.locator(".help-menu[open]").count()) throw new Error(`Help stays open after ${item}`);
  }
}

// What waits for a site admin: the avatar's dot, Site admin's count in the avatar menu and the bell's row.
async function attention(page, cfg, ctx) {
  const me = await (await page.context().request.get(`${ctx.base}/api/me`)).json();
  if (me.site_role !== "site_admin") return;
  const waiting = (me.pending_requests ?? 0) + (me.new_feedback ?? 0);
  await open(page, ctx, "/inbox");
  const dot = await page.locator(".user-menu > summary .attention-dot").count();
  if (Boolean(dot) !== waiting > 0) throw new Error(`the avatar's dot is ${dot ? "shown" : "missing"} with ${waiting} waiting`);
  await page.locator(".bell > summary").click();
  await page.locator(".bell-menu").waitFor({ timeout: 10000 });
  const row = await page.locator(".bell-menu .bell-attention").count();
  if (Boolean(row) !== waiting > 0) throw new Error(`the bell's "Needs attention" row is ${row ? "shown" : "missing"} with ${waiting} waiting`);
  if (row) await page.screenshot({ path: path.join(ctx.out, `shell-bell-admin-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
}

// Once the server is claimed, /setup takes a signed-in site admin to Site admin › Server, the same steps.
async function setupRedirect(page, cfg, ctx) {
  const setup = await (await page.context().request.get(`${ctx.base}/api/setup`)).json();
  if (setup.open || !setup.user?.site_admin) return;
  await page.goto(`${ctx.base}/setup`);
  await page.waitForURL(/\/admin\/server$/, { timeout: 10000 });
  await page.locator(".setup-steps .setup-step").first().waitFor({ timeout: 15000 });
  if (!(await page.locator(".section-nav").count())) throw new Error("/admin/server is not in the site admin shell");
}

// Phones: the topbar is at most 56px and, on a project's pages, the strip at most 44px with its open page in view.
async function phoneTopbar(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  for (const url of [p, `${p}/interventions`, `${p}/settings/agents`, `/runs/${ctx.ids.roll}`]) {
    await open(page, ctx, url);
    const bar = await page.locator("header.topbar").boundingBox();
    if (!bar || bar.height > 56) throw new Error(`${url}: the topbar is ${bar?.height}px tall`);
    const strip = page.locator(".project-strip");
    const box = await strip.boundingBox();
    if (!box || box.height > 44) throw new Error(`${url}: the project strip is ${box?.height}px tall`);
    const active = await strip.locator("a[aria-current=page], a.active").first().boundingBox();
    if (!active || active.x < box.x - 0.5 || active.x + active.width > box.x + box.width + 0.5) {
      throw new Error(`${url}: the strip's open page is not fully in view (${JSON.stringify(active)} in ${JSON.stringify(box)})`);
    }
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
  }
  // the search opens over the topbar and closes back to its button
  await open(page, ctx, p);
  await page.locator(".search-toggle").click();
  await page.waitForFunction(() => document.activeElement?.id === "global-search", null, { timeout: 5000 });
  await page.screenshot({ path: path.join(ctx.out, `shell-search-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.classList.contains("search-toggle"), null, { timeout: 5000 });
  await page.screenshot({ path: path.join(ctx.out, `shell-strip-${cfg.name}.png`) });
}

// Phones: the settings sections are a select, and picking one opens it.
async function settingsSelect(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  await open(page, ctx, `${p}/settings`);
  const select = page.locator("main .section-nav select");
  await select.waitFor({ timeout: 10000 });
  await onScreen(page, select, "the settings sections select");
  const target = await select.locator("option", { hasText: "Members" }).getAttribute("value");
  await select.selectOption(target);
  await page.waitForURL(new RegExp(`${p}/settings/members$`), { timeout: 10000 });
  await page.locator("section[aria-labelledby=members-heading]").waitFor({ timeout: 10000 });
}

// Touch screens (hover: none): the topbar's buttons are at least 40px tall.
async function touchTargets(page, cfg, ctx) {
  if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) return;
  await open(page, ctx, `/p/${ctx.ids.project}`);
  // the brand mark is the link home, not one of the row's buttons
  const small = await page.$$eval("header.topbar summary, header.topbar button, header.topbar a", (els) =>
    els
      // a closed menu's items still have boxes in Chromium (its <details> content is only content-hidden)
      .filter((el) => !el.closest(".brand") && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
      .map((el) => ({ what: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24) || el.className, h: Math.round(el.getBoundingClientRect().height) }))
      .filter((t) => t.h < 40),
  );
  if (small.length) throw new Error(`topbar controls under 40px on a touch screen: ${JSON.stringify(small)}`);
}

// 1280: page titles start at only two x positions, with and without a left nav.
async function titleEdge(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  const urls = [
    "/",
    p,
    `${p}/interventions`,
    `${p}/search`,
    `${p}/settings`,
    `${p}/settings/members`,
    `/runs/${ctx.ids.roll}`,
    `/runs/${ctx.ids.roll}/compare`,
    "/inbox",
    "/settings/notifications",
    "/settings/connected-apps",
    "/settings/tokens",
    "/settings/feedback",
    "/admin",
    "/admin/users",
    "/admin/projects",
    "/admin/feedback",
    "/admin/server",
  ];
  const edges = new Map();
  for (const url of urls) {
    await open(page, ctx, url, "main h1");
    const box = await page.locator("main h1").first().boundingBox();
    const x = Math.round(box.x);
    edges.set(x, [...(edges.get(x) ?? []), url]);
  }
  if (edges.size > 2) throw new Error(`page titles start at ${edges.size} x positions: ${JSON.stringify(Object.fromEntries(edges))}`);
}

module.exports = { run };
