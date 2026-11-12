// UI refresh checks for the shell, lists, run, settings, admin and account pages (package B): the topbar and
// project strip heights on phones, header actions, the h1 edge, list rows above the fold. browser_check.cjs
// calls run() once per configuration.
//
// B1 (the shell): the header's scope (a project's switcher, pages and search only on that project's pages and
// only when the caller is in it; "All projects" elsewhere and on a project or run that is not there), the
// phone topbar (at most 56px, no Help: its items are in the avatar menu) and project strip (at most 44px, its
// open page fully in view), no sideways scroll with the switcher, Help, avatar menu or bell open, the avatar
// menu as one menu whose arrow keys reach Sign out, touch targets of 40px in the topbar (32px for the run page's
// actions) on touch screens, the Help menu (the key overlay and the feedback dialog open from it, Esc closes
// them and focus goes back to Help), where the key overlay says feedback is sent from, the site admin's
// attention row and dot, the focused shell's one theme control, the settings sections as a select on phones
// (General marked on any address that opens it), `/setup` sending a signed-in site admin to Site admin ›
// Server once the server is claimed, Site admin › GitHub App as a status page, the run's crumbs (its PR a
// chip, not a level) and its calm not-found page; at 1280, page titles that start at only two x positions, and at 768 and 1024 a topbar whose parts
// never overlap, every project page in view; wherever the search is a button (phones, 768, 1024), `/` opening
// the field with the caret in it and Escape going back to the button.
//
// Final review: the first Tab on a fresh load reaches the skip link (shown, its shadow only then), and a
// switch of data-theme to the other theme draws no text in its background's colour and loads nothing.
//
// B2 (the pages) and B3 (the score): the run page's header (at most three actions and one overflow; Compare…
// and ⋯ open on screen, ⋯ › Reproduce… and Upload manifest open their dialogs, Escape gives focus back),
// `#health` landing on the Health panel with its heading below the top bar and its samples opening in their
// level's queue, Colour by (score chips with a pass or a fail and no health glyph, the parameter kept and
// dropped), Compare runs' cell links (desktop; once per cell), the event search moving to the interventions
// page, a new API token shown once (focus on its Copy, then on the name after Done) and revoked through the
// confirmation (Escape keeps it); at 1280, Clear never alone on a row of the runs and interventions filter
// bars; on phones, the first run's row above 420px with "Filters (n)" after the title opening a sheet without
// sideways scroll, on the run page the Health panel above 300px and the first grid row above 1000px, and the
// grid never wider than its panel in any Colour by mode.
//
// The guide: Getting started (/guide) and Connect an agent (/guide/agents) open in the guide shell with their
// title, never scroll sideways, show each screenshot in the theme on screen (loaded, the other theme's hidden,
// swapped when data-theme flips, never drawn wider than it is) and give the MCP URL as this origin's /mcp with a copy button; the Help menu
// (the avatar menu on phones) links to Getting started; the welcome callout shows on the runs page until
// Dismiss, stays dismissed after a reload, and on a phone keeps the first run's row above 420px. These checks
// also run alone against the mock build: `node scripts/browser_checks/shell.cjs --guide [--dist DIR] [--out DIR]`.
// Alone, they also check the mock-only states: MCP off (`?mock_mcp=off`) and a newcomer in no project.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { checkContext } = require("./theme.cjs");

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx, only) {
  const phone = cfg.viewport.width < 720;
  const checks = only ?? [
    scope,
    missing,
    menus,
    helpMenu,
    overlayFeedback,
    attention,
    focusedShell,
    settingsGeneral,
    setupRedirect,
    githubApp,
    runCrumbs,
    runHeader,
    healthAnchor,
    colourBy,
    eventSearch,
    tokenOnce,
    skipLink,
    themeSwitch,
    ...GUIDE_CHECKS,
    ...(phone ? [phoneTopbar, threadsPhone, settingsSelect, touchTargets, runsFold, runFold, gridFits] : [titleEdge, tabletTopbar, compareCells, filterRow]),
  ];
  for (const check of checks) {
    const t0 = Date.now();
    try {
      await check(page, cfg, ctx);
    } catch (err) {
      ctx.problems.push(`shell.cjs ${check.name}@${cfg.name}: ${err.message.split("\n")[0]}`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-${check.name}-failure-${cfg.name}.png`) }).catch(() => undefined);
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

// A project the caller is not in and a run that is not there: "All projects", no project's pages or search
// (the header never claims the project opened last). On a page of its own, so their 404s are not the tour's.
async function missing(page, cfg, ctx) {
  const other = await page.context().newPage();
  try {
    for (const [url, title] of [
      ["/p/no-such-project", "Project not found."],
      ["/runs/no-such-run", "Run not found."],
    ]) {
      await open(other, ctx, url, "main .empty-title");
      const h = await header(other);
      if (!h.label.startsWith("All projects") || h.pages || h.search) throw new Error(`${url}: the header shows a project (${JSON.stringify(h)})`);
      const shown = (await other.locator("main .empty-title").first().textContent())?.trim();
      if (shown !== title) throw new Error(`${url} says "${shown}", not "${title}"`);
      if (await other.locator("main .error-box").count()) throw new Error(`${url} shows an error box`);
    }
  } finally {
    await other.close();
  }
}

// The switcher, Help, the avatar menu and the bell: each opens on screen, without sideways scroll.
async function menus(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  const phone = cfg.viewport.width < 720;
  if (phone && (await page.locator(".help-menu").count())) throw new Error("the phone topbar has the Help button");
  for (const [what, summary, panel] of [
    ["the switcher", ".switcher > summary", ".switcher-menu"],
    ...(phone ? [] : [["the Help menu", ".help-menu > summary", ".help-menu .menu"]]),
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
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-${what.replace(/^the /, "").replace(/ /g, "-")}-${cfg.name}.png`) });
    if (what === "the avatar menu") {
      // one menu: the arrow keys go from its first item down to Sign out
      const lists = await page.locator(".user-menu [role=menu]").count();
      if (lists !== 1) throw new Error(`the avatar menu has ${lists} menus, not one`);
      await box.locator("[role=menuitem]").first().focus();
      const seen = [];
      for (let i = 0; i < 12 && !seen.includes("Sign out"); i++) {
        seen.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""));
        await page.keyboard.press("ArrowDown");
      }
      if (!seen.includes("Sign out")) throw new Error(`the avatar menu's arrow keys never reach Sign out: ${seen.join(" > ")}`);
      // on a phone it has Help's feedback and docs
      if (phone && !(await box.getByRole("menuitem", { name: "Send feedback" }).count())) throw new Error("the phone's avatar menu has no Send feedback");
    }
    // Esc closes it; failing that, its button does
    await page.keyboard.press("Escape");
    if (await page.locator(`${summary.replace(" > summary", "")}[open]`).count()) await page.locator(summary).click();
  }
}

/** Focus is on the summary of `menu` (where a dialog opened from that menu gives it back). */
async function focusOn(page, menu) {
  return page.evaluate((sel) => document.activeElement?.closest(sel) !== null && document.activeElement?.tagName === "SUMMARY", menu);
}

// Help: Keyboard shortcuts opens the key overlay and Send feedback the feedback dialog; Esc closes each and
// focus goes back to Help. The feedback dialog is the kit's: radius 10 (its top corners on a phone's sheet).
// On a phone Send feedback is in the avatar menu, and focus goes back to the avatar.
async function helpMenu(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  const menu = cfg.viewport.width < 720 ? ".user-menu" : ".help-menu";
  for (const [item, dialog] of [
    ...(menu === ".help-menu" ? [["Keyboard shortcuts", "dialog.keys-dialog[open]"]] : []),
    ["Send feedback", "dialog.fb-dialog[open]"],
  ]) {
    await page.locator(`${menu} > summary`).click();
    await page.locator(`${menu} .menu`).getByRole("menuitem", { name: item }).click();
    const opened = page.locator(dialog);
    await opened.waitFor({ timeout: 10000 });
    if (item === "Send feedback") {
      const radius = await opened.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
      if (radius !== "10px") throw new Error(`the feedback dialog's corner is ${radius}, not 10px`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-help-feedback-${cfg.name}.png`) });
    }
    await page.keyboard.press("Escape");
    await page.waitForFunction((sel) => !document.querySelector(sel), dialog, { timeout: 5000 }).catch(() => undefined);
    if (await page.locator(dialog).count()) throw new Error(`Esc leaves ${item} open`);
    if (!(await focusOn(page, menu))) throw new Error(`after ${item} focus is not back on ${menu}`);
    if (await page.locator(`${menu}[open]`).count()) throw new Error(`${menu} stays open after ${item}`);
  }
}

// The key overlay says where feedback is sent from: Send feedback in the Help (?) menu, not the header's old
// Feedback button. The overlay's text is the reading package's (Shortcuts.tsx); once its build has
// openShortcutHelp() (the overlay opens on the `cosmos:shortcut-help` event) the wording must be the new one,
// before that a stale pointer is printed as a note.
async function overlayFeedback(page, cfg, ctx) {
  if (cfg.viewport.width < 720) return;
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  await page.evaluate(() => window.dispatchEvent(new Event("cosmos:shortcut-help")));
  const current = await page
    .locator("dialog.keys-dialog[open]")
    .waitFor({ timeout: 1500 })
    .then(() => true)
    .catch(() => false);
  if (!current) {
    await page.locator(".help-menu > summary").click();
    await page.locator(".help-menu .menu").getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  }
  const keys = page.locator("dialog.keys-dialog[open]");
  await keys.waitFor({ timeout: 10000 });
  const text = await keys.innerText();
  await page.keyboard.press("Escape");
  const right = /Send feedback/.test(text) && /Help/.test(text) && !/Feedback button in the header/.test(text);
  if (right) return;
  const what = `the key overlay points to "${(text.match(/[^.]*Feedback[^.]*\./) ?? [""])[0].trim()}", not Send feedback in the Help (?) menu`;
  if (current) throw new Error(what);
  console.log(`shell.cjs note@${cfg.name}: ${what} (Shortcuts.tsx, the reading package's)`);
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
  if (row) await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-bell-admin-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
}

// The focused shell (a project request; an app asking for access): one theme control, and the person's menu
// with who they are and Sign out only (no site admin, no theme, no attention dot).
async function focusedShell(page, cfg, ctx) {
  await open(page, ctx, "/projects/new", "main form, main h1");
  if ((await page.locator("header.topbar .theme-toggle").count()) !== 1) throw new Error("the focused shell has no theme button");
  if (await page.locator(".user-menu > summary .attention-dot").count()) throw new Error("the focused shell's avatar has the attention dot");
  await page.locator(".user-menu > summary").click();
  await page.locator(".user-menu [role=menuitem]").first().waitFor({ timeout: 10000 });
  const items = await page.locator(".user-menu [role=menuitem]").allInnerTexts();
  if (items.map((t) => t.trim()).join() !== "Sign out") throw new Error(`the focused shell's person menu offers ${items.join(", ")}`);
  if (await page.locator(".user-menu .theme-chooser").count()) throw new Error("the focused shell offers the theme twice");
  await page.keyboard.press("Escape");
}

// Plan 7.2's keyboard check: on a fresh load the first Tab reaches "Skip to content", which then shows on screen
// (and only then has its shadow: off screen the shadow bled into the top bar).
async function skipLink(page, cfg, ctx) {
  for (const url of [`/p/${ctx.ids.project}`, "/settings/tokens", "/inbox"]) {
    await open(page, ctx, url, "main h1, main .empty-title, table.table tbody tr");
    const hidden = await page.locator(".skip-link").first().evaluate((el) => getComputedStyle(el).boxShadow);
    if (hidden !== "none") throw new Error(`${url}: the hidden skip link casts a shadow (${hidden})`);
    // a fresh load: focus is on nothing yet
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Tab");
    const got = await page.evaluate(() => {
      const el = document.activeElement;
      const r = el?.getBoundingClientRect();
      return { skip: Boolean(el?.classList.contains("skip-link")), text: el?.textContent?.trim().slice(0, 40), top: r ? Math.round(r.top) : null };
    });
    if (!got.skip) throw new Error(`${url}: the first Tab reaches "${got.text}", not the skip link`);
    if (got.top === null || got.top < 0) throw new Error(`${url}: the focused skip link is off screen (top ${got.top})`);
  }
}

// Plan 7.2's theme check: after switching data-theme to the other theme, no text is drawn in the colour of the
// background under it, and the switch loads nothing (the themes are tokens, never separate assets).
async function themeSwitch(page, cfg, ctx) {
  const other = cfg.colorScheme === "dark" ? "light" : "dark";
  for (const url of [`/p/${ctx.ids.project}`, `/p/${ctx.ids.project}/settings`]) {
    await open(page, ctx, url, "main h1");
    const loaded = [];
    // the API polls on its own (the bell, a run that is parsing): only assets count
    const onRequest = (req) => {
      if (!new URL(req.url()).pathname.startsWith("/api/")) loaded.push(req.url());
    };
    const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    page.on("request", onRequest);
    try {
      await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), other);
      await page.waitForTimeout(300);
      const same = await page.evaluate(() => {
        const opaque = (el) => {
          for (let at = el; at; at = at.parentElement) {
            const bg = getComputedStyle(at).backgroundColor;
            if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
          }
          return getComputedStyle(document.body).backgroundColor;
        };
        const bad = [];
        for (const el of document.querySelectorAll("body *")) {
          if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
          if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
          if (el.closest(".sr-only, .skip-link, [aria-hidden=true]")) continue;
          if (getComputedStyle(el).color === opaque(el)) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${el.textContent.trim().slice(0, 30)}"`);
        }
        return bad.slice(0, 5);
      });
      if (same.length) throw new Error(`${url} in ${other}: text in its background's colour: ${same.join("; ")}`);
      if (loaded.length) throw new Error(`${url}: switching to ${other} loaded ${loaded.slice(0, 3).join(", ")}`);
    } finally {
      page.off("request", onRequest);
      await page
        .evaluate((theme) => (theme === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", theme)), before)
        .catch(() => undefined);
    }
  }
}

// /settings/general and an unknown section open General, and the nav marks it.
async function settingsGeneral(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  for (const url of [`${p}/settings/general`, `${p}/settings/no-such-section`]) {
    await open(page, ctx, url);
    const h1 = (await page.locator("main h1").first().textContent())?.trim();
    if (h1 !== "General") throw new Error(`${url} opens "${h1}"`);
    if (cfg.viewport.width >= 720) {
      const marked = await page.locator("main .section-nav a.active").allInnerTexts();
      if (marked.map((t) => t.trim()).join() !== "General") throw new Error(`${url}: the nav marks ${JSON.stringify(marked)}`);
    } else {
      const chosen = await page.locator("main .section-nav select").evaluate((el) => el.selectedOptions[0]?.textContent);
      if (chosen !== "General") throw new Error(`${url}: the sections select shows ${chosen}`);
    }
  }
}

// Site admin › GitHub App without an installation is the App's status (installed or not), never the bare
// "No installation given." of GitHub's landing page.
async function githubApp(page, cfg, ctx) {
  const me = await (await page.context().request.get(`${ctx.base}/api/me`)).json();
  if (me.site_role !== "site_admin") return;
  await open(page, ctx, "/github/setup", "main h1");
  if (!(await page.locator("main .section-nav a.active", { hasText: "GitHub App" }).count()) && cfg.viewport.width >= 720) throw new Error("GitHub App is not marked in the site admin nav");
  const empty = (await page.locator("main .empty-title").allInnerTexts()).join(" ");
  if (/No installation given/.test(empty)) throw new Error("Site admin › GitHub App opens GitHub's landing page with no installation");
  const setup = await (await page.context().request.get(`${ctx.base}/api/setup`)).json();
  const app = setup.github_app;
  if (app?.source) {
    // an App set by environment variables has its install link in a project's detail, not in the setup state
    let url = app.install_url;
    const first = me.projects?.[0]?.slug;
    if (!url && first) url = (await (await page.context().request.get(`${ctx.base}/api/projects/${encodeURIComponent(first)}`)).json()).github_app?.install_url;
    if (url) {
      await page
        .locator(`main a[href="${url}"]`)
        .first()
        .waitFor({ timeout: 10000 })
        .catch(() => {
          throw new Error("the GitHub App section has no install link");
        });
    }
  } else if (!(await page.locator('main a[href="/admin/server"]').count())) {
    throw new Error("without an App, the GitHub App section does not lead to Server");
  }
}

// The run's crumbs end at the run, its PR a chip (as on a sample's page), with no "PR #n" level of their own.
async function runCrumbs(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`);
  const crumbs = (await page.locator("main .page-head .crumbs").first().innerText()).replace(/\s+/g, " ").trim();
  if (/PR #\d+/.test(crumbs)) throw new Error(`the run's crumbs have a PR level: ${crumbs}`);
  const levels = crumbs.split("›").map((t) => t.trim());
  if (levels.length !== 3 || levels[1] !== "Runs") throw new Error(`the run's crumbs are ${JSON.stringify(levels)}`);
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
  for (const url of [p, `${p}/interventions`, `${p}/agents`, `/runs/${ctx.ids.roll}`]) {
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
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-search-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.classList.contains("search-toggle"), null, { timeout: 5000 });
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-strip-${cfg.name}.png`) });
  // a phone or tablet with a keyboard: / opens it too
  await slashOpensSearch(page, ctx, `${p}/interventions`, `${cfg.viewport.width}px`);
}

// Where the search is a button (up to 1100px): `/` opens the field over the row with the caret in it; Escape
// puts it away and focus goes back to the button, and Tab from there goes on along the row.
async function slashOpensSearch(page, ctx, url, where) {
  await open(page, ctx, url);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("/");
  const state = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return { id: el?.id || el?.tagName, shown: el?.id === "global-search" && el.checkVisibility() && el.getBoundingClientRect().width > 1, open: !!document.querySelector(".header-search-open") };
    });
  await page.waitForFunction(() => document.activeElement?.id === "global-search" && document.querySelector(".header-search-open"), null, { timeout: 5000 }).catch(() => undefined);
  const found = await state();
  if (found.id !== "global-search" || !found.shown || !found.open) throw new Error(`${url} at ${where}: / leaves ${JSON.stringify(found)}, not the open search field`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.classList.contains("search-toggle"), null, { timeout: 5000 }).catch(() => undefined);
  const back = await page.evaluate(() => ({ toggle: !!document.activeElement?.classList.contains("search-toggle"), open: !!document.querySelector(".header-search-open") }));
  if (!back.toggle || back.open) throw new Error(`${url} at ${where}: Escape leaves ${JSON.stringify(back)}, not the search button with the field put away`);
  await page.keyboard.press("Tab");
  const next = await page.evaluate(() => ({ id: document.activeElement?.id, open: !!document.querySelector(".header-search-open") }));
  if (next.id === "global-search" || next.open) throw new Error(`${url} at ${where}: Tab from the search button opens the search again`);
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
  if (!cfg.hasTouch) return;
  // asked after the page loads: a full-page screenshot turns touch emulation off until the next navigation
  await open(page, ctx, `/p/${ctx.ids.project}`);
  if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) throw new Error("(hover: none) does not match on a touch configuration");
  // the brand mark is the link home, not one of the row's buttons
  const small = await page.$$eval("header.topbar summary, header.topbar button, header.topbar a", (els) =>
    els
      // a closed menu's items still have boxes in Chromium (its <details> content is only content-hidden)
      .filter((el) => !el.closest(".brand") && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
      .map((el) => ({ what: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24) || el.className, h: Math.round(el.getBoundingClientRect().height) }))
      .filter((t) => t.h < 40),
  );
  if (small.length) throw new Error(`topbar controls under 40px on a touch screen: ${JSON.stringify(small)}`);
  // the run page's actions and its manifest's disclosure (where the run has one) reach --h-touch-sm (32px)
  await open(page, ctx, `/runs/${ctx.ids.roll}`);
  const run = await page.$$eval(".page-head .head-actions :is(a[href], button, summary), .manifest > summary", (els) =>
    els
      .filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
      .map((el) => ({ what: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24) || el.className, h: Math.round(el.getBoundingClientRect().height) })),
  );
  if (!run.length) throw new Error("the run page has no actions in its header");
  const smallRun = run.filter((t) => t.h < 32);
  if (smallRun.length) throw new Error(`run page controls under 32px on a touch screen: ${JSON.stringify(smallRun)}`);
}

// Phones (spec 15 §2.15): the Threads tab, a thread with an agent's turn, the Ask tab and the Agents pages never
// scroll sideways; the composer's send button is --h-touch-sm (32px) and its textarea 16px (no zoom on focus),
// in view at the bottom of the sheet.
async function threadsPhone(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  const s = ctx.ids.rollSample;
  const pages = [
    [`/runs/${ctx.ids.roll}?panel=threads`, ".threads-tab"],
    [`/samples/${s}?panel=threads&thread=${encodeURIComponent(`sample:${s}`)}`, ".thread-view form.composer"],
    [`/runs/${ctx.ids.roll}?panel=ask`, ".ask-tab"],
    [`${p}/agents`, ".agents-page .agent-card"],
    [`${p}/agents/${ctx.ids.agentHandle}`, ".agent-page"],
    [`${p}/agents/new?runner=bridge`, "form[aria-labelledby=new-agent-heading]"],
  ];
  for (const [url, selector] of pages) {
    await open(page, ctx, url, selector);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
    if (!url.includes("thread=")) continue;
    const send = await page.locator(".thread-view .composer-send").boundingBox();
    if (!send || Math.round(send.height) < 32) throw new Error(`${url}: the send button is ${send?.height}px tall`);
    if (send.y + send.height > page.viewportSize().height + 0.5) throw new Error(`${url}: the send button is below the screen`);
    const font = await page.locator(".thread-view form.composer textarea").evaluate((el) => getComputedStyle(el).fontSize);
    if (font !== "16px") throw new Error(`${url}: the composer's text is ${font} (a phone zooms in under 16px)`);
  }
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

// 768 and 1024 (a tablet, a small laptop window; desktop configurations only): one clean topbar row whose
// parts never overlap, every project page fully in view, no sideways scroll, and `/` opening the search.
async function tabletTopbar(page, cfg, ctx) {
  const saved = page.viewportSize();
  const p = `/p/${ctx.ids.project}`;
  try {
    for (const width of [768, 1024]) {
      await page.setViewportSize({ width, height: saved.height });
      for (const url of [p, `${p}/settings/members`, `/runs/${ctx.ids.roll}`]) {
        await open(page, ctx, url);
        const found = await page.evaluate(() => {
          const bar = document.querySelector("header.topbar");
          const parts = [...bar.children].filter((el) => !el.classList.contains("push") && el.checkVisibility() && el.getBoundingClientRect().width > 0);
          const boxes = parts.map((el) => ({ what: el.className.split(" ").find(Boolean) ?? el.tagName, box: el.getBoundingClientRect() }));
          const overlaps = [];
          for (let i = 0; i < boxes.length; i++)
            for (let j = i + 1; j < boxes.length; j++)
              if (boxes[i].box.right > boxes[j].box.left + 0.5 && boxes[j].box.right > boxes[i].box.left + 0.5) overlaps.push(`${boxes[i].what} and ${boxes[j].what}`);
          const nav = document.querySelector("header.topbar .topbar-nav");
          const n = nav?.getBoundingClientRect();
          const cut = nav ? [...nav.querySelectorAll("a")].filter((a) => a.getBoundingClientRect().left < n.left - 0.5 || a.getBoundingClientRect().right > n.right + 0.5).map((a) => a.textContent) : ["(no project pages)"];
          return { overlaps, cut, height: bar.getBoundingClientRect().height, wide: document.documentElement.scrollWidth - innerWidth };
        });
        if (found.overlaps.length) throw new Error(`${url} at ${width}px: ${found.overlaps.join(", ")} overlap`);
        if (found.cut.length) throw new Error(`${url} at ${width}px: ${found.cut.join(", ")} not fully in view`);
        if (found.height > 56) throw new Error(`${url} at ${width}px: the topbar is ${found.height}px tall`);
        if (found.wide > 0) throw new Error(`${url} at ${width}px scrolls sideways by ${found.wide}px`);
      }
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-topbar-${width}-${cfg.name}.png`), clip: { x: 0, y: 0, width, height: 64 } });
      await slashOpensSearch(page, ctx, `${p}/settings/members`, `${width}px`);
    }
  } finally {
    await page.setViewportSize(saved);
  }
}

/** The document y of an element's top (the page is at the top after open()). */
async function topOf(locator) {
  return locator.first().evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
}

/** Waits until focus is on an element matching `selector`, then says whether it is. */
async function focusedOn(page, selector) {
  await page.waitForFunction((sel) => document.activeElement?.matches(sel), selector, { timeout: 5000 }).catch(() => undefined);
  return page.evaluate((sel) => !!document.activeElement?.matches(sel), selector);
}

// The run page's header: at most three actions (the pin, Compare…, Share) and one ⋯; Compare… and ⋯ open on
// screen without sideways scroll, ⋯ › Reproduce… opens the kit dialog, and Escape gives focus back each time.
async function runHeader(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".grid-table .sample-chip");
  const found = await page.$$eval(".run-head .head-actions :is(a[href], button, summary)", (els) => {
    const shown = els.filter((el) => !el.closest(".popover-panel, dialog") && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0);
    return { overflow: shown.filter((el) => el.closest(".overflow-menu")).length, actions: shown.filter((el) => !el.closest(".overflow-menu")).map((el) => el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24)) };
  });
  if (found.actions.length > 3 || found.overflow !== 1) throw new Error(`the run's header shows ${JSON.stringify(found)}, not at most three actions and one ⋯`);
  for (const [summary, panel] of [
    [".run-compare-menu > summary", ".run-compare-panel [role=menuitem]"],
    [".run-head .overflow-menu > summary", ".overflow-menu-panel [role=menuitem]"],
  ]) {
    await page.locator(summary).click();
    const item = page.locator(panel).first();
    await item.waitFor({ timeout: 5000 });
    await onScreen(page, item, `${summary}'s menu`);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`the run page scrolls sideways by ${wide}px with ${summary} open`);
    await page.keyboard.press("Escape");
    if (!(await focusedOn(page, summary))) throw new Error(`Escape does not give focus back to ${summary}`);
  }
  await page.locator(".run-head .overflow-menu > summary").click();
  await page.locator(".overflow-menu-panel [role=menuitem]", { hasText: "Reproduce" }).click();
  await page.locator("dialog.repro-dialog[open] .repro-line").first().waitFor({ timeout: 10000 });
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the run page scrolls sideways by ${wide}px with Reproduce… open`);
  await page.keyboard.press("Escape");
  await page.locator("dialog.repro-dialog[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator("dialog.repro-dialog[open]").count()) throw new Error("Escape does not close Reproduce…");
  if (!(await focusedOn(page, ".run-head .overflow-menu > summary"))) throw new Error("closing Reproduce… does not give focus back to ⋯");
  // ⋯ › Upload manifest (a run uploaded with one) closes the same way
  await page.locator(".run-head .overflow-menu > summary").click();
  const manifest = page.locator(".overflow-menu-panel [role=menuitem]", { hasText: "Upload manifest" });
  if (await manifest.count()) {
    await manifest.click();
    await page.locator("dialog.manifest-dialog[open]").waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.locator("dialog.manifest-dialog[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
    if (!(await focusedOn(page, ".run-head .overflow-menu > summary"))) throw new Error("closing Upload manifest does not give focus back to ⋯");
  } else {
    await page.keyboard.press("Escape");
  }
}

// A CI check's Details link (/runs/<slug>#health) lands on the Health panel, and its flagged samples open in
// their level's queue (the sample page's triage bar steps through it).
async function healthAnchor(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}#health`, ".health-panel .flag-row");
  await page.waitForTimeout(300);
  const top = await page.locator("#health").evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const heading = await page.locator("#health .health-title").evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const bar = (await page.locator("header.topbar").boundingBox())?.height ?? 0;
  if (top < -1 || top > Math.max(bar + 80, cfg.viewport.height / 3)) throw new Error(`#health leaves the Health panel's top at ${top}px`);
  // the sticky top bar never covers the panel's heading
  if (heading < bar - 0.5) throw new Error(`#health puts the Health heading at ${heading}px, under the ${bar}px top bar`);
  const links = await page.locator(".health-panel a.flag-sample").evaluateAll((els) => els.map((a) => a.getAttribute("href") ?? ""));
  if (!links.length) throw new Error("the Health panel lists no flagged sample");
  const bare = links.filter((href) => !/[?&]queue=health:(notice|dirty|clean)\b/.test(href));
  if (bare.length) throw new Error(`flagged samples without their queue: ${bare.join(", ")}`);
}

// Colour by: the inspect run (one scorer, C or I) colours its chips by score with a pass or a fail glyph (and the
// words for screen readers), keeps ?colour=score, and going back to the default drops the parameter.
async function colourBy(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.inspect}`, ".grid-table .sample-chip");
  const group = page.locator(".grid-colour [role=group]");
  if (!(await group.count())) throw new Error("the inspect run's grid offers no Colour by");
  await group.getByRole("button", { name: "Score" }).click();
  await page.waitForURL(/[?&]colour=score\b/, { timeout: 5000 });
  const marks = await page.$$eval(".grid-table .sample-chip", (els) =>
    els.map((el) => ({ pass: el.classList.contains("chip-score-pass"), fail: el.classList.contains("chip-score-fail"), said: el.querySelector(".sr-only")?.textContent ?? "" })),
  );
  if (!marks.length || marks.some((m) => !m.pass && !m.fail)) throw new Error(`score chips: ${JSON.stringify(marks.slice(0, 4))}`);
  // a pass or a fail has marks of its own: the health glyphs (circle-check, triangle, octagon-x) mean health only
  if (await page.locator(".grid-table .sample-chip .health-icon").count()) throw new Error("a chip coloured by score draws a health glyph");
  if (marks.some((m) => !/passed|failed/.test(m.said))) throw new Error("a score chip does not say passed or failed to screen readers");
  if ((await group.getByRole("button", { name: "Score" }).getAttribute("aria-pressed")) !== "true") throw new Error("Score is not marked as chosen");
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the run page scrolls sideways by ${wide}px when coloured by score`);
  // the first option is the default (Health when the run has health), which leaves no parameter
  const first = group.getByRole("button").first();
  const label = (await first.innerText()).trim();
  await first.click();
  await page.waitForFunction(() => !new URLSearchParams(location.search).has("colour"), null, { timeout: 5000 }).catch(() => undefined);
  if (new URL(page.url()).searchParams.has("colour")) throw new Error(`${label}, the default, keeps ${page.url()}`);
}

// Compare runs (desktop): a changed cell or a regression links to each run's grid narrowed to the cell, and to
// two of its transcripts side by side when the row has a pair.
async function compareCells(page, cfg, ctx) {
  if (!ctx.ids.regressed) return;
  await open(page, ctx, `/runs/${ctx.ids.regressed}/compare`, ".verdict");
  const head = page.locator("main a", { hasText: "Head samples ›" }).first();
  await head.waitFor({ timeout: 10000 });
  const pair = await page.locator("main a", { hasText: "Compare transcripts ›" }).evaluateAll((els) => els.map((a) => a.getAttribute("href") ?? ""));
  if (pair.some((href) => !/^\/compare\?a=\d+&b=\d+$/.test(href))) throw new Error(`Compare transcripts links ${pair.join(", ")}`);
  // each cell's links once: on its first regression card, or in the Cells table for a cell without one
  const linked = await page.evaluate(() =>
    [...document.querySelectorAll("main .cell-links")].map((el) => {
      const holder = el.closest(".regression, .compare-group-head");
      return (holder?.querySelector(".regression-cell, .compare-cell-name")?.textContent ?? "").replace(/[\s\u200b]+/g, "");
    }),
  );
  const twice = linked.filter((name, i) => linked.indexOf(name) !== i);
  if (twice.length) throw new Error(`a cell's links shown more than once: ${[...new Set(twice)].join(", ")}`);
  await head.click();
  await page.waitForURL(/\/runs\/[^/?]+\?.*scenario=/, { timeout: 10000 });
  await page.locator(".grid-toolbar .grid-cell-chip").waitFor({ timeout: 10000 });
}

// The event search of a saved search or an old link moves to the interventions page with its query.
async function eventSearch(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  await page.goto(`${ctx.base}${p}/search?mode=events&op=rewrite_message`);
  await page.waitForURL((url) => url.pathname === `${p}/interventions` && url.searchParams.get("op") === "rewrite_message", { timeout: 10000 });
  await page.locator("main h1").first().waitFor({ timeout: 10000 });
}

// A new API token: shown once in a callout with how to use it, then revoked through the confirmation (Escape
// keeps it and gives focus back to Revoke…), with a toast. The token's value is never logged.
async function tokenOnce(page, cfg, ctx) {
  const name = `shell check ${cfg.name}`;
  await open(page, ctx, "/settings/tokens", "main h1");
  await page.locator(".token-name input").fill(name);
  await page.locator(".token-create").click();
  const callout = page.locator(".token-callout");
  await callout.waitFor({ timeout: 10000 });
  if (!/^cos_/.test((await callout.locator(".token-value code").innerText()).trim())) throw new Error("the new token's callout shows no cos_ value");
  if (!(await callout.locator(".token-usage").getByText("COSMOS_TOKEN").count())) throw new Error("the new token's callout does not say how to use it in CI");
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the tokens page scrolls sideways by ${wide}px with a new token shown`);
  // Create token turns off with its name cleared: focus is on the value's Copy, then (after Done) on the name
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest(".token-callout .token-value"))))) throw new Error("after Create token, focus is not on the new value's Copy");
  await callout.getByRole("button", { name: "Done" }).click();
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest(".token-name"))))) throw new Error("after Done, focus is not on the token's name");
  const row = page.locator(".tokens-table tbody tr", { hasText: name });
  await row.waitFor({ timeout: 10000 });
  const revoke = row.getByRole("button", { name: `Revoke ${name}…` });
  await revoke.click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator("dialog[open]").count()) throw new Error("Escape does not close the revoke confirmation");
  if (!(await row.count())) throw new Error("Escape on the confirmation revoked the token");
  if (!(await page.evaluate((label) => document.activeElement?.getAttribute("aria-label") === label, `Revoke ${name}…`))) throw new Error("cancelling the confirmation does not give focus back to Revoke…");
  await revoke.click();
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await page.locator(".toast", { hasText: "Revoked" }).waitFor({ timeout: 10000 });
  await row.waitFor({ state: "detached", timeout: 10000 });
}

// Phones: the first run's row starts above 420px, and "Filters (n)" sits after the page title and opens its
// sheet without sideways scroll; Escape gives focus back to it.
async function runsFold(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.runs-table tbody tr");
  const top = await topOf(page.locator("table.runs-table tbody tr"));
  if (top > 420) throw new Error(`the first run's row starts at ${top}px`);
  const button = page.locator("main .filter-bar-open");
  const title = await page.locator("main h1").first().boundingBox();
  const box = await button.boundingBox();
  if (!box || !title || box.y < title.y + title.height - 0.5) throw new Error("Filters (n) is not after the page title");
  await button.click();
  await page.locator("dialog[open] .filter-bar-sheet-body").waitFor({ timeout: 5000 });
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the runs list scrolls sideways by ${wide}px with its filters open`);
  await page.keyboard.press("Escape");
  if (!(await focusedOn(page, "main .filter-bar-open"))) throw new Error("closing the filters sheet does not give focus back to Filters");
}

// Phones: on the run page the Health panel starts above 300px and the first grid row above 1000px.
async function runFold(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".health-panel .flag-row");
  await page.locator(".grid-table tbody tr").first().waitFor({ timeout: 10000 });
  const health = await topOf(page.locator("#health"));
  const row = await topOf(page.locator(".grid-table tbody tr"));
  if (health > 300 || row > 1000) throw new Error(`the Health panel starts at ${health}px and the first grid row at ${row}px`);
}

// Phones: the run grid fits its panel whatever the chips are coloured by (no chip cut at the panel's edge).
async function gridFits(page, cfg, ctx) {
  for (const slug of [...new Set([ctx.ids.roll, ctx.ids.mock, ctx.ids.inspect].filter(Boolean))]) {
    await open(page, ctx, `/runs/${slug}`, ".grid-table .sample-chip");
    const group = page.locator(".grid-colour [role=group]");
    const modes = (await group.count()) ? await group.getByRole("button").allInnerTexts() : [""];
    for (const mode of modes) {
      if (mode) await group.getByRole("button", { name: mode.trim() }).click();
      await page.waitForTimeout(150);
      const over = await page.locator(".grid-wrap").evaluate((el) => el.scrollWidth - el.clientWidth);
      if (over > 1) throw new Error(`${slug}'s grid${mode ? ` coloured by ${mode.trim()}` : ""} is ${over}px wider than its panel`);
    }
  }
}

// Desktop: a list page's filter row keeps Clear on the row of its controls (no lone control on a second row).
async function filterRow(page, cfg, ctx) {
  for (const url of [`/p/${ctx.ids.project}`, `/p/${ctx.ids.project}/interventions`]) {
    await open(page, ctx, url, "main .filter-bar-row");
    const tops = await page.locator("main .filter-bar-row").first().evaluate((row) =>
      [...row.children].filter((el) => el.getBoundingClientRect().width > 0).map((el) => ({ what: el.className || el.tagName, top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom) })),
    );
    const clear = tops.find((t) => /filter-bar-clear/.test(t.what));
    const first = tops[0];
    if (clear && first && clear.top >= first.bottom) throw new Error(`${url}: Clear wraps to a row of its own (${JSON.stringify(tops)})`);
  }
}

// ------------------------------------------------------------------ the guide

const GUIDE_PAGES = [
  ["/guide", "Getting started"],
  ["/guide/agents", "Connect an agent"],
];

/** The theme on screen: data-theme when set, else the system's. */
async function themeOnScreen(page) {
  return page.evaluate(() => document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
}

/** Each screenshot of the page: which of its images show, and whether the one that shows has loaded. */
async function shots(page) {
  return page.locator("main .guide-shot").evaluateAll((figures) =>
    figures.map((fig) => {
      const shown = [...fig.querySelectorAll("img")].filter((img) => getComputedStyle(img).display !== "none");
      return {
        shown: shown.map((img) => img.getAttribute("src")),
        loaded: shown.every((img) => img.complete && img.naturalWidth > 0),
        alt: shown.every((img) => img.alt.trim().length > 20),
        // never drawn wider than the picture is: a narrow crop blown up to the column is blurry and tall
        upscaled: shown.filter((img) => img.getBoundingClientRect().width > img.naturalWidth + 1).map((img) => `${img.naturalWidth}px shown at ${Math.round(img.getBoundingClientRect().width)}px`),
      };
    }),
  );
}

async function guidePages(page, cfg, ctx) {
  for (const [url, title] of GUIDE_PAGES) {
    await open(page, ctx, url, "main .guide-step");
    const h1 = (await page.locator("main h1").first().innerText()).trim();
    if (h1 !== title) throw new Error(`${url}: the title is "${h1}", not "${title}"`);
    if (!(await page.locator(".section-nav, .shell-nav").first().count())) throw new Error(`${url}: not in the guide shell (no section nav)`);
    const doc = await page.title();
    if (!doc.startsWith(`${title} · Guide`)) throw new Error(`${url}: the document title is "${doc}"`);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
    if (!(await page.locator("main .command button").count())) throw new Error(`${url}: no command has a copy button`);
    await page.evaluate(() => Promise.all([...document.querySelectorAll("main .guide-shot img")].map((img) => (img.complete ? null : new Promise((done) => img.addEventListener("load", done, { once: true }))))));
    for (const flip of [false, true]) {
      const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
      if (flip) await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), (await themeOnScreen(page)) === "dark" ? "light" : "dark");
      try {
        const theme = await themeOnScreen(page);
        const found = await shots(page);
        if (!found.length) throw new Error(`${url}: no screenshots`);
        for (const [i, shot] of found.entries()) {
          if (shot.shown.length !== 1 || !shot.shown[0].endsWith(`-${theme}.webp`)) throw new Error(`${url}: screenshot ${i + 1} in ${theme} shows ${JSON.stringify(shot.shown)}`);
          if (!shot.loaded) throw new Error(`${url}: screenshot ${i + 1} (${shot.shown[0]}) did not load`);
          if (!shot.alt) throw new Error(`${url}: screenshot ${i + 1} has no real alt text`);
          if (shot.upscaled.length) throw new Error(`${url}: screenshot ${i + 1} (${shot.shown[0]}) is enlarged: ${shot.upscaled.join(", ")}`);
        }
      } finally {
        await page.evaluate((theme) => (theme === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", theme)), before);
      }
    }
    if (url === "/guide/agents") {
      const want = `${new URL(page.url()).origin}/mcp`;
      const got = (await page.locator("main .connect-url code").first().innerText()).trim();
      if (got !== want) throw new Error(`the MCP URL is ${got}, not ${want}`);
      if (!(await page.locator("main .connect-url button").filter({ hasText: "Copy" }).count())) throw new Error("the MCP URL has no Copy button");
    }
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-guide${url === "/guide" ? "" : "-agents"}-${cfg.name}.png`), fullPage: true });
  }
}

// Help › Getting started (the avatar menu's on a phone) opens /guide.
async function guideLink(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.table tbody tr, main .empty-title");
  const menu = cfg.viewport.width < 720 ? ".user-menu" : ".help-menu";
  await page.locator(`${menu} > summary`).click();
  await page.locator(`${menu} .menu`).getByRole("menuitem", { name: "Getting started" }).click();
  await page.waitForURL((u) => u.pathname === "/guide", { timeout: 10000 });
  await page.locator("main .guide-step").first().waitFor({ timeout: 10000 });
}

// The welcome callout: on the runs page until dismissed, then gone for good (localStorage); on a phone the
// first run's row stays above 420px while it shows. The stored value is put back afterwards.
async function welcomeCallout(page, cfg, ctx) {
  const KEY = "cosmos.guideDismissed";
  await open(page, ctx, `/p/${ctx.ids.project}`, "table.runs-table tbody tr");
  const before = await page.evaluate((key) => localStorage.getItem(key), KEY);
  try {
    await page.evaluate((key) => localStorage.removeItem(key), KEY);
    await open(page, ctx, `/p/${ctx.ids.project}`, "table.runs-table tbody tr");
    const callout = page.locator("main .welcome-callout");
    if (!(await callout.isVisible())) throw new Error("no welcome callout on a fresh runs page");
    if (!(await callout.getByRole("link", { name: "Getting started" }).count())) throw new Error("the welcome callout has no Getting started link");
    if (cfg.viewport.width < 720) {
      const top = await topOf(page.locator("table.runs-table tbody tr"));
      if (top > 420) throw new Error(`with the welcome callout the first run's row starts at ${top}px`);
    }
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-welcome-${cfg.name}.png`) });
    await callout.getByRole("button", { name: "Dismiss the welcome note" }).click();
    if (await callout.count()) throw new Error("Dismiss leaves the welcome callout");
    if (!(await focusedOn(page, "#main"))) throw new Error("after Dismiss focus is not on the main content");
    await open(page, ctx, `/p/${ctx.ids.project}`, "table.runs-table tbody tr");
    if (await page.locator("main .welcome-callout").count()) throw new Error("the welcome callout is back after a reload");
  } finally {
    await page.evaluate(([key, value]) => (value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)), [KEY, before]).catch(() => undefined);
  }
}

const GUIDE_CHECKS = [guidePages, guideLink, welcomeCallout];

// Mock only (`?mock_mcp=`, `?mock_me=`), so only from `--guide`: with MCP off, the guide and Connect an app never
// show the MCP URL, not even before /api/me answers, and the bridge offers only --exec; a newcomer in no project
// finds Getting started on the welcome page.
async function guideMockStates(page, cfg, ctx) {
  // records whether an MCP URL panel was ever in the page, from the first render on
  await page.addInitScript(() => {
    window.__sawMcpUrl = false;
    new MutationObserver(() => {
      if (document.querySelector(".connect-url")) window.__sawMcpUrl = true;
    }).observe(document, { childList: true, subtree: true });
  });
  for (const url of ["/guide/agents?mock_mcp=off", "/settings/agents/connect?mock_mcp=off"]) {
    await open(page, ctx, url, "main .mcp-status");
    if (await page.evaluate(() => window.__sawMcpUrl)) throw new Error(`${url}: the MCP URL showed although MCP is off`);
    if (await page.locator("main .client-picker").count()) throw new Error(`${url}: the apps' steps show although MCP is off`);
  }
  await open(page, ctx, "/guide/agents?mock_mcp=off", "main .mcp-status");
  if (!(await page.locator("main .guide-bridge-mcp-off").isVisible())) throw new Error("/guide/agents with MCP off: no note that the bridge runs only --exec");
  const presets = await page.locator("main .guide-presets li").allInnerTexts();
  if (presets.length !== 1 || !presets[0].includes("--exec")) throw new Error(`/guide/agents with MCP off offers ${presets.length} bridge commands`);
  await open(page, ctx, "/guide/agents", "main .connect-url");
  if ((await page.locator("main .guide-presets li").count()) !== 5) throw new Error("/guide/agents: not every bridge preset is listed");
  if (await page.locator("main .guide-bridge-mcp-off").count()) throw new Error("/guide/agents: the MCP-off note shows with MCP on");
  // every copy button says what it copies
  const names = await page.locator("main .guide-step button").evaluateAll((els) => els.filter((b) => b.querySelector(".copy-label")).map((b) => b.textContent.trim()));
  const bare = names.filter((n) => n === "Copy");
  if (bare.length > 1) throw new Error(`/guide/agents: ${bare.length} copy buttons are named just "Copy"`);
  await page.evaluate(() => localStorage.removeItem("cosmos.guideDismissed")).catch(() => undefined);
  await open(page, ctx, "/?mock_me=newcomer", "main h1");
  const link = page.locator("main .hero").getByRole("link", { name: "Getting started" });
  if (!(await link.count())) throw new Error("the newcomer's welcome page has no Getting started link");
  await link.click();
  await page.waitForURL((u) => u.pathname === "/guide", { timeout: 10000 });
}

// ------------------------------------------------------------------ command line: the guide on a mock build

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  if (!argv.includes("--guide")) throw new Error("only the guide's checks run alone: pass --guide");
  const { mockDist, serve } = require("./mock.cjs");
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "shell-mock"));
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
      await run(page, { name, ...options }, { base, out, ids: { project: "ma-auto-evals" }, timings: {}, problems: found }, [...GUIDE_CHECKS, guideMockStates]);
      await context.close();
      problems.push(...found);
      console.log(`shell.cjs --guide@${name}: ${found.length ? `${found.length} problem(s)` : "ok"}`);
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
