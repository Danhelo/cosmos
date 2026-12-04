// UI refresh checks for the shell, lists, run, settings, admin and account pages (package B; the shell as spec 14
// redrew it): the sidebar, the rail and the phone bar, header actions, the h1 edge, list rows above the fold.
// browser_check.cjs calls run() once per configuration.
//
// B1 (the shell, spec 14 §2): the sidebar's scope (a project's six places with the open one marked, none on
// settings and search; the current project's places with none marked on the inbox and account settings;
// "Projects" only on `/`, the site admin's pages, a project the caller is not in and a run that is not there),
// the phone bar (at most 56px, no project strip; Menu opens the sheet with the places and the open one marked;
// its search opens the palette and Esc gives focus back), no sideways scroll with the switcher, the account menu,
// the Inbox's panel or the Menu sheet open (the account menu and the Inbox's panel opening upward), the account
// menu as one menu whose arrow keys reach Sign out, touch targets of 44px in the phone bar and the Menu sheet
// (32px for the run page's actions) on touch screens, the account menu's Keyboard shortcuts and Send feedback
// (Esc closes them and focus goes back to the account menu; on a phone Send feedback is in Menu), where the key
// overlay says feedback is sent from, the site admin's attention row and dot, the focused shell's one theme
// control and no sidebar, the settings sections as a select on phones (General marked on any address that opens
// it), `/setup` sending a signed-in site admin to Site admin › Server once the server is claimed, Site admin ›
// GitHub App as a status page, the run's crumbs (its PR a chip, not a level) and its calm not-found page; Home
// (its title, the study card's doors and shelf column, the runs) and Studies; at 1280, `main` at the sidebar's
// 216px edge and page titles that start at only two x positions in it; at 768 and 1024 the 56px rail, its toggle
// opening the sidebar over the page (Esc closes it, focus back on the toggle); `/` opening the palette where a
// page has no search box of its own, and focusing the search page's box.
//
// Final review: the first Tab on a fresh load reaches the skip link (shown, its shadow only then), and a
// switch of data-theme to the other theme draws no text in its background's colour and loads nothing.
//
// B2 (the pages) and B3 (the score): the run page as spec 18 drew it: its crumbs (`Runs /`, the PR a chip after the
// name), its header (at most three actions and one ⋯; ⋯ opens on screen with Compare two samples…, Reproduce… and
// Add a tag… and no trailing separator, ⋯ › Reproduce… and Show the upload manifest open their dialogs, Escape gives
// focus back), `#health` landing on Needs a look with its heading below the top bar and its samples opening in
// their level's queue, `#run-warnings` and `#finding-2` opening their Details section in the side panel, Colour by
// in the grid view panel (stars with a pass or a fail mark and no health mark, the parameter kept and dropped), the
// constellation (one tab stop, arrow keys, Enter, the selected star on the way back, the row dim, the arrival once,
// a clean star in starlight), the baseline line (regressed, no baseline, absent on a share link, one height), the
// aside (the thread card's pick, the study door, the findings' veil and the Files tab's links shown, while
// reviewing blind and once closed), Compare runs' cell links (desktop; once per cell), the event search moving to the interventions page, a
// new API token shown once (focus on its Copy, then on the name after Done) and revoked through the confirmation
// (Escape keeps it); at 1280, Clear never alone on a row of the runs and interventions filter bars; on phones, the
// first run's row above 420px with "Filters (n)" after the title opening a sheet without sideways scroll, on the
// run page Needs a look above 300px and the first grid row above 1000px, and the grid never wider than its panel
// in any Colour by mode. `--run` runs the run page's checks alone against the mock build.
//
// The guide: Getting started (/guide) and Connect an agent (/guide/agents) open in the guide shell with their
// title, never scroll sideways, show each screenshot in the theme on screen (loaded, the other theme's hidden,
// swapped when data-theme flips, never drawn wider than it is) and give the MCP URL as this origin's /mcp with a copy button; the account menu
// (the Menu sheet on phones) links to Getting started; the welcome callout shows at the end of Home and on the
// projects page until Dismiss, stays dismissed after a reload. These checks also run alone against the mock build:
// `node scripts/browser_checks/shell.cjs --guide [--dist DIR] [--out DIR]`. Alone, they also check the mock-only
// states: MCP off (`?mock_mcp=off`) and a newcomer in no project. `--shell` runs spec 14's shell checks alone
// against the mock build the same way.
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
    accountHelp,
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
    detailsAnchors,
    starGrid,
    baselineLine,
    runAside,
    placeOnBack,
    placeHeld,
    placeStudy,
    lateVeil,
    placeShared,
    eventSearch,
    tokenOnce,
    skipLink,
    themeSwitch,
    homePage,
    studiesPage,
    ...GUIDE_CHECKS,
    ...(phone ? [phoneTopbar, threadsPhone, settingsSelect, touchTargets, runsFold, runFold, gridFits] : [titleEdge, tabletRail, compareCells, filterRow, headingOutline]),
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

/** ⌘K on Apple platforms, Ctrl+K elsewhere: opens the palette; resolves once its input has focus. */
async function openPaletteByKey(page) {
  const mod = await page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.userAgentData?.platform ?? navigator.platform) ? "Meta" : "Control"));
  await page.keyboard.press(`${mod}+k`);
  await page.locator("dialog.palette[open] .palette-input").waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.activeElement?.classList.contains("palette-input"), null, { timeout: 5000 });
}

async function onScreen(page, locator, what) {
  const box = await locator.boundingBox();
  const width = page.viewportSize().width;
  if (!box || box.x < -0.5 || box.x + box.width > width + 0.5) throw new Error(`${what} leaves the screen: ${JSON.stringify(box)}`);
}

/** The six places of a project, in the sidebar's order (spec 14 §2.1). */
const PLACES = ["Home", "Studies", "Runs", "Interventions", "Highlights", "Agents"];

/** What the shell shows for the page: the switcher's label, the places (from the sidebar or the rail; on a phone
 * from the Menu sheet, opened and closed again), which of them is marked, Search or ask, and Pinned. */
async function header(page) {
  const phone = (await page.locator("header.topbar-phone").count()) > 0;
  if (phone) {
    await page.locator("header.topbar-phone").getByRole("button", { name: "Menu", exact: true }).click();
    await page.locator("dialog.menu-sheet[open] .menu-sheet-item").first().waitFor({ timeout: 10000 });
  }
  const found = await page.evaluate((phoneBar) => {
    const items = phoneBar
      ? [...document.querySelectorAll("dialog.menu-sheet[open] .menu-sheet-list")].slice(0, 1).flatMap((ul) => [...ul.querySelectorAll(":scope > li > .menu-sheet-item")])
      : [...document.querySelectorAll("nav.app-nav .app-nav-list a.app-nav-item")];
    const label = (a) => (a.querySelector(".app-nav-label, .menu-sheet-label")?.textContent ?? a.getAttribute("aria-label") ?? "").trim();
    return {
      label: document.querySelector(".switcher > summary")?.getAttribute("aria-label") ?? "",
      places: items.map(label).filter((name) => name !== "Project settings"),
      active: items.filter((a) => a.getAttribute("aria-current") === "page").map(label),
      search: document.querySelectorAll("nav.app-nav .app-search, header.topbar-phone button[aria-label='Search or ask']").length,
      pinned: document.querySelectorAll("nav.app-nav .app-pinned, dialog.menu-sheet[open] [aria-label='Pinned runs']").length,
    };
  }, phone);
  if (phone) {
    await page.keyboard.press("Escape");
    await page.locator("dialog.menu-sheet[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  }
  return found;
}

// spec 14 §2.1: a project's pages show its six places with the one open marked (none on settings and search,
// which are no place); `/` and the site admin's pages show "Projects" only; the inbox and account settings keep
// the current project's places with none marked; Search or ask is on every page of the app shell.
async function scope(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  for (const [url, active] of [
    [p, "Home"],
    [`${p}/runs`, "Runs"],
    [`/runs/${ctx.ids.roll}`, "Runs"],
    [`${p}/studies`, "Studies"],
    [`${p}/settings/members`, null],
    [`${p}/search`, null],
    ["/inbox", null],
    ["/settings/tokens", null],
  ]) {
    await open(page, ctx, url);
    const h = await header(page);
    if (h.places.join() !== PLACES.join() || !h.search) throw new Error(`${url}: the sidebar is not the project's (${JSON.stringify(h)})`);
    if (h.active.join() !== (active ?? "")) throw new Error(`${url}: the sidebar marks ${JSON.stringify(h.active)}, not ${active ?? "none"}`);
    if (h.label.startsWith("Projects")) throw new Error(`${url}: the switcher reads "${h.label}"`);
  }
  for (const url of ["/", "/admin"]) {
    await open(page, ctx, url);
    const h = await header(page);
    if (!h.label.startsWith("Projects") || h.places.join() !== "Projects" || h.pinned) throw new Error(`${url}: the sidebar shows a project (${JSON.stringify(h)})`);
  }
}

// A project the caller is not in and a run that is not there: "Projects" only and no Pinned (the sidebar never
// claims the project opened last). On a page of its own, so their 404s are not the tour's.
async function missing(page, cfg, ctx) {
  const other = await page.context().newPage();
  try {
    for (const [url, title] of [
      ["/p/no-such-project", "Project not found"],
      ["/runs/no-such-run", "Run not found"],
    ]) {
      await open(other, ctx, url, "main .empty-title");
      const h = await header(other);
      if (!h.label.startsWith("Projects") || h.places.join() !== "Projects" || h.pinned) throw new Error(`${url}: the sidebar shows a project (${JSON.stringify(h)})`);
      const shown = (await other.locator("main .empty-title").first().textContent())?.trim();
      if (shown !== title) throw new Error(`${url} says "${shown}", not "${title}"`);
      if (await other.locator("main .error-box").count()) throw new Error(`${url} shows an error box`);
    }
  } finally {
    await other.close();
  }
}

// The switcher, the account menu and the Inbox's bell panel: each opens on screen, without sideways scroll; the
// account menu and the bell panel open upward from the sidebar's foot. Phones: the switcher, the bell and the
// Menu sheet.
async function menus(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`);
  const phone = cfg.viewport.width <= 720;
  const root = phone ? "header.topbar-phone" : "nav.app-nav";
  if (await page.locator(".help-menu").count()) throw new Error("the shell still has the Help menu");
  for (const [what, summary, panel, up] of [
    ["the switcher", `${root} .switcher > summary`, ".switcher-menu", false],
    ...(phone ? [] : [["the account menu", `${root} .user-menu > summary`, ".user-menu .menu", true]]),
    ["the bell", `${root} .bell > summary`, `${root} .bell-menu`, !phone],
  ]) {
    await page.locator(summary).click();
    const box = page.locator(panel).first();
    // a panel is in the page while closed and gets its content once open: wait for the content
    await box.locator("a, button, [role=menuitem]").first().waitFor({ timeout: 10000 });
    await onScreen(page, box, what);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${what} open scrolls the page sideways by ${wide}px`);
    if (up) {
      const [opened, button] = [await box.boundingBox(), await page.locator(summary).boundingBox()];
      if (!opened || opened.y < -0.5 || opened.y + opened.height > button.y + 0.5) throw new Error(`${what} does not open upward on screen: ${JSON.stringify({ opened, button })}`);
    }
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-${what.replace(/^the /, "").replace(/ /g, "-")}-${cfg.name}.png`) });
    if (what === "the account menu") {
      // one menu: the arrow keys go from its first item down to Sign out
      const lists = await page.locator(".user-menu [role=menu]").count();
      if (lists !== 1) throw new Error(`the account menu has ${lists} menus, not one`);
      await box.locator("[role=menuitem]").first().focus();
      const seen = [];
      for (let i = 0; i < 16 && !seen.includes("Sign out"); i++) {
        seen.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""));
        await page.keyboard.press("ArrowDown");
      }
      if (!seen.includes("Sign out")) throw new Error(`the account menu's arrow keys never reach Sign out: ${seen.join(" > ")}`);
    }
    // Esc closes it; failing that, its button does
    await page.keyboard.press("Escape");
    if (await page.locator(`${summary.replace(" > summary", "")}[open]`).count()) await page.locator(summary).click();
  }
  if (phone) {
    await page.locator(root).getByRole("button", { name: "Menu", exact: true }).click();
    const sheet = page.locator("dialog.menu-sheet[open]");
    await sheet.locator(".menu-sheet-item").first().waitFor({ timeout: 10000 });
    await onScreen(page, sheet, "the Menu sheet");
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`the Menu sheet open scrolls the page sideways by ${wide}px`);
    await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-menu-sheet-${cfg.name}.png`) });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 5000 });
  }
}

/** Focus is on the summary of `menu` (where a dialog opened from that menu gives it back). */
async function focusOn(page, menu) {
  return page.evaluate((sel) => document.activeElement?.closest(sel) !== null && document.activeElement?.tagName === "SUMMARY", menu);
}

/** Opens an item of the account menu (wide) or of the phone bar's Menu sheet. */
async function accountItem(page, cfg, item) {
  if (cfg.viewport.width < 720) {
    await page.locator("header.topbar-phone").getByRole("button", { name: "Menu", exact: true }).click();
    await page.locator("dialog.menu-sheet[open]").getByRole(item === "Getting started" ? "link" : "button", { name: item }).click();
  } else {
    await page.locator(".user-menu > summary").click();
    await page.locator(".user-menu .menu").getByRole("menuitem", { name: item }).click();
  }
}

// The account menu (spec 14 §2.5): Keyboard shortcuts opens the key overlay and Send feedback the feedback
// dialog; Esc closes each and focus goes back to the account menu's button. The feedback dialog is the kit's:
// radius 10 (its top corners on a phone's sheet). On a phone Send feedback is in the Menu sheet, and no item
// offers Keyboard shortcuts.
async function accountHelp(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`);
  const phone = cfg.viewport.width < 720;
  for (const [item, dialog] of [
    ...(phone ? [] : [["Keyboard shortcuts", "dialog.keys-dialog[open]"]]),
    ["Send feedback", "dialog.fb-dialog[open]"],
  ]) {
    await accountItem(page, cfg, item);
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
    if (phone) continue;
    if (!(await focusOn(page, ".user-menu"))) throw new Error(`after ${item} focus is not back on the account menu`);
    if (await page.locator(".user-menu[open]").count()) throw new Error(`the account menu stays open after ${item}`);
  }
  if (phone) {
    await page.locator("header.topbar-phone").getByRole("button", { name: "Menu", exact: true }).click();
    const sheet = page.locator("dialog.menu-sheet[open]");
    await sheet.locator(".menu-sheet-item").first().waitFor({ timeout: 10000 });
    if (await sheet.getByText("Keyboard shortcuts").count()) throw new Error("the phone's Menu sheet offers Keyboard shortcuts");
    await page.keyboard.press("Escape");
  }
}

// The key overlay says where feedback is sent from: Send feedback in the account menu (on a phone, in Menu).
async function overlayFeedback(page, cfg, ctx) {
  if (cfg.viewport.width < 720) return;
  await open(page, ctx, `/p/${ctx.ids.project}`);
  await accountItem(page, cfg, "Keyboard shortcuts");
  const keys = page.locator("dialog.keys-dialog[open]");
  await keys.waitFor({ timeout: 10000 });
  const text = await keys.innerText();
  await page.keyboard.press("Escape");
  if (!/Send feedback in your account menu/.test(text) || /Help \(\?\) menu|Feedback button in the header/.test(text)) {
    throw new Error(`the key overlay points to "${(text.match(/[^.]*[Ff]eedback[^.]*\./) ?? [""])[0].trim()}", not Send feedback in the account menu`);
  }
}

// What waits for a site admin: the avatar's dot (the account menu's; a phone has none), Site admin's count in the
// account menu and the bell's row.
async function attention(page, cfg, ctx) {
  const me = await (await page.context().request.get(`${ctx.base}/api/me`)).json();
  if (me.site_role !== "site_admin") return;
  const waiting = (me.pending_requests ?? 0) + (me.new_feedback ?? 0);
  await open(page, ctx, "/inbox");
  const dot = await page.locator(".user-menu > summary .attention-dot").count();
  if (cfg.viewport.width >= 720 && Boolean(dot) !== waiting > 0) throw new Error(`the avatar's dot is ${dot ? "shown" : "missing"} with ${waiting} waiting`);
  await page.locator(".bell > summary").click();
  await page.locator(".bell-menu").waitFor({ timeout: 10000 });
  const row = await page.locator(".bell-menu .bell-attention").count();
  if (Boolean(row) !== waiting > 0) throw new Error(`the bell's "Needs attention" row is ${row ? "shown" : "missing"} with ${waiting} waiting`);
  if (row) await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-bell-admin-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
}

// The focused shell (a project request; an app asking for access): one theme control, and the person's menu
// with who they are and Sign out only (no site admin, no theme, no attention dot); no sidebar.
async function focusedShell(page, cfg, ctx) {
  await open(page, ctx, "/projects/new", "main form, main h1");
  if (await page.locator("nav.app-nav, header.topbar-phone").count()) throw new Error("the focused shell has the app's sidebar or phone bar");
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
    await open(page, ctx, url, "main h1");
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
// background under it, and the switch loads nothing (the themes are tokens, never separate assets). On Home, on
// project settings, and on Home with the palette open.
async function themeSwitch(page, cfg, ctx) {
  const other = cfg.colorScheme === "dark" ? "light" : "dark";
  for (const [url, palette] of [
    [`/p/${ctx.ids.project}`, false],
    [`/p/${ctx.ids.project}/settings`, false],
    [`/p/${ctx.ids.project}`, true],
  ]) {
    await open(page, ctx, url, "main h1");
    if (palette) await openPaletteByKey(page);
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
      if (same.length) throw new Error(`${url}${palette ? " with the palette" : ""} in ${other}: text in its background's colour: ${same.join("; ")}`);
      if (loaded.length) throw new Error(`${url}: switching to ${other} loaded ${loaded.slice(0, 3).join(", ")}`);
    } finally {
      page.off("request", onRequest);
      if (palette) await page.keyboard.press("Escape").catch(() => undefined);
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
  // spec 18: `Runs /` then the name as the h1 (a study's run has its study between them); the PR is a chip after
  // the name, never a level
  const crumbs = (await page.locator("main .run-crumbs").first().innerText()).replace(/\s+/g, " ").trim();
  if (/PR #\d+/.test(crumbs)) throw new Error(`the run's crumbs have a PR level: ${crumbs}`);
  const levels = crumbs.split("/").map((t) => t.trim()).filter(Boolean);
  if (levels.length !== 1 || levels[0] !== "Runs") throw new Error(`the run's crumbs are ${JSON.stringify(levels)}`);
  const pr = await (await page.context().request.get(`${ctx.base}/api/runs/${ctx.ids.roll}`)).json().then((r) => r.pr).catch(() => null);
  if (pr && !(await page.locator(".run-head .run-pr", { hasText: `PR #${pr}` }).count())) throw new Error(`the run's PR #${pr} is not a chip after its name`);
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

// Phones (spec 14 §2.3): one bar at most 56px (48px by the spec) and no project strip; Menu opens the sheet with
// the six places and the open one marked; the bar's search opens the palette, and Esc gives focus back to it.
async function phoneTopbar(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  for (const [url, active] of [
    [p, "Home"],
    [`${p}/interventions`, "Interventions"],
    [`${p}/runs`, "Runs"],
    [`${p}/agents`, "Agents"],
    [`/runs/${ctx.ids.roll}`, "Runs"],
  ]) {
    await open(page, ctx, url);
    const bar = await page.locator("header.topbar-phone").boundingBox();
    if (!bar || bar.height > 56) throw new Error(`${url}: the phone bar is ${bar?.height}px tall`);
    if (await page.locator(".project-strip, nav.app-nav").count()) throw new Error(`${url}: a phone shows the project strip or the sidebar`);
    const h = await header(page);
    if (h.places.join() !== PLACES.join() || h.active.join() !== active) throw new Error(`${url}: the Menu sheet lists ${JSON.stringify(h)}`);
    const wide = await sideways(page);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
  }
  await open(page, ctx, p);
  const search = page.locator("header.topbar-phone").getByRole("button", { name: "Search or ask" });
  await search.click();
  await page.locator("dialog.palette[open] .palette-input").waitFor({ timeout: 5000 });
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-search-${cfg.name}.png`) });
  await page.keyboard.press("Escape");
  await page.locator("dialog.palette").waitFor({ state: "detached", timeout: 5000 });
  if (!(await focusedOn(page, "header.topbar-phone button[aria-label='Search or ask']"))) throw new Error("closing the palette does not give focus back to the phone bar's search");
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-phone-bar-${cfg.name}.png`) });
  // a phone or tablet with a keyboard: / opens the palette too
  await slashOpensPalette(page, ctx, `${p}/interventions`, `${cfg.viewport.width}px`);
}

// `/` on a page without a search box of its own opens the palette with the caret in its input, and Esc gives focus
// back to the page; on the search page it focuses the page's own box instead.
async function slashOpensPalette(page, ctx, url, where) {
  await open(page, ctx, url);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("/");
  await page.waitForFunction(() => document.activeElement?.classList.contains("palette-input"), null, { timeout: 5000 }).catch(() => undefined);
  const found = await page.evaluate(() => ({ input: !!document.activeElement?.classList.contains("palette-input"), open: !!document.querySelector("dialog.palette[open]") }));
  if (!found.input || !found.open) throw new Error(`${url} at ${where}: / leaves ${JSON.stringify(found)}, not the open palette`);
  await page.keyboard.press("Escape");
  await page.locator("dialog.palette").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator("dialog.palette").count()) throw new Error(`${url} at ${where}: Escape leaves the palette open`);
  const search = `/p/${ctx.ids.project}/search`;
  await open(page, ctx, search);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("/");
  if (!(await focusedOn(page, "main [data-shortcut='search']"))) throw new Error(`${search} at ${where}: / does not focus the page's own search box`);
  if (await page.locator("dialog.palette").count()) throw new Error(`${search} at ${where}: / opens the palette over the page's own search box`);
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

// Touch screens (hover: none): the phone bar's controls and the Menu sheet's items are at least 44px tall.
// The heading outline: the page's h1 comes first (the sidebar's "Pinned" is a label, not an h2) and no level is
// skipped, the side panel's groups included (its own h2, then h3s).
async function headingOutline(page, cfg, ctx) {
  for (const url of [`/runs/${ctx.ids.roll}`, `/samples/${ctx.ids.rollSample}?panel=threads`]) {
    await open(page, ctx, url);
    const levels = await page.$$eval("h1, h2, h3, h4, h5, h6", (els) => els.filter((el) => !el.closest("[aria-hidden=true]")).map((el) => Number(el.tagName[1])));
    if (levels[0] !== 1) throw new Error(`${url}: the first heading is an h${levels[0]}, not the page's h1`);
    const skip = levels.findIndex((level, i) => i > 0 && level > levels[i - 1] + 1);
    if (skip > 0) throw new Error(`${url}: an h${levels[skip]} follows an h${levels[skip - 1]}`);
  }
}

async function touchTargets(page, cfg, ctx) {
  if (!cfg.hasTouch) return;
  // asked after the page loads: a full-page screenshot turns touch emulation off until the next navigation
  await open(page, ctx, `/p/${ctx.ids.project}`);
  if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) throw new Error("(hover: none) does not match on a touch configuration");
  // the brand mark is the link home, not one of the bar's buttons
  const small = await page.$$eval("header.topbar-phone summary, header.topbar-phone button, header.topbar-phone a", (els) =>
    els
      // a closed menu's items still have boxes in Chromium (its <details> content is only content-hidden)
      .filter((el) => !el.closest(".brand, .menu, .switcher-menu, .bell-menu") && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
      .map((el) => ({ what: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24) || el.className, h: Math.round(el.getBoundingClientRect().height) }))
      .filter((t) => t.h < 44),
  );
  if (small.length) throw new Error(`phone bar controls under 44px on a touch screen: ${JSON.stringify(small)}`);
  await page.locator("header.topbar-phone").getByRole("button", { name: "Menu", exact: true }).click();
  await page.locator("dialog.menu-sheet[open] .menu-sheet-item").first().waitFor({ timeout: 10000 });
  const smallItems = await page.$$eval("dialog.menu-sheet[open] .menu-sheet-item", (els) =>
    els.map((el) => ({ what: el.textContent.trim().slice(0, 24), h: Math.round(el.getBoundingClientRect().height) })).filter((t) => t.h < 44),
  );
  await page.keyboard.press("Escape");
  if (smallItems.length) throw new Error(`Menu sheet items under 44px on a touch screen: ${JSON.stringify(smallItems)}`);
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
  // the counted header's level buttons and a message's #n are at least 24px each way (WCAG 2.5.8)
  const size = (selector) =>
    page.$$eval(selector, (els) =>
      els.filter((el) => el.getBoundingClientRect().width > 0).map((el) => ({ what: el.getAttribute("aria-label") || el.textContent.trim(), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) })),
    );
  const counts = (await size("button.run-count")).filter((t) => t.w < 24 || t.h < 24);
  if (counts.length) throw new Error(`run count buttons under 24px on a touch screen: ${JSON.stringify(counts)}`);
  await open(page, ctx, `/samples/${ctx.ids.rollSample}`, "a.msg-seq");
  const seqs = (await size("a.msg-seq")).filter((t) => t.w < 24 || t.h < 24);
  if (seqs.length) throw new Error(`message numbers under 24px on a touch screen: ${JSON.stringify(seqs.slice(0, 3))}`);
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

// 1280: `main` starts at the wide sidebar's edge (216px), and page titles (or the crumbs on their row) start at only
// two x positions within it, with and without a left nav.
async function titleEdge(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  const urls = [
    "/",
    p,
    `${p}/runs`,
    `${p}/studies`,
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
    // a title row starts at its crumbs when they share the h1's row (the run page's "Runs / name")
    const at = await page.evaluate(() => {
      const h1 = document.querySelector("main h1").getBoundingClientRect();
      const crumbs = [...document.querySelectorAll("main .crumbs")].map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.top < h1.bottom && r.bottom > h1.top);
      return { main: Math.round(document.querySelector("main#main").getBoundingClientRect().left), h1: Math.round(Math.min(h1.left, ...crumbs.map((r) => r.left))) };
    });
    if (at.main !== 216) throw new Error(`${url}: main starts at ${at.main}px, not at the 216px sidebar's edge`);
    const x = at.h1 - at.main;
    edges.set(x, [...(edges.get(x) ?? []), url]);
  }
  if (edges.size > 2) throw new Error(`page titles start at ${edges.size} x positions in main: ${JSON.stringify(Object.fromEntries(edges))}`);
}

/** The mock build's `mock` badge (spec 14's MockBadge): in the sidebar, in the rail at tablet widths and in the
 * phone bar, on screen; a stack shows none. */
async function mockBadge(page, cfg, ctx) {
  const saved = page.viewportSize();
  const where = cfg.viewport.width < 720 ? [[saved.width, "header.topbar-phone"]] : [[saved.width, "nav.app-nav"], [900, "nav.app-nav.app-nav-rail"]];
  try {
    for (const [width, holder] of where) {
      if (width !== page.viewportSize().width) await page.setViewportSize({ width, height: saved.height });
      await open(page, ctx, `/p/${ctx.ids.project}`);
      const shown = await page.locator(`${holder} .mock-badge`).evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0 && el.textContent.trim() === "mock").length);
      if (ctx.mock ? shown !== 1 : shown !== 0) throw new Error(`at ${width}px ${holder} shows ${shown} mock badges`);
    }
  } finally {
    if (page.viewportSize().width !== saved.width) await page.setViewportSize(saved);
  }
}

// 768 and 1024 (a tablet, a small laptop window; desktop configurations only), spec 14 §2.2: the rail is 56px and
// `main` starts at its edge; the rail's toggle opens the wide sidebar over the page, Esc closes it and focus goes
// back to the toggle; no sideways scroll, and `/` opens the palette.
async function tabletRail(page, cfg, ctx) {
  const saved = page.viewportSize();
  const p = `/p/${ctx.ids.project}`;
  try {
    for (const width of [768, 1024]) {
      await page.setViewportSize({ width, height: saved.height });
      for (const url of [p, `${p}/settings/members`, `/runs/${ctx.ids.roll}`]) {
        await open(page, ctx, url);
        const found = await page.evaluate(() => ({
          rail: document.querySelector("nav.app-nav.app-nav-rail")?.getBoundingClientRect().width ?? null,
          main: document.querySelector("main#main").getBoundingClientRect().left,
          wide: document.documentElement.scrollWidth - innerWidth,
        }));
        if (found.rail !== 56) throw new Error(`${url} at ${width}px: the rail is ${found.rail}px wide`);
        if (Math.round(found.main) !== 56) throw new Error(`${url} at ${width}px: main starts at ${found.main}px`);
        if (found.wide > 0) throw new Error(`${url} at ${width}px scrolls sideways by ${found.wide}px`);
      }
      const toggle = page.locator("nav.app-nav-rail .app-nav-toggle");
      await toggle.click();
      const overlay = page.locator("nav.app-nav-overlay");
      await overlay.waitFor({ timeout: 5000 });
      const box = await overlay.boundingBox();
      if (!box || Math.round(box.width) !== 216 || box.x < -0.5) throw new Error(`at ${width}px the overlay sidebar is ${JSON.stringify(box)}`);
      const listed = (await overlay.locator(".app-nav-list a.app-nav-item .app-nav-label").allInnerTexts()).map((t) => t.trim());
      if (listed.join() !== PLACES.join()) throw new Error(`at ${width}px the overlay sidebar does not list the project's places`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-overlay-${width}-${cfg.name}.png`) });
      await page.keyboard.press("Escape");
      await overlay.waitFor({ state: "detached", timeout: 5000 });
      if (!(await focusedOn(page, "nav.app-nav-rail .app-nav-toggle"))) throw new Error(`at ${width}px closing the overlay sidebar does not give focus back to the toggle`);
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-rail-${width}-${cfg.name}.png`) });
      await slashOpensPalette(page, ctx, `${p}/settings/members`, `${width}px`);
    }
  } finally {
    await page.setViewportSize(saved);
  }
}

/** An API answer on a stack; null against the mock build, whose API answers inside the page only (the checks then
 * use `ctx.facts`, what the mock's data says). */
async function apiJson(page, ctx, url) {
  if (ctx.mock) return null;
  const r = await page.context().request.get(`${ctx.base}${url}`);
  if (!r.ok()) throw new Error(`${url} -> ${r.status()}`);
  return r.json();
}

// Home (spec 14 §2.8): the header's three titles, the newest study's card (its doors: exactly one primary, "Review
// them blind" while the viewer may still review the study blind (`blind` not "closed" and a claim unanswered),
// else "See the claims", and second "Read the write-up" when the
// study has one, else "Open the study"; the shelf column "Made by this audit" exactly when the server lists items
// for it), the five newest runs with "All {n}", the document title; no sideways scroll.
async function homePage(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  await open(page, ctx, p, "main .home-runs");
  const home = await apiJson(page, ctx, `/api/projects/${encodeURIComponent(ctx.ids.project)}/home`);
  const study = home ? home.study : ctx.facts.study;
  const h1 = (await page.locator("main h1").first().innerText()).trim();
  if (!["New since you were here", "Nothing new since you were here", "Latest"].includes(h1)) throw new Error(`Home's title is "${h1}"`);
  const name = await page.evaluate(() => document.querySelector(".switcher > summary")?.getAttribute("title") ?? "");
  if ((await page.title()) !== `${name} · cosmos`) throw new Error(`Home's document title is "${await page.title()}", not "${name} · cosmos"`);
  if (!study) {
    if (await page.locator("main .home-study").count()) throw new Error("Home draws a study card for a project with no study");
  } else {
    const card = page.locator("main section.home-study");
    await card.waitFor({ timeout: 10000 });
    const doors = await card.locator(".home-doors a").evaluateAll((els) => els.map((a) => ({ label: a.textContent.trim(), primary: a.classList.contains("btn-primary") })));
    const primary = doors.filter((d) => d.primary);
    if (study.audit && study.audit.status === "ready" && study.claims.total > 0) {
      if (primary.length !== 1 || doors[0] !== primary[0]) throw new Error(`the study card's doors are ${JSON.stringify(doors)}: not one primary, first`);
      const blind = study.blind ?? "none";
      const first = blind !== "closed" && study.claims.answered_by_you < study.claims.total ? "Review them blind" : "See the claims";
      const second = study.has_writeup ? "Read the write-up" : "Open the study";
      if (doors.map((d) => d.label).join() !== [first, second].join()) throw new Error(`the study card's doors read ${JSON.stringify(doors.map((d) => d.label))}, not ${first} and ${second}`);
    } else if (primary.length) {
      throw new Error(`a study whose audit is not ready has a primary door: ${JSON.stringify(doors)}`);
    }
    // the shelf column: the server's items for the study, or no column at all
    const shelf = home ? await apiJson(page, ctx, `/api/studies/${encodeURIComponent(study.slug)}/reports?limit=5`) : null;
    const items = shelf ? shelf.items.length : ctx.facts.shelf;
    await page.waitForTimeout(300);
    const column = card.locator(".home-study-shelf");
    if (items) {
      await column.locator(".reports-shelf-heading").waitFor({ timeout: 10000 });
      const heading = (await column.locator(".reports-shelf-heading").textContent()).trim();
      if (heading !== "Made by this audit") throw new Error(`the study card's shelf is headed "${heading}"`);
      // a column beside the main part when the card has room (760px of main width; the side panel, open by
      // default above 1100px, takes some), else under the doors
      const [box, main, side] = [await card.boundingBox(), await card.locator(".home-study-main").boundingBox(), await column.boundingBox()];
      if (!box || !main || !side) throw new Error("the study card's shelf or main part is not drawn");
      if (box.width >= 760 && side.x < main.x + main.width - 1) throw new Error(`the study card's shelf is not a column beside its main part (card ${Math.round(box.width)}px wide)`);
      if (box.width < 740 && side.y < main.y + main.height - 1) throw new Error(`the study card's shelf is not under its main part (card ${Math.round(box.width)}px wide)`);
      // above 1100px with the side panel closed the card has its full width: the shelf is a column
      const toggle = page.locator("main .panel-toggle[aria-expanded='true']");
      if (cfg.viewport.width > 1100 && (await toggle.count())) {
        await toggle.click();
        await page.locator("aside.side-panel").waitFor({ state: "detached", timeout: 5000 });
        try {
          const [wide, side2] = [await card.locator(".home-study-main").boundingBox(), await column.boundingBox()];
          if (!wide || !side2 || side2.x < wide.x + wide.width - 1) throw new Error("with the side panel closed the study card's shelf is not a column beside its main part");
        } finally {
          await page.evaluate(() => {
            try {
              localStorage.removeItem("cosmos.panel.home");
            } catch {
              // no storage: nothing was kept
            }
          });
        }
      }
    } else if (await column.count()) {
      throw new Error("the study card draws a shelf with no items");
    }
  }
  const runs = page.locator("main section.home-runs");
  if ((await runs.locator("h2").first().innerText()).trim() !== "Runs") throw new Error("Home's runs are not headed Runs");
  const shown = await runs.locator("a.home-run").count();
  if (shown < 1 || shown > 5) throw new Error(`Home lists ${shown} runs`);
  const all = (await runs.getByRole("link", { name: /^All \d+$/ }).innerText()).trim();
  if (home && all !== `All ${home.runs_total}`) throw new Error(`Home's runs link reads "${all}", not "All ${home.runs_total}"`);
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`Home scrolls sideways by ${wide}px`);
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-home-${cfg.name}.png`), fullPage: true });
}

// Studies (spec 14 §2.9): "Studies" with "{n} studies", the table on wide screens (no column with an outcome) or
// cards on a phone, newest first; the document title "Studies · {project} · cosmos".
async function studiesPage(page, cfg, ctx) {
  const p = `/p/${ctx.ids.project}`;
  await open(page, ctx, `${p}/studies`, "main .studies-table, main .studies-card, main .empty-title");
  const name = await page.evaluate(() => document.querySelector(".switcher > summary")?.getAttribute("title") ?? "");
  if ((await page.title()) !== `Studies · ${name} · cosmos`) throw new Error(`the studies page's document title is "${await page.title()}"`);
  if ((await page.locator("main h1").first().innerText()).trim() !== "Studies") throw new Error("the studies page is not titled Studies");
  if (cfg.viewport.width > 720 && (await page.locator("main .studies-table").count())) {
    const heads = (await page.locator("main .studies-table thead th").allInnerTexts()).map((t) => t.trim());
    if (heads.join() !== ["Study", "Experiments", "Claims", "Answered by you", "Spent", "Ended"].join()) throw new Error(`the studies table's columns are ${heads.join(", ")}`);
  }
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the studies page scrolls sideways by ${wide}px`);
  if (ctx.ids.study) {
    // a study and its blind review name the project in the tab, as every other page in a project does
    for (const [url, start] of [[`/studies/${ctx.ids.study}`, ""], [`/studies/${ctx.ids.study}/review`, "Blind review · "]]) {
      await open(page, ctx, url, "main h1, main .review-claim");
      const doc = await page.title();
      if (!doc.startsWith(start) || !doc.endsWith(` · ${name} · cosmos`)) throw new Error(`${url}: the document title is "${doc}"`);
    }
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

// The run page's header (spec 18 §2.1): at most three actions (the pin and Share) and one ⋯; ⋯ opens on screen
// without sideways scroll with Compare two samples…, Reproduce… and Add a tag… and no trailing separator,
// ⋯ › Reproduce… opens the kit dialog, and Escape gives focus back each time.
async function runHeader(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".grid-table .sample-star");
  const found = await page.$$eval(".run-head .head-actions :is(a[href], button, summary)", (els) => {
    const shown = els.filter((el) => !el.closest(".popover-panel, dialog") && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0);
    return { overflow: shown.filter((el) => el.closest(".overflow-menu")).length, actions: shown.filter((el) => !el.closest(".overflow-menu")).map((el) => el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24)) };
  });
  if (found.actions.length > 3 || found.overflow !== 1) throw new Error(`the run's header shows ${JSON.stringify(found)}, not at most three actions and one ⋯`);
  const summary = ".run-head .overflow-menu > summary";
  await page.locator(summary).click();
  const item = page.locator(".overflow-menu-panel [role=menuitem]").first();
  await item.waitFor({ timeout: 5000 });
  await onScreen(page, item, "⋯'s menu");
  const wide0 = await sideways(page);
  if (wide0 > 0) throw new Error(`the run page scrolls sideways by ${wide0}px with ⋯ open`);
  const entries = await page.$$eval(".overflow-menu-panel :is([role=menuitem], [role=separator])", (els) => els.map((el) => (el.getAttribute("role") === "separator" ? "|" : el.textContent.trim())));
  for (const want of ["Compare two samples…", "Reproduce…", "Add a tag…"]) {
    if (!entries.includes(want)) throw new Error(`the run's ⋯ lists ${JSON.stringify(entries)}, without ${want}`);
  }
  if (entries.at(-1) === "|") throw new Error(`the run's ⋯ ends in a separator: ${JSON.stringify(entries)}`);
  await page.keyboard.press("Escape");
  if (!(await focusedOn(page, summary))) throw new Error("Escape does not give focus back to ⋯");
  await page.locator(".run-head .overflow-menu > summary").click();
  await page.locator(".overflow-menu-panel [role=menuitem]", { hasText: "Reproduce" }).click();
  await page.locator("dialog.repro-dialog[open] .repro-line").first().waitFor({ timeout: 10000 });
  const wide = await sideways(page);
  if (wide > 0) throw new Error(`the run page scrolls sideways by ${wide}px with Reproduce… open`);
  await page.keyboard.press("Escape");
  await page.locator("dialog.repro-dialog[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator("dialog.repro-dialog[open]").count()) throw new Error("Escape does not close Reproduce…");
  if (!(await focusedOn(page, ".run-head .overflow-menu > summary"))) throw new Error("closing Reproduce… does not give focus back to ⋯");
  // ⋯ › Show the upload manifest (a run uploaded with one) closes the same way
  await page.locator(".run-head .overflow-menu > summary").click();
  const manifest = page.locator(".overflow-menu-panel [role=menuitem]", { hasText: "Show the upload manifest" });
  if (await manifest.count()) {
    await manifest.click();
    await page.locator("dialog.manifest-dialog[open]").waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.locator("dialog.manifest-dialog[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
    if (!(await focusedOn(page, ".run-head .overflow-menu > summary"))) throw new Error("closing Show the upload manifest does not give focus back to ⋯");
  } else {
    await page.keyboard.press("Escape");
  }
}

// A CI check's Details link (/runs/<slug>#health) lands on Needs a look (spec 18 §2.1), and its flagged samples
// open in their level's queue (the sample page's triage bar steps through it).
async function healthAnchor(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}#health`, "section#health.needs-look .look-row");
  await page.waitForTimeout(300);
  const top = await page.locator("#health").evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const heading = await page.locator("#health .needs-look-title").evaluate((el) => Math.round(el.getBoundingClientRect().top));
  // spec 14: no top bar above 720px; on phones the phone bar
  const bar = (await page.locator("header.topbar-phone").count()) ? ((await page.locator("header.topbar-phone").boundingBox())?.height ?? 0) : 0;
  // a short page cannot scroll the section higher: then it is on screen with the page scrolled to its end
  const end = await page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1);
  if (top < -1 || (top > Math.max(bar + 80, cfg.viewport.height / 3) && !(end && top < cfg.viewport.height - 80))) throw new Error(`#health leaves Needs a look's top at ${top}px`);
  // the sticky top bar never covers the section's heading
  if (heading < bar - 0.5) throw new Error(`#health puts the Needs a look heading at ${heading}px, under the ${bar}px top bar`);
  const links = await page.locator(".needs-look a.look-sample").evaluateAll((els) => els.map((a) => a.getAttribute("href") ?? ""));
  if (!links.length) throw new Error("Needs a look lists no flagged sample");
  // each flagged sample's link names its cell in a title (the link's text is the cell's short form)
  const untitled = await page.locator(".needs-look a.look-sample:not([title])").count();
  if (untitled) throw new Error(`${untitled} flagged sample links in Needs a look have no title`);
  const bare = links.filter((href) => !/[?&]queue=health:(warning|problem|unflagged|notice|dirty|clean)\b/.test(href));
  if (bare.length) throw new Error(`flagged samples without their queue: ${bare.join(", ")}`);
}

/** Opens the run's grid view panel (`.grid-view > summary`) and returns its Colour by group. */
async function gridView(page) {
  if (!(await page.locator(".grid-view[open]").count())) await page.locator(".grid-view > summary").click();
  await page.locator(".grid-view[open] .grid-view-panel .grid-view-body").waitFor({ timeout: 5000 });
  return page.locator(".grid-view-panel .grid-colour [role=group]");
}

// Colour by (in the grid view panel, spec 18 §2.1): the inspect run (one scorer, C or I) colours its stars by score
// with a pass or a fail mark (data-mark, a shape of its own) and the words for screen readers, keeps
// ?colour=score, and going back to the default drops the parameter.
async function colourBy(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.inspect}`, ".grid-table .sample-star");
  let group = await gridView(page);
  if (!(await group.count())) throw new Error("the inspect run's grid view offers no Colour by");
  await group.getByRole("button", { name: "Score" }).click();
  await page.waitForURL(/[?&]colour=score\b/, { timeout: 5000 });
  const marks = await page.$$eval(".grid-table .sample-star", (els) => els.map((el) => ({ mark: el.dataset.mark, said: el.getAttribute("aria-label") ?? "" })));
  if (!marks.length || marks.some((m) => m.mark !== "pass" && m.mark !== "fail")) throw new Error(`stars coloured by score: ${JSON.stringify(marks.slice(0, 4))}`);
  // a pass or a fail has a shape of its own: the health marks (clean, notice, dirty) mean health only
  if (await page.locator(".grid-table .sample-star :is([data-mark=clean], [data-mark=notice], [data-mark=dirty])").count()) throw new Error("a star coloured by score has a health mark");
  if (marks.some((m) => !/\((pass|fail)\)/.test(m.said))) throw new Error(`a score star's name does not say (pass) or (fail): ${marks[0].said}`);
  group = await gridView(page);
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
  await open(page, ctx, `/p/${ctx.ids.project}/runs`, "table.runs-table tbody tr");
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

// Phones: on the run page Needs a look starts above 300px and the first grid row (the stacked grid's first h3)
// above 1000px, with the findings and the shelf present where the run has them.
async function runFold(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".needs-look .look-row");
  await page.locator(".grid-stacked h3").first().waitFor({ timeout: 10000 });
  const health = await topOf(page.locator("#health"));
  const row = await topOf(page.locator(".grid-stacked h3"));
  if (health > 300 || row > 1000) throw new Error(`Needs a look starts at ${health}px and the first grid row at ${row}px`);
}

// Phones: the run grid fits its panel whatever the stars are coloured by (no star cut at the panel's edge); each
// colouring is picked in the grid view panel.
async function gridFits(page, cfg, ctx) {
  for (const slug of [...new Set([ctx.ids.roll, ctx.ids.mock, ctx.ids.inspect].filter(Boolean))]) {
    await open(page, ctx, `/runs/${slug}`, ".grid-table .sample-star");
    const modes = (await page.locator(".grid-view > summary").count()) && (await (await gridView(page)).count()) ? await (await gridView(page)).getByRole("button").allInnerTexts() : [""];
    if (await page.locator(".grid-view[open]").count()) await page.keyboard.press("Escape");
    for (const mode of modes) {
      if (mode) {
        await (await gridView(page)).getByRole("button", { name: mode.trim(), exact: true }).click();
        if (await page.locator(".grid-view[open]").count()) await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(150);
      const over = await page.locator(".grid-wrap").evaluate((el) => el.scrollWidth - el.clientWidth);
      if (over > 1) throw new Error(`${slug}'s grid${mode ? ` coloured by ${mode.trim()}` : ""} is ${over}px wider than its panel`);
    }
  }
}

/** The project's ready runs, each with its detail (at most `limit`), read through the app's own API (on the mock,
 * whose API answers inside the app, the facts the checks need: MOCK_RUNS). */
async function runDetails(page, ctx, limit = 25) {
  if (ctx.mock) return MOCK_RUNS;
  return page.evaluate(
    async ({ project, limit }) => {
      const list = await (await fetch(`/api/runs?project=${encodeURIComponent(project)}&status=ready&limit=${limit}`)).json();
      return Promise.all(list.items.map(async (r) => (await fetch(`/api/runs/${r.slug}`)).json()));
    },
    { project: ctx.ids.project, limit },
  );
}

// Details anchors (spec 18 §2.1): `#run-warnings` opens the side panel's Details tab with #run-warnings open and in
// view; `#finding-2` on a run with three findings opens #run-findings with #finding-2 in view. Each where the
// project has such a run.
async function detailsAnchors(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".grid-table .sample-star, .grid-stacked .sample-star");
  const runs = (await runDetails(page, ctx)).filter((r) => !r.study);
  const warned = runs.find((r) => r.warnings?.length);
  const found = runs.find((r) => (r.findings ?? []).length >= 3);
  const panelOn = async (id, inner) => {
    await page.locator(`:is(aside.side-panel, dialog.panel-sheet[open]) [role=tab][aria-selected=true]`, { hasText: "Details" }).waitFor({ timeout: 10000 });
    await page.locator(`:is(aside.side-panel, dialog.panel-sheet[open]) details#${id}[open]`).waitFor({ timeout: 10000 });
    await page.locator(`#${inner}`).waitFor({ timeout: 10000 });
    await page.waitForTimeout(400);
    const box = await page.locator(`#${inner}`).evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { top: Math.round(b.top), bottom: Math.round(b.bottom) };
    });
    if (box.bottom <= 0 || box.top >= cfg.viewport.height) throw new Error(`#${inner} is not in view (${JSON.stringify(box)})`);
  };
  for (const [run, hash, id, inner] of [
    [warned, "run-warnings", "run-warnings", "run-warnings"],
    [found, "finding-2", "run-findings", "finding-2"],
  ]) {
    if (!run) {
      console.log(`shell.cjs note@${cfg.name}: no ready run for #${hash}; not checked`);
      continue;
    }
    await open(page, ctx, `/runs/${run.slug}#${hash}`, ".grid-table .sample-star, .grid-stacked .sample-star");
    try {
      await panelOn(id, inner);
    } catch (err) {
      throw new Error(`/runs/${run.slug}#${hash}: ${err.message.split("\n")[0]}`);
    }
  }
}

// The constellation (spec 18 §2.1, M3 to M6): one tab stop; ArrowRight moves focus to the next star; Enter opens it;
// back on the run page the star is a.sample-star.is-selected with focus and its mark has .star-selected; a row
// header's hover dims every star outside its row to 0.3 or less; the stars arrive (.arrive-star) on a first load and
// not on the way back; coloured by health a clean star is starlight (--star-clean), never green.
async function starGrid(page, cfg, ctx) {
  const other = await page.context().newPage();
  try {
    await other.addInitScript(() => {
      window.__arrived = false;
      new MutationObserver(() => {
        if (document.querySelector(".sample-star.arrive-star")) window.__arrived = true;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    });
    await open(other, ctx, `/runs/${ctx.ids.roll}`, ".grid-table .sample-star, .grid-stacked .sample-star");
    if (!(await other.evaluate(() => window.__arrived))) throw new Error("the run's stars do not arrive (.arrive-star) on a first load");
    const stops = await other.$$eval(".grid-table .sample-star", (els) => els.filter((el) => el.tabIndex === 0).length);
    if (stops !== 1) throw new Error(`the grid has ${stops} tab stops, not one`);
    const first = other.locator(".grid-table .sample-star[tabindex='0']");
    await first.focus();
    const from = await first.getAttribute("data-star");
    await other.keyboard.press("ArrowRight");
    const to = await other.evaluate(() => document.activeElement?.closest(".sample-star")?.getAttribute("data-star") ?? null);
    if (!to || to === from) throw new Error("ArrowRight does not move focus to the next star");
    await other.evaluate(() => {
      window.__arrived = false;
    });
    await other.keyboard.press("Enter");
    await other.waitForURL((url) => url.pathname === `/samples/${to}`, { timeout: 10000 });
    await other.locator(".vrow[id^=msg-]").first().waitFor({ timeout: 15000 });
    await other.goBack();
    await other.locator(".grid-table .sample-star, .grid-stacked .sample-star").first().waitFor({ timeout: 15000 });
    await other.waitForTimeout(400);
    const back = await other.evaluate((id) => {
      const star = document.querySelector(`a.sample-star[data-star="${id}"]`);
      return { selected: Boolean(star?.classList.contains("is-selected")), focus: document.activeElement === star, mark: Boolean(star?.querySelector(".star-mark.star-selected")), arrived: window.__arrived };
    }, to);
    if (!back.selected || !back.focus || !back.mark) throw new Error(`back on the run page the opened star is ${JSON.stringify(back)}`);
    if (back.arrived) throw new Error("the stars arrive again on the way back from a sample");
    if (cfg.viewport.width >= 720) {
      const header = other.locator(".grid-table tbody th[data-dim-row]").first();
      await header.hover();
      await other.waitForTimeout(300);
      const dim = await header.evaluate((th) => {
        const row = th.closest("tr");
        const table = th.closest("table");
        const seen = (el) => {
          let o = 1;
          for (let e = el; e && e !== table.parentElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
          return o;
        };
        return [...table.querySelectorAll(".sample-star")].filter((s) => !row.contains(s)).map(seen).filter((o) => o > 0.31).length;
      });
      if (dim) throw new Error(`a row header's hover leaves ${dim} stars outside its row brighter than 0.3`);
      await other.mouse.move(0, 0);
    }
    const clean = await other.evaluate(() => {
      const mark = document.querySelector(".sample-star .star-mark[data-mark=clean]");
      if (!mark) return null;
      const probe = document.createElement("span");
      probe.style.color = "var(--star-clean)";
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      const s = getComputedStyle(mark);
      return { want, has: [s.backgroundColor, s.color, s.borderTopColor].includes(want), got: s.backgroundColor };
    });
    if (clean && !clean.has) throw new Error(`a clean star is ${clean.got}, not --star-clean (${clean.want})`);
  } finally {
    await other.close();
  }
}

// The baseline line (spec 18 §2.1): a run that regressed shows `regressions vs` and a.baseline-compare; a run with no
// baseline shows `No baseline run`; a share link shows no .baseline-line; the line keeps its height from loading
// to loaded.
async function baselineLine(page, cfg, ctx) {
  const other = await page.context().newPage();
  try {
    await other.addInitScript(() => {
      window.__lineHeights = [];
      new MutationObserver(() => {
        const line = document.querySelector(".baseline-line");
        if (line) window.__lineHeights.push(Math.round(line.getBoundingClientRect().height * 10) / 10);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    const runs = await (async () => {
      await open(other, ctx, `/runs/${ctx.ids.roll}`, ".baseline-line:not([aria-busy])");
      return runDetails(other, ctx);
    })();
    const regressed = ctx.ids.regressed ?? (ctx.mock ? ctx.ids.roll : null);
    if (regressed) {
      await open(other, ctx, `/runs/${regressed}`, ".baseline-line:not([aria-busy])");
      const text = await other.locator(".baseline-line").innerText();
      if (!/regressions? vs /.test(text) || !(await other.locator(".baseline-line a.baseline-compare").count())) throw new Error(`the regressed run's baseline line reads ${JSON.stringify(text)}`);
      const heights = await other.evaluate(() => window.__lineHeights);
      if (new Set(heights).size > 1) throw new Error(`the baseline line changes height from loading to loaded: ${heights.join(", ")}`);
    } else console.log(`shell.cjs note@${cfg.name}: no run with a regression; its baseline line not checked`);
    let lone = ctx.mock ? MOCK_NO_BASELINE : null;
    for (const run of ctx.mock ? [] : runs) {
      const cmp = await other.evaluate(async (slug) => (await fetch(`/api/runs/${slug}/compare?base=auto`)).json().catch(() => null), run.slug);
      if (cmp && cmp.base === null) {
        lone = run.slug;
        break;
      }
    }
    if (lone) {
      await open(other, ctx, `/runs/${lone}`, ".baseline-line:not([aria-busy])");
      const text = await other.locator(".baseline-line").innerText();
      if (!text.includes("No baseline run")) throw new Error(`/runs/${lone}'s baseline line reads ${JSON.stringify(text)}, not No baseline run`);
    } else console.log(`shell.cjs note@${cfg.name}: no run without a baseline; No baseline run not checked`);
    const token = ctx.ids.share?.run?.token ?? (ctx.mock ? MOCK_SHARE_RUN : null);
    if (token) {
      await open(other, ctx, `/s/${token}`, "main h1");
      await other.locator(".grid-table .sample-star, .grid-stacked .sample-star").first().waitFor({ timeout: 15000 });
      if (await other.locator(".baseline-line").count()) throw new Error("a share link's run page shows a baseline line");
    }
  } finally {
    await other.close();
  }
}

// The run's aside (spec 18 §2.1): the newest thread card picks a thread that mentions the viewer over a newer one
// and opens the panel's Threads tab with thread= in the URL; on a study's audit run the study door while the
// viewer may still review the study blind, and, in .run-findings, the veil with no finding only while blind review
// is open, else the finding; on its Files tab study/claims.json has no link while veiled and one otherwise. The
// mock goes through its three states: shown (the default), blind review open (`?mock_blind=1`) and closed
// (`?mock_seen=1`).
async function runAside(page, cfg, ctx) {
  await open(page, ctx, `/runs/${ctx.ids.roll}`, ".grid-table .sample-star, .grid-stacked .sample-star");
  const threads = ctx.mock ? MOCK_THREADS : await page.evaluate(async (slug) => (await (await fetch(`/api/threads?run=${slug}&status=open`)).json()).items ?? [], ctx.ids.roll);
  if (threads.length) {
    const mention = threads.filter((t) => t.mentions_me).sort((a, b) => (a.last_at < b.last_at ? 1 : -1))[0];
    const want = mention ?? [...threads].sort((a, b) => (a.last_at < b.last_at ? 1 : -1))[0];
    const card = page.locator("a.run-thread-card");
    await card.waitFor({ timeout: 10000 });
    const href = new URL((await card.getAttribute("href")) ?? "", page.url());
    const key = `${want.target_type}:${want.target_id}`;
    if (href.searchParams.get("thread") !== key) throw new Error(`the thread card opens ${href.searchParams.get("thread")}, not ${key}${mention ? " (the thread that mentions the viewer)" : ""}`);
    await card.click();
    await page.waitForURL((url) => url.searchParams.get("thread") === key, { timeout: 10000 });
    await page.locator(":is(aside.side-panel, dialog.panel-sheet[open]) [role=tab][aria-selected=true]", { hasText: "Threads" }).waitFor({ timeout: 10000 });
  } else console.log(`shell.cjs note@${cfg.name}: the run has no open thread; its card not checked`);
  // the study's audit run in each state of the viewer's blind review: `door` (they may still review it blind) and
  // `veiled` (blind review open)
  const states = ctx.mock
    ? [
        { name: "shown", q: "", door: true, veiled: false },
        { name: "reviewing blind", q: "mock_blind=1", door: true, veiled: true },
        { name: "closed", q: "mock_seen=1", door: false, veiled: false },
      ]
    : await page.evaluate(async (project) => {
        const items = (await (await fetch(`/api/projects/${encodeURIComponent(project)}/studies`)).json()).items ?? [];
        const study = items.find((s) => s.name === "mfa-fixture-audit") ?? items[0];
        if (!study?.audit) return [];
        const door = (study.blind ?? "none") !== "closed" && (study.claims_answered ?? 0) < (study.claim_count ?? 0);
        return [{ name: study.blind ?? "none", q: "", door, veiled: study.seen === false }];
      }, ctx.ids.project);
  const slug = ctx.mock ? MOCK_AUDIT_RUN : await page.evaluate(async (project) => {
    const items = (await (await fetch(`/api/projects/${encodeURIComponent(project)}/studies`)).json()).items ?? [];
    return (items.find((s) => s.name === "mfa-fixture-audit") ?? items[0])?.audit?.slug ?? null;
  }, ctx.ids.project);
  if (!slug) return;
  for (const state of states) {
    await open(page, ctx, `/runs/${slug}${state.q ? `?${state.q}` : ""}`, ".run-findings");
    await page.waitForTimeout(300);
    const aside = await page.evaluate(() => ({ door: document.querySelectorAll(".run-study-door").length, veil: document.querySelectorAll(".run-findings .study-veil").length, findings: document.querySelectorAll(".run-findings .finding").length }));
    const want = { door: state.door ? 1 : 0, veil: state.veiled ? 1 : 0 };
    if (aside.door !== want.door || aside.veil !== want.veil || (state.veiled && aside.findings) || (!state.veiled && ctx.mock && !aside.findings)) throw new Error(`the audit run's aside, ${state.name}: ${JSON.stringify(aside)}`);
    await open(page, ctx, `/runs/${slug}?tab=files${state.q ? `&${state.q}` : ""}`, ".file-table");
    const claims = page.locator(".file-table tbody tr", { hasText: "claims.json" }).first();
    if (await claims.count()) {
      const links = await claims.locator(".file-path a[href]").count();
      if (state.veiled ? links : !links) throw new Error(`the audit run's study/claims.json has ${links ? "a link" : "no link"}, ${state.name}`);
    }
  }
}

// Desktop: a list page's filter row keeps Clear on the row of its controls (no lone control on a second row).
// Clear shows only while a filter is set, so each list opens filtered.
async function filterRow(page, cfg, ctx) {
  for (const url of [`/p/${ctx.ids.project}/runs?health=problem`, `/p/${ctx.ids.project}/interventions?outcome=rejected`]) {
    await open(page, ctx, url, "main .filter-bar-row");
    const tops = await page.locator("main .filter-bar-row").first().evaluate((row) =>
      [...row.children].filter((el) => el.getBoundingClientRect().width > 0).map((el) => ({ what: el.className || el.tagName, top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom) })),
    );
    const clear = tops.find((t) => /filter-bar-clear/.test(t.what));
    const first = tops[0];
    if (!clear) throw new Error(`${url}: a filter is set and the row shows no Clear (${JSON.stringify(tops.map((t) => t.what))})`);
    // the row may wrap; Clear never ends up alone on a row
    const alone = first && clear.top >= first.bottom && !tops.some((t) => t !== clear && t.top < clear.bottom && t.bottom > clear.top);
    if (alone) throw new Error(`${url}: Clear wraps to a row of its own (${JSON.stringify(tops)})`);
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

// The account menu's Getting started (the Menu sheet's on a phone) opens /guide.
async function guideLink(page, cfg, ctx) {
  await open(page, ctx, `/p/${ctx.ids.project}`);
  await accountItem(page, cfg, "Getting started");
  await page.waitForURL((u) => u.pathname === "/guide", { timeout: 10000 });
  await page.locator("main .guide-step").first().waitFor({ timeout: 10000 });
}

// The welcome callout (spec 14 §2.8): at the end of Home, under the runs, and on the projects page, until
// dismissed, then gone for good (localStorage); it says it stays in the account menu. The stored value is put
// back afterwards.
async function welcomeCallout(page, cfg, ctx) {
  const KEY = "cosmos.guideDismissed";
  const home = `/p/${ctx.ids.project}`;
  await open(page, ctx, home, "main .home-runs");
  const before = await page.evaluate((key) => localStorage.getItem(key), KEY);
  try {
    for (const [url, ready] of [
      ["/", "ul.project-grid .project-card"],
      [home, "main .home-runs"],
    ]) {
      await page.evaluate((key) => localStorage.removeItem(key), KEY);
      await open(page, ctx, url, ready);
      const callout = page.locator("main .welcome-callout");
      if (!(await callout.isVisible())) throw new Error(`no welcome callout on ${url} before it is dismissed`);
      if (!(await callout.getByRole("link", { name: "Getting started" }).count())) throw new Error(`${url}: the welcome callout has no Getting started link`);
      if (!/It stays in your account menu\./.test(await callout.innerText())) throw new Error(`${url}: the welcome callout does not say it stays in the account menu`);
      if (url === home) {
        // never above the study card or the runs: it comes after them
        const after = await page.evaluate(() => {
          const note = document.querySelector("main .welcome-callout");
          return [...document.querySelectorAll("main .home-study, main .home-runs")].every((el) => el.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        if (!after) throw new Error("the welcome callout is above Home's study card or runs");
      }
      await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `shell-welcome${url === "/" ? "-projects" : ""}-${cfg.name}.png`) });
    }
    const callout = page.locator("main .welcome-callout");
    await callout.getByRole("button", { name: "Dismiss the welcome note" }).click();
    if (await callout.count()) throw new Error("Dismiss leaves the welcome callout");
    if (!(await focusedOn(page, "#main"))) throw new Error("after Dismiss focus is not on the main content");
    await open(page, ctx, home, "main .home-runs");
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

// ------------------------------------------------------------------ the place kept on Back (spec 14 §2.8)

/** Two animation frames: ScrollMemory writes a scrolled place on the next frame. */
const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Waits until nothing is held and nothing is loading. */
async function restored(page) {
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-restoring") && !document.querySelector(".skeleton"), null, { timeout: 15000 });
}

const topOfSel = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? Math.round(el.getBoundingClientRect().top) : null;
}, sel);

/** Scrolls so `sel` sits at `frac` of the window's height, as far as the page allows; returns its top. */
async function placeAt(page, sel, frac) {
  await page.locator(sel).first().waitFor({ timeout: 15000 });
  await page.evaluate(([s, f]) => {
    const el = document.querySelector(s);
    window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight * f));
  }, [sel, frac]);
  await frames(page);
  return topOfSel(page, sel);
}

const near = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 4;

/** A star late in the run's grid, as a selector. */
async function lateStar(page) {
  const stars = await page.$$eval("a[data-star]", (els) => els.map((a) => a.dataset.star));
  return `a[data-star="${stars[Math.max(0, stars.length - 4)]}"]`;
}

/** On the run page: Enter on a star and Back give the star its place and the focus; a click gives the place only;
 * a reload keeps the place; a new path, or page.goto of the same one, starts at the top. */
async function placeOnBack(page, cfg, ctx) {
  const run = `/runs/${ctx.ids.roll}`;
  await open(page, ctx, run, "a[data-star]");
  const star = await lateStar(page);
  const saved = await placeAt(page, star, 0.6);
  await page.focus(star);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname.startsWith("/samples/"), { timeout: 15000 });
  await restored(page);
  if ((await page.evaluate(() => window.scrollY)) !== 0) throw new Error("a sample opened from a star does not start at the top");
  await page.goBack();
  await restored(page);
  const back = await topOfSel(page, star);
  if (!near(back, saved)) throw new Error(`Back to the run after Enter on a star: the star is at ${back}, not its ${saved}`);
  if (!(await page.evaluate((s) => document.activeElement === document.querySelector(s), star))) throw new Error("Back to the run after Enter on a star: the star has no focus");

  // the same with a click: the place, not the focus
  await page.mouse.click(5, 5);
  const clicked = await placeAt(page, star, 0.5);
  await page.click(star);
  await page.waitForURL((u) => u.pathname.startsWith("/samples/"), { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await restored(page);
  if (!near(await topOfSel(page, star), clicked)) throw new Error(`Back to the run after a click on a star: the star is at ${await topOfSel(page, star)}, not its ${clicked}`);
  const focus = await page.evaluate(() => (document.activeElement === document.body ? "body" : document.activeElement?.tagName));
  if (focus !== "body") throw new Error(`Back to the run after a click: the focus is on ${focus}, not the body`);

  // a reload keeps the place; Back to a run left at its very end returns to the end
  await placeAt(page, star, 0.3);
  const y = await page.evaluate(() => window.scrollY);
  await page.reload();
  await restored(page);
  if (!near(await page.evaluate(() => window.scrollY), y)) throw new Error(`a reload of the scrolled run page is at ${await page.evaluate(() => window.scrollY)}, not ${y}`);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await frames(page);
  const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  // a link in view at the end, opened without scrolling to it
  await page.evaluate(() => {
    const away = (a) => new URL(a.href).pathname !== location.pathname;
    const shown = [...document.querySelectorAll('#main a[href^="/"]')].filter((a) => away(a) && a.getBoundingClientRect().top > 0 && a.getBoundingClientRect().bottom < innerHeight);
    shown.at(-1).focus({ preventScroll: true });
  });
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname !== run, { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await restored(page);
  const atEnd = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight - window.scrollY);
  if (atEnd > 4) throw new Error(`Back to a run left at its end (${end}) stops ${Math.round(atEnd)}px short of it`);

  // a new path starts at the top, and so does page.goto of the same URL
  const sample = await page.evaluate((s) => document.querySelector(s).getAttribute("href"), star);
  await open(page, ctx, sample, "[id^=msg-]");
  await page.evaluate(() => window.scrollTo(0, 600));
  await frames(page);
  await page.locator(`#main a[href="${run}"]`).first().waitFor({ timeout: 15000 });
  await page.evaluate((h) => document.querySelector(`#main a[href="${h}"]`).click(), run);
  await page.waitForURL((u) => u.pathname === run, { timeout: 15000 });
  await restored(page);
  if ((await page.evaluate(() => window.scrollY)) !== 0) throw new Error(`a link from a scrolled sample opens the run at ${await page.evaluate(() => window.scrollY)}, not the top`);
  await placeAt(page, star, 0.3);
  await open(page, ctx, run, "a[data-star]");
  await restored(page);
  if ((await page.evaluate(() => window.scrollY)) !== 0) throw new Error(`page.goto of the run it shows lands at ${await page.evaluate(() => window.scrollY)}, not the top`);
}

/** On the mock, with slow answers (`?mock_slow=1`): the hold keeps the sidebar in view, a wheel during the hold
 * ends it for good, and a scroll from the page's own script does not lose the place. */
async function placeHeld(page, cfg, ctx) {
  if (!ctx.mock) return;
  const run = `/runs/${ctx.ids.roll}?mock_slow=1`;
  const leave = async (star) => {
    await page.click(star);
    await page.waitForURL((u) => u.pathname.startsWith("/samples/"), { timeout: 15000 });
    await restored(page);
  };
  await open(page, ctx, run, "a[data-star]");
  const star = await lateStar(page);

  // a scroll from page script during the hold: the place and, after the keyboard, the focus still come back
  const saved = await placeAt(page, star, 0.6);
  await page.focus(star);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname.startsWith("/samples/"), { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await page.waitForFunction(() => document.documentElement.getAttribute("data-restoring") === "hold", null, { timeout: 15000 });
  if (cfg.viewport.width > 720) {
    const nav = await page.evaluate(() => {
      const r = document.querySelector(".app-nav")?.getBoundingClientRect();
      return r ? r.top <= 0 && r.bottom >= 1 && r.width > 0 : true;
    });
    if (!nav) throw new Error("during a held restore the sidebar leaves the window");
  }
  await page.evaluate(() => window.scrollBy(0, 268));
  await restored(page);
  if (!near(await topOfSel(page, star), saved)) throw new Error(`a script's scroll during the hold loses the place: the star at ${await topOfSel(page, star)}, not ${saved}`);
  if (!(await page.evaluate((s) => document.activeElement === document.querySelector(s), star))) throw new Error("a script's scroll during the hold loses the star's focus");

  // the person's wheel during the hold: the restore stops at once and never jumps late
  const wanted = await page.evaluate(() => window.scrollY);
  await leave(star);
  await page.goBack();
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-restoring"), null, { timeout: 15000 }).catch(() => undefined);
  await page.mouse.move(cfg.viewport.width / 2, cfg.viewport.height / 2);
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(600); // the wheel's own scroll ends; nothing may be held after it
  if (await page.evaluate(() => document.documentElement.hasAttribute("data-restoring"))) throw new Error("a wheel during a held restore leaves data-restoring");
  const y1 = await page.evaluate(() => window.scrollY);
  await page.waitForTimeout(1500); // a late jump would show by now
  const y2 = await page.evaluate(() => window.scrollY);
  if (y1 === wanted || y1 !== y2) throw new Error(`a wheel during a held restore: at ${y1} then ${y2} (the saved place ${wanted})`);
}

/** The study: a citation on the Claims tab by keyboard and Back; a #b- landing scrolled further, out and Back. */
async function placeStudy(page, cfg, ctx) {
  if (!ctx.mock) return;
  const study = "/studies/st4dy7ab";
  await open(page, ctx, `${study}?tab=claims`, ".claims-group-title");
  const show = page.getByRole("button", { name: "Show the verdicts", exact: true });
  if (await show.count()) await show.first().click();
  await page.locator('#main a[href^="/samples/"]').first().waitFor({ timeout: 15000 });
  const cite = await page.$eval('#main a[href^="/samples/"]', (a) => a.getAttribute("href"));
  const sel = `#main a[href="${cite}"]`;
  const saved = await placeAt(page, sel, 0.6);
  await page.focus(sel);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname.startsWith("/samples/"), { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await restored(page);
  if (!near(await topOfSel(page, sel), saved)) throw new Error(`Back to the Claims tab: the citation is at ${await topOfSel(page, sel)}, not its ${saved}`);
  if (!(await page.evaluate((s) => document.activeElement === document.querySelector(s), sel))) throw new Error("Back to the Claims tab after Enter on a citation: the citation has no focus");

  // a #b- link lands a third down; scrolled 300px further, a report and Back come back to the scrolled place
  await open(page, ctx, `${study}?tab=writeup`, ".writeup-row");
  const report = "/runs/a7u2d1ts/reports/report.html";
  const link = await page.$$eval('#main a[href*="#b-"]', (as) => as.map((a) => a.getAttribute("href"))[0]);
  const id = link.split("#")[1];
  await page.evaluate((h) => document.querySelector(`#main a[href="${h}"]`).click(), link);
  await page.waitForFunction((i) => {
    const el = document.getElementById(i);
    return el && Math.abs(el.getBoundingClientRect().top - innerHeight / 3) < 40;
  }, id, { timeout: 15000 }).catch(() => undefined);
  const landed = await topOfSel(page, `#${id}`);
  if (landed === null || Math.abs(landed - cfg.viewport.height / 3) >= 40) throw new Error(`a #b- link puts ${id} at ${landed}, not a third of the way down`);
  const landedY = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollBy(0, 300));
  await frames(page);
  // the place is the rows in view: the landing's selected block loses its controls on the way back, so the page
  // above them is shorter by their height and scrollY alone would not say where the reader is
  const inView = () => page.evaluate(() => {
    const row = [...document.querySelectorAll(".writeup-row[id^='b-']")].find((r) => r.getBoundingClientRect().top >= 0);
    return row ? { id: row.id, top: Math.round(row.getBoundingClientRect().top) } : null;
  });
  const further = await inView();
  await page.evaluate((h) => document.querySelector(`#main a[href="${h}"]`).click(), report);
  await page.waitForURL((u) => u.pathname === report, { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await restored(page);
  const back = further ? await topOfSel(page, `#${further.id}`) : null;
  if (!further || !near(back, further.top) || Math.abs((await page.evaluate(() => window.scrollY)) - landedY) < 100) throw new Error(`Back to the write-up after a #b- landing puts ${further?.id} at ${back}, not where it was left (${further?.top})`);
}

/**
 * Blind review that began after the page read the study (spec 17 §2.4).
 *
 * From another tab (`?mock_blind=late`: the mock starts it just before the write-up or a frame is read): the
 * write-up answers "veiled" to a page that read the study as shown, and the tab draws the veil, never an error;
 * Show the write-up then shows it. An audit run's HTML report does the same through its frame.
 *
 * From this tab: the review page opened by its address starts blind review once its first read is back. Left
 * before that (40ms into an 800ms read), it starts nothing and the write-up shows. Left while the start is on
 * its way (900ms: the read is back, the start lands at 1600), the study page's reads wait for the start, so
 * every tab meets the veil; and the same once it has landed (1900ms).
 */
async function lateVeil(page, cfg, ctx) {
  if (!ctx.mock) return;
  const study = "/studies/st4dy7ab";
  const shows = () =>
    page.evaluate(() => ({ error: !!document.querySelector("#main .error-box"), veil: !!document.querySelector("#main .study-veil"), text: !!document.querySelector("#main .writeup-row") }));
  const settled = async () => {
    await page.locator("#main .study-veil, #main .writeup-row, #main .error-box").first().waitFor({ timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector("#main .skeleton"), null, { timeout: 15000 });
    await page.waitForTimeout(400);
  };

  await page.goto(`${ctx.base}${study}?tab=writeup&mock_blind=late`);
  await settled();
  const late = await shows();
  if (late.error || !late.veil || late.text) throw new Error(`a write-up veiled after the study was read shows ${late.error ? "an error" : late.text ? "the write-up" : "no veil"}, not the veil`);
  await page.getByRole("button", { name: "Show the write-up", exact: true }).click();
  await page.locator("#main .writeup-row").first().waitFor({ timeout: 15000 });
  if ((await shows()).veil) throw new Error("Show the write-up on a late veil leaves the veil");

  await page.goto(`${ctx.base}/runs/a7u2d1ts/reports/report.html?mock_blind=late`);
  await page.locator("#main .study-veil, #main .error-box, #main iframe.report-frame").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  const frame = await page.evaluate(() => ({ error: !!document.querySelector("#main .error-box"), veil: !!document.querySelector("#main .study-veil"), frame: !!document.querySelector("#main iframe.report-frame") }));
  if (frame.error || !frame.veil || frame.frame) throw new Error(`an HTML report veiled after its view was read shows ${frame.error ? "an error" : frame.frame ? "the frame" : "no veil"}, not the veil`);

  for (const [wait, want] of [[40, "text"], [900, "veil"], [1900, "veil"]]) {
    await open(page, ctx, `${study}?tab=writeup&mock_slow=1`, ".writeup-row");
    await page.evaluate(() => {
      window.history.pushState({}, "", "/studies/st4dy7ab/review");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForTimeout(wait);
    await page.goBack();
    await settled();
    await page.waitForTimeout(2000);
    const seen = await shows();
    if (seen.error || !seen[want] || seen[want === "veil" ? "text" : "veil"]) {
      throw new Error(`Back from the review page after ${wait}ms: the Write-up tab shows ${JSON.stringify(seen)}, not ${want === "veil" ? "the veil" : "the write-up"} alone`);
    }
    if (want !== "veil") continue;
    // the other tabs read with the start too: no verdict on the Claims tab
    await page.getByRole("tab", { name: /^Claims/ }).click();
    await page.locator("#main .claim-row, #main .claims-group-title").first().waitFor({ timeout: 15000 });
    if (!(await page.locator("#main .study-veil").count())) throw new Error(`Back from the review page after ${wait}ms: the Claims tab shows no veil`);
  }
}

/** A share link's run: Enter on a star and Back give the star its place and the focus. */
async function placeShared(page, cfg, ctx) {
  if (!ctx.mock) return;
  await open(page, ctx, `/s/${MOCK_SHARE_RUN}`, "a[data-star]");
  const star = await lateStar(page);
  const saved = await placeAt(page, star, 0.6);
  await page.focus(star);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname.includes("/samples/"), { timeout: 15000 });
  await restored(page);
  await page.goBack();
  await restored(page);
  if (!near(await topOfSel(page, star), saved)) throw new Error(`Back to a share link's run: the star is at ${await topOfSel(page, star)}, not its ${saved}`);
  if (!(await page.evaluate((s) => document.activeElement === document.querySelector(s), star))) throw new Error("Back to a share link's run after Enter on a star: the star has no focus");
}

// ------------------------------------------------------------------ command line: the mock build

/** The shell's checks of spec 14 that also run alone against the mock build (`--shell`), at one configuration. */
function shellMockChecks(phone) {
  return [scope, missing, menus, accountHelp, overlayFeedback, focusedShell, skipLink, themeSwitch, homePage, studiesPage, guideLink, welcomeCallout, mockBadge, ...(phone ? [phoneTopbar, touchTargets] : [titleEdge, tabletRail])];
}

/** The run page's checks of spec 18 that also run alone against the mock build (`--run`), at one configuration: the
 * mock has the states they read (three findings, a run with parse warnings, one without a baseline, a thread that
 * mentions the viewer, the study's audit run shown, with `?mock_blind=1` and with `?mock_seen=1`). */
function runMockChecks(phone) {
  return [runCrumbs, runHeader, healthAnchor, colourBy, detailsAnchors, starGrid, baselineLine, runAside, placeOnBack, placeHeld, placeStudy, lateVeil, placeShared, ...(phone ? [runFold, gridFits] : [compareCells])];
}

/** What the mock's data says (web/src/mock/home.ts): ma-auto-evals' newest study, shown and never reviewed blind, with a write-up
 * and items on its shelf; Playground, a project with no run. */
const MOCK_IDS = { project: "evals-lab", roll: "k7q2m4xa", empty: "playground", inspect: "i5n3pq7t", regressed: "k7q2m4xa" };
/** The mock's share link to the rich run and its study's audit run (web/src/mock: fixtures.ts, studies.ts). */
const MOCK_SHARE_RUN = "css_demo0003_0123456789abcdefghijklmnopqrstuv";
const MOCK_AUDIT_RUN = "a7u2d1ts";
/** What runDetails needs of the mock's runs: the one with parse warnings and the rich run's three findings. */
const MOCK_RUNS = [
  { slug: "a9d4k1ze", warnings: ["malformed orbit_audit_intervention record"], findings: [] },
  { slug: "k7q2m4xa", warnings: [], findings: [{}, {}, {}] },
];
const MOCK_NO_BASELINE = "n0b4s3ln";
/** The rich run's open threads as the run aside reads them: the one that mentions the viewer is older (shared.test.ts). */
const MOCK_THREADS = [
  { target_type: "message", target_id: "101:branch-2:9", mentions_me: true, last_at: "1" },
  { target_type: "run", target_id: "k7q2m4xa", mentions_me: false, last_at: "2" },
];
const MOCK_FACTS = { study: { slug: "st4dy7ab", audit: { status: "ready" }, claims: { total: 9, answered_by_you: 0 }, seen: true, blind: "none", has_writeup: true }, shelf: 5 };

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const shell = argv.includes("--shell");
  const runPage = argv.includes("--run");
  if (!argv.includes("--guide") && !shell && !runPage) throw new Error("only the guide's, the shell's and the run page's checks run alone: pass --guide, --shell or --run");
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
    ].filter((c) => !arg("configs") || arg("configs").split(",").includes(c.name))) {
      const context = await checkContext(browser, options);
      const page = await context.newPage();
      page.on("pageerror", (err) => problems.push(`${name}: page error: ${err.message}`));
      const found = [];
      // --only placeStudy,lateVeil runs those checks of the chosen list alone (while working on one)
      const only = arg("only")?.split(",");
      const all = runPage ? runMockChecks(options.viewport.width < 720) : shell ? shellMockChecks(options.viewport.width < 720) : [...GUIDE_CHECKS, guideMockStates];
      const checks = only ? all.filter((c) => only.includes(c.name)) : all;
      if (only && !checks.length) throw new Error(`--only ${only.join(",")}: no check of that name in this list`);
      await run(page, { name, ...options }, { base, out, ids: MOCK_IDS, facts: MOCK_FACTS, mock: true, timings: {}, problems: found }, checks);
      await context.close();
      problems.push(...found);
      console.log(`shell.cjs ${runPage ? "--run" : shell ? "--shell" : "--guide"}@${name}: ${found.length ? `${found.length} problem(s)` : "ok"}`);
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
