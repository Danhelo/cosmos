// UI refresh checks for the kit (package A). browser_check.cjs calls run() once per configuration.
//
// - The server's own build does not serve the gallery: /dev/kit is the app's not-found page there.
// - When a mock build is at hand (KIT_DIST, or web/dist-mock: `npm run build:mock`), it is served on a free
//   loopback port and /dev/kit is checked in the configuration's viewport and theme: no console errors and no
//   request to another host (the fonts are self-hosted), unique ids, the tabs' labelling and arrow keys, the
//   section nav's one form per width, no sideways scroll with the page as it is and with each dialog, sheet,
//   popover and menu open, every dialog's radius (10px), shadow (--shadow-overlay) and ::backdrop (--scrim),
//   Esc closing it with focus back on its trigger, a bottom sheet under 720px, a dialog's footer hint (a
//   keyboard hint hidden on touch screens, an error there shown and announced on every screen, inside the
//   window, with the buttons still on one row), the filter bar's phone sheet, a
//   2px focus outline on a button, link, tab, FilterChip and menu item, the touch heights under
//   (hover: none) (buttons, chips, segments, facets and the saved searches' icon buttons), the overflow menu
//   from the keyboard (Enter opens it on its first item, ArrowDown moves on, Esc returns to the button,
//   ArrowUp opens it on its last item), the toasts (three at most, the dropped one's timer cleared), and
//   contrast.cjs's audit with zero failures. It saves kit-<config>.png. Without a mock build these are
//   skipped, with a note.
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { audit, lines } = require("./contrast.cjs");

const REPO = path.resolve(__dirname, "..", "..");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};
const READY = "main .devkit-icons li";

function mockDist() {
  const dir = path.resolve(process.env.KIT_DIST || path.join(REPO, "web", "dist-mock"));
  return fs.existsSync(path.join(dir, "index.html")) ? dir : null;
}

/** Serves `dist` on a free loopback port, every unknown path answered with index.html (the SPA). */
function serve(dist) {
  const server = http.createServer((req, res) => {
    let file = path.join(dist, decodeURIComponent(req.url.split("?")[0]));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {
  const problem = (msg) => ctx.problems.push(`kit.cjs@${cfg.name}: ${msg}`);

  // the server's build has no gallery
  await page.goto(`${ctx.base}/dev/kit`);
  await page.waitForLoadState("networkidle");
  await page.locator("main").first().waitFor({ timeout: 15000 });
  if (await page.locator(".devkit-section").count()) problem("the server's build serves /dev/kit");

  const dist = mockDist();
  if (!dist) {
    if (cfg.name === "light-1280") console.log("kit.cjs: no mock build (npm run build:mock, or KIT_DIST): /dev/kit checks skipped");
    return;
  }
  const server = await serve(dist);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { name, ...options } = cfg;
  const context = await page.context().browser().newContext(options);
  try {
    await gallery(context, origin, cfg, ctx, problem);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function gallery(context, origin, cfg, ctx, problem) {
  const phone = cfg.viewport.width <= 720;
  const check = (ok, msg) => {
    if (!ok) problem(msg);
  };
  // the toasts' timers, to see that a dropped toast's timer is cleared
  await context.addInitScript(() => {
    window.__timers = [];
    window.__cleared = [];
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => {
      const id = set(fn, ms, ...args);
      // a toast's timer: 4 s, or 6 s with an action
      if (ms === 4000 || ms === 6000) window.__timers.push(id);
      return id;
    };
    window.clearTimeout = (id) => {
      window.__cleared.push(id);
      return clear(id);
    };
  });
  const page = await context.newPage();
  page.on("console", (msg) => msg.type() === "error" && problem(`console error: ${msg.text()}`));
  page.on("pageerror", (err) => problem(`page error: ${err.message}`));
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith(origin) && !url.startsWith("data:")) problem(`request to another host: ${url}`);
  });
  await page.goto(`${origin}/dev/kit`);
  await page.locator(READY).first().waitFor({ timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  const sideways = (state) =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).then((over) => check(over <= 0, `${state}: the page scrolls sideways by ${over}px`));

  // keyboard focus: a 2px outline on each kind of control (Tab first, so focus counts as from the keyboard)
  await page.keyboard.press("Tab");
  const targets = {
    button: "main .devkit-section .btn:not(:disabled)",
    link: "main .crumbs a",
    tab: "main [role=tab]",
    FilterChip: "main .filter-chip",
    "menu item": "main .devkit-menu [role=menuitem]",
  };
  for (const [what, selector] of Object.entries(targets)) {
    const ring = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.focus();
      const s = getComputedStyle(el);
      return { visible: el.matches(":focus-visible"), style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    }, selector);
    check(ring && ring.visible && ring.style !== "none" && ring.width >= 2, `focus outline on a ${what} (${selector}): ${JSON.stringify(ring)}`);
  }

  // ids, tabs, section nav
  const dup = await page.$$eval("[id]", (els) => els.map((e) => e.id).filter((id, i, all) => all.indexOf(id) !== i));
  check(dup.length === 0, `duplicate ids: ${dup.join(", ")}`);
  const labelled = await page.$eval("[role=tabpanel]", (panel) => document.getElementById(panel.getAttribute("aria-labelledby"))?.getAttribute("aria-selected") === "true");
  check(labelled, "the tab panel's aria-labelledby names the selected tab");
  await page.focus("[role=tab][aria-selected=true]");
  await page.keyboard.press("ArrowRight");
  const next = await page.evaluate(() => document.activeElement?.textContent ?? "");
  check(/Branches/.test(next), `ArrowRight moves to the next tab (focus on "${next}")`);
  const nav = await page.evaluate(() => ({
    list: getComputedStyle(document.querySelector(".section-nav-group")).display,
    select: getComputedStyle(document.querySelector(".section-nav-select")).display,
  }));
  check(phone ? nav.list === "none" && nav.select !== "none" : nav.list !== "none" && nav.select === "none", `the section nav shows one form: ${JSON.stringify(nav)}`);
  await sideways("/dev/kit");

  // touch heights: buttons 40; small buttons, chips, segments, facets and the saved searches' buttons 32
  if (await page.evaluate(() => matchMedia("(hover: none)").matches)) {
    const short = await page.$$eval("main .btn, main .chip.filter-chip, main .segmented button, main .pick-list button", (els) =>
      els
        .filter((el) => el.getClientRects().length && !el.closest(".devkit-menu"))
        .map((el) => ({
          text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30),
          // a removable chip's outline is its wrapper's
          h: (el.closest(".filter-chip-removable") ?? el).getBoundingClientRect().height,
          need: el.matches(".btn:not(.btn-small)") ? 40 : 32,
        }))
        .filter((b) => b.h + 0.5 < b.need),
    );
    check(short.length === 0, `under (hover: none) these are too short: ${JSON.stringify(short.slice(0, 5))}`);
  }

  // contrast: zero failures on the gallery
  const failures = await audit(page, "main");
  check(failures.length === 0, `contrast: ${failures.length} failure(s): ${lines("/dev/kit", failures).slice(0, 8).join("; ")}`);
  await page.screenshot({ path: path.join(ctx.out, `kit-${cfg.name}.png`), fullPage: true });
  // a full-page screenshot turns a phone's touch emulation off until the next load ((hover: none) and
  // (pointer: coarse) stop matching), and the checks below need it
  await page.reload();
  await page.locator(READY).first().waitFor({ timeout: 20000 });

  // overlays: every dialog the same, a bottom sheet on phones, Esc closes it and focus returns
  const expected = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "color: var(--scrim); box-shadow: var(--shadow-overlay)";
    document.body.append(probe);
    const s = getComputedStyle(probe);
    const out = { scrim: s.color, shadow: s.boxShadow };
    probe.remove();
    return out;
  });
  const dialog = async (label, trigger, opened) => {
    await page.locator(trigger).first().evaluate((el) => el.setAttribute("data-kit-trigger", ""));
    await page.locator(trigger).first().click();
    const box = page.locator(opened).first();
    await box.waitFor({ timeout: 5000 });
    const got = await box.evaluate((d) => {
      const r = d.getBoundingClientRect();
      const s = getComputedStyle(d);
      return { radius: s.borderTopLeftRadius, shadow: s.boxShadow, scrim: getComputedStyle(d, "::backdrop").backgroundColor, w: r.width, bottom: r.bottom };
    });
    check(got.radius === "10px", `${label}: radius ${got.radius}`);
    check(got.shadow === expected.shadow, `${label}: shadow ${got.shadow}, not --shadow-overlay`);
    check(got.scrim === expected.scrim, `${label}: backdrop ${got.scrim}, not --scrim ${expected.scrim}`);
    if (phone) check(Math.abs(got.w - cfg.viewport.width) < 1 && Math.abs(got.bottom - cfg.viewport.height) < 1, `${label}: not a bottom sheet (${JSON.stringify(got)})`);
    await sideways(`${label} open`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
    const back = await page.evaluate(() => {
      const trigger = document.querySelector("[data-kit-trigger]");
      trigger?.removeAttribute("data-kit-trigger");
      return { open: !!document.querySelector("dialog[open]"), focus: !!trigger && document.activeElement === trigger };
    });
    check(!back.open && back.focus, `${label}: Esc closes it and focus returns to its trigger (${JSON.stringify(back)})`);
  };
  await dialog("Dialog", "main button:has-text('Open dialog')", "dialog.dialog[open]");
  await dialog("Sheet", "main button:has-text('Open sheet')", "dialog.dialog[open]");
  await dialog("ConfirmDialog", "main button:has-text('Delete…')", "dialog.dialog[open]");

  // the footer's hint: a keyboard hint goes on touch screens; an error there stays, seen and announced (a phone
  // that hid it would send nothing and say nothing), inside the window, and the buttons do not stack beside it
  const touch = await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches);
  check(touch === !!cfg.hasTouch, `(hover: none) and (pointer: coarse) is ${touch} with hasTouch ${!!cfg.hasTouch}`);
  await dialog("Dialog with an error", "main button:has-text('Dialog with an error')", "dialog.dialog[open]");
  await page.locator("main button:has-text('Open dialog')").first().click();
  await page.locator("dialog.dialog[open] .dialog-foot").first().waitFor({ timeout: 5000 });
  const keys = await page.evaluate(() => document.querySelector("dialog[open] .dialog-hint")?.getClientRects().length ?? -1);
  check(touch ? keys === 0 : keys > 0, `the dialog's keyboard hint is ${keys > 0 ? "shown" : "hidden"} ${touch ? "on a touch screen" : "with a mouse"}`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
  await page.locator("main button:has-text('Dialog with an error')").first().click();
  await page.locator("dialog.dialog[open] .dialog-foot").first().waitFor({ timeout: 5000 });
  const announced = await page.locator("dialog[open]").getByRole("alert").isVisible();
  const foot = await page.evaluate(() => {
    const d = document.querySelector("dialog[open]");
    const alert = d.querySelector(".dialog-foot [role=alert]")?.getBoundingClientRect();
    const box = d.getBoundingClientRect();
    const tops = [...d.querySelectorAll(".dialog-actions .btn")].map((b) => Math.round(b.getBoundingClientRect().top));
    return {
      alert: !!alert && alert.width > 0 && alert.height > 0,
      inside: !!alert && alert.left >= box.left && alert.right <= box.right && alert.top >= 0 && alert.bottom <= window.innerHeight,
      buttons: tops.length,
      oneRow: tops.every((t) => t === tops[0]),
    };
  });
  check(announced && foot.alert && foot.inside, `the error in a dialog's footer is not shown and announced (${JSON.stringify({ announced, ...foot })})`);
  check(foot.buttons === 2 && foot.oneRow, `the dialog's buttons stack beside the error in its footer (${JSON.stringify(foot)})`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
  if (phone) {
    const open = page.locator("main .filter-bar-open");
    check(/^Filters \(\d+\)$/.test(((await open.textContent()) || "").trim()), "the filter bar's phone button reads Filters (n)");
    await dialog("FilterBar sheet", "main .filter-bar-open", "dialog.dialog[open]");
  } else {
    check((await page.locator("main .filter-bar-open").count()) === 0, "the filter bar shows its phone button on a wide screen");
  }

  // popover and menu: open, no sideways scroll, Esc closes
  const popup = async (label, trigger, opened) => {
    await page.locator(trigger).first().click();
    await page.locator(opened).first().waitFor({ timeout: 5000 });
    await sideways(`${label} open`);
    await page.keyboard.press("Escape");
    await page.locator(opened).first().waitFor({ state: "hidden", timeout: 3000 }).catch(() => problem(`${label}: Esc does not close it`));
  };
  await popup("Popover", "main .devkit-section summary:has-text('Popover')", "main .devkit-section details.popover[open] > .popover-panel");
  await popup("OverflowMenu", "main .devkit-section summary[aria-label='More actions']", "main .devkit-section details.overflow-menu[open] [role=menu]");

  // the overflow menu from the keyboard: focus moves into the menu when it opens, Esc brings it back
  const menuButton = page.locator("main .devkit-section summary[aria-label='More actions']").first();
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      const items = [...(el?.closest("[role=menu]")?.querySelectorAll("[role=menuitem]:not(:disabled):not([aria-disabled=true])") ?? [])];
      return { role: el?.getAttribute("role") ?? el?.tagName.toLowerCase(), index: items.indexOf(el), count: items.length, open: !!document.querySelector("details.overflow-menu[open]") };
    });
  const settle = () => page.waitForTimeout(150);
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await settle();
  const onOpen = await focused();
  check(onOpen.open && onOpen.role === "menuitem" && onOpen.index === 0, `OverflowMenu: Enter opens it with focus on the first item (${JSON.stringify(onOpen)})`);
  await page.keyboard.press("ArrowDown");
  const moved = await focused();
  check(moved.role === "menuitem" && moved.index === 1, `OverflowMenu: ArrowDown moves to the next item (${JSON.stringify(moved)})`);
  await page.keyboard.press("Escape");
  await settle();
  const closed = await page.evaluate(() => ({ open: !!document.querySelector("details.overflow-menu[open]"), summary: document.activeElement?.tagName.toLowerCase() }));
  check(!closed.open && closed.summary === "summary", `OverflowMenu: Esc closes it with focus back on its button (${JSON.stringify(closed)})`);
  await page.keyboard.press("ArrowUp");
  await settle();
  const fromEnd = await focused();
  check(fromEnd.open && fromEnd.role === "menuitem" && fromEnd.index === fromEnd.count - 1, `OverflowMenu: ArrowUp on its button opens it on the last item (${JSON.stringify(fromEnd)})`);
  await page.keyboard.press("Escape");
  await settle();
  if (!phone) await popup("More filters", "main .filter-bar summary:has-text('More filters')", "main .filter-bar details.popover[open] > .popover-panel");

  // toasts: four in a row keep three, and the dropped one's timer is cleared at once
  for (let i = 0; i < 4; i++) await page.locator("main button:has-text('Toast')").first().click();
  await page.waitForTimeout(100);
  const toasts = await page.evaluate(() => ({ shown: document.querySelectorAll(".toast").length, first: window.__timers[0], cleared: window.__cleared.slice() }));
  check(toasts.shown === 3, `${toasts.shown} toasts shown, not 3`);
  check(toasts.cleared.includes(toasts.first), "the dropped toast's timer is not cleared");
  await sideways("toasts shown");
}

module.exports = { run };
