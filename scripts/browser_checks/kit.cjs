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
//   window, with the buttons still on one row), a type-to-confirm dialog opening with focus in its field and
//   Enter there confirming only once the name is typed, the filter bar's phone sheet, a
//   2px focus outline on a button, link, tab, FilterChip and menu item, the touch heights under
//   (hover: none) (buttons, chips, segments, facets and the saved searches' icon buttons), the overflow menu
//   from the keyboard (Enter opens it on its first item, ArrowDown moves on, Esc returns to the button,
//   ArrowUp opens it on its last item), the toasts (three at most, the dropped one's timer cleared, the clock
//   stopped under the pointer, a failure as one role=alert toast with its icon, inside an open dialog on top
//   of it and, on a phone, off the sheet's buttons, back on the page when it closes and drawn in place there,
//   not entered again; after a keyboard Undo focus back on the button that showed it and the next toast gone
//   on time; one height with or without an action, and full width inside the gutters on phones), the section
//   nav's phone select (current item, counts) and alert count, PageHeader's actions on the title's row with
//   the meta line under it (under the meta line on phones, unless the header is compact), a table in a flush
//   panel edge to edge, and contrast.cjs's audit with zero failures on the page, in every dialog and on the
//   toasts, and the Motion section (spec 19 §6.3: the tab marker under the selected tab after ArrowRight, the six
//   drawings, a sheet that Escape closes at once with focus back on phones, a CopyButton that keeps its box,
//   placeholders that differ from --bg, --surface and --surface-2). Its contexts run under reduced motion
//   (checkContext). It saves kit-<config>.png. Without a mock build these are skipped, with a note.
//
// Without a server: `node scripts/browser_checks/kit.cjs [--dist web/dist-mock] [--out DIR] [--configs ...]`
// runs the gallery checks alone and exits 1 on a problem.
"use strict";

const path = require("node:path");
const { audit, lines, selfTest } = require("./contrast.cjs");
const { mockDist, serve } = require("./mock.cjs");
const { checkContext } = require("./theme.cjs");

const READY = "main .devkit-icons li";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {
  const problem = (msg) => ctx.problems.push(`kit.cjs@${cfg.name}: ${msg}`);
  // the contrast gate's own logic (it needs no page)
  if (cfg.name === "light-1280") for (const wrong of selfTest()) problem(wrong);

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
  const context = await checkContext(page.context().browser(), options);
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
  // the phone select names the current item and shows the counts; an alert count is the solid one
  const select = await page.evaluate(() => {
    const el = document.querySelector("main .section-nav-select");
    return {
      value: el?.value,
      counted: [...(el?.options ?? [])].find((o) => o.value === "/admin/projects")?.textContent ?? "",
      alert: !!document.querySelector("main .section-nav a[href='/admin/projects'] .facet-count-action"),
    };
  });
  check(select.value === "/dev/kit" && /\(3\)$/.test(select.counted) && select.alert, `the section nav's select and counts: ${JSON.stringify(select)}`);
  // PageHeader: the actions on the title's row at the right and the meta line under it (wide); on phones the
  // meta line under the title and the actions on a row of their own after it, from the left edge, unless the
  // header is compact (one short action: on the title's row on every width)
  const heads = await page.evaluate(() => {
    const box = (sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) } : null;
    };
    const parts = (head) => ({ h1: box(`${head} h1`), meta: box(`${head} .page-header-meta`), actions: box(`${head} .head-actions`) });
    return { main: parts("main .page-head"), compact: parts("main .devkit-compact-head .page-head") };
  });
  // on the title's row: the actions' middle within the title's line, and at the right
  const onTitleRow = (h) => !!h.h1 && !!h.actions && (h.actions.top + h.actions.bottom) / 2 >= h.h1.top && (h.actions.top + h.actions.bottom) / 2 <= h.h1.bottom && h.actions.right > cfg.viewport.width - 40;
  const metaUnder = (h) => !!h.meta && h.meta.top >= Math.max(h.h1.bottom, h.actions.bottom) - 1;
  const { main, compact } = heads;
  if (phone) check(main.h1 && main.meta && main.actions && main.meta.top >= main.h1.bottom - 1 && main.actions.top >= main.meta.bottom - 1 && Math.abs(main.actions.left - main.h1.left) < 1, `PageHeader on a phone: the meta line under the title, then the actions on a row of their own from the left (${JSON.stringify(main)})`);
  else check(onTitleRow(main) && metaUnder(main), `PageHeader: the actions on the title's row at the right, the meta line under it (${JSON.stringify(main)})`);
  check(compact.h1 && onTitleRow(compact) && metaUnder(compact), `a compact PageHeader: its action on the title's row at the right, the meta line under it (${JSON.stringify(compact)})`);
  // a table in a flush panel runs edge to edge (no negative margin into padding the panel has not got)
  const flush = await page.evaluate(() => {
    const panel = document.querySelector("main .devkit-flush-table");
    const wrap = panel?.querySelector(".table-wrap");
    if (!panel || !wrap) return null;
    const p = panel.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    return { left: w.left - p.left, right: p.right - w.right };
  });
  check(flush && flush.left === 1 && flush.right === 1, `the table in a flush panel: ${JSON.stringify(flush)} from the panel's edges (want its 1px border)`);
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
  await page.screenshot({ animations: "disabled", path: path.join(ctx.out, `kit-${cfg.name}.png`), fullPage: true });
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
    const inside = await audit(page, "dialog[open]");
    check(inside.length === 0, `${label}: contrast: ${lines(label, inside).slice(0, 4).join("; ")}`);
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

  // type to confirm: focus starts in the field (not on Close), and Enter there confirms once the name matches
  await page.locator("main button:has-text('Delete…')").first().click();
  await page.locator("dialog.dialog[open] input").first().waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  const typing = await page.evaluate(() => ({ tag: document.activeElement?.tagName.toLowerCase(), inForm: !!document.activeElement?.closest("dialog[open] form") }));
  check(typing.tag === "input" && typing.inForm, `ConfirmDialog with typeToConfirm: focus starts in its field (${JSON.stringify(typing)})`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(100);
  check((await page.locator("dialog[open]").count()) === 1, "ConfirmDialog: Enter confirms before the name is typed");
  await page.keyboard.type("playground");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
  check((await page.locator("dialog[open]").count()) === 0, "ConfirmDialog: Enter in its field with the name typed does not confirm");
  if (await page.locator("dialog[open]").count()) {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
  }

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

  // the pointer on the toasts stops their clocks (wide screens: a phone has no pointer to rest there)
  if (!phone) {
    const before = await page.evaluate(() => window.__cleared.length);
    await page.locator(".toast").first().hover();
    const stopped = await page.evaluate(() => window.__cleared.length);
    check(stopped - before >= 3, `hovering the toasts stops their timers (${stopped - before} cleared)`);
    await page.mouse.move(0, 0);
  }

  // a failure is announced at once and drawn with its icon; the same note twice is one toast
  await page.locator("main button:has-text('Failure note')").first().click();
  await page.locator("main button:has-text('Failure note')").first().click();
  await page.locator(".toast-danger").first().waitFor({ timeout: 3000 });
  const danger = await page.evaluate(() => ({ count: document.querySelectorAll(".toast-danger").length, alert: document.querySelector(".toast-danger")?.getAttribute("role"), icon: !!document.querySelector(".toast-danger .toast-icon") }));
  check(danger.count === 1 && danger.alert === "alert" && danger.icon, `a failure toast: ${JSON.stringify(danger)} (want one, role=alert, with its icon)`);
  const toastContrast = await audit(page, ".toasts");
  check(toastContrast.length === 0, `toasts: contrast: ${lines("toasts", toastContrast).slice(0, 4).join("; ")}`);

  // inside a modal dialog the toasts move into it: above the backdrop, on top, clickable; on a phone at the
  // top of the screen, off the sheet's buttons
  await page.locator("main button:has-text('Open dialog')").first().click();
  await page.locator("dialog[open] button:has-text('Copy link')").first().click();
  await page.locator("dialog[open] .toast").first().waitFor({ timeout: 3000 });
  const over = await page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    const toast = [...dialog.querySelectorAll(".toast")].pop();
    const t = toast.getBoundingClientRect();
    const hit = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);
    const foot = dialog.querySelector(".dialog-foot")?.getBoundingClientRect();
    return { onTop: !!hit && toast.contains(hit), top: t.top, bottom: t.bottom, dialogTop: dialog.getBoundingClientRect().top, footTop: foot ? foot.top : null };
  });
  check(over.onTop, `a toast from inside a dialog is not on top of it (${JSON.stringify(over)})`);
  if (phone) check(over.bottom <= over.dialogTop || (over.footTop !== null && over.bottom <= over.footTop), `in a bottom sheet the toast covers the sheet's buttons (${JSON.stringify(over)})`);
  const dialogContrast = await audit(page, "dialog[open] .toasts");
  check(dialogContrast.length === 0, `toasts in a dialog: contrast: ${lines("toasts", dialogContrast).slice(0, 4).join("; ")}`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 3000 }).catch(() => undefined);
  const back = await page.evaluate(() => ({ inBody: !!document.querySelector("body > .toasts"), inDialog: !!document.querySelector("dialog .toasts") }));
  check(back.inBody && !back.inDialog, `the toasts go back to the page when the dialog closes (${JSON.stringify(back)})`);

  // useConfirm: the kit's ConfirmDialog answers the question, and focus goes back to the button that asked
  const asker = page.locator("main button:has-text('useConfirm')").first();
  await asker.click();
  const ask = page.locator("dialog[open]");
  await ask.getByRole("button", { name: "Revoke", exact: true }).waitFor({ timeout: 3000 });
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.locator(".toast", { hasText: "Kept" }).first().waitFor({ timeout: 3000 });
  const answered = await page.evaluate(() => ({ open: !!document.querySelector("dialog[open]"), focus: document.activeElement?.textContent?.trim() }));
  check(!answered.open && answered.focus === "useConfirm", `useConfirm: Cancel answers it and focus returns to the button (${JSON.stringify(answered)})`);

  // a keyboard Undo: the toast goes, focus goes back to the button that showed it, and the clock runs again
  // (removing the focused action fires no blur), so the next toast goes on time
  await page.reload();
  await page.locator(READY).first().waitFor({ timeout: 20000 });
  await page.locator("main button:has-text('Toast')").first().click();
  await page.locator(".toast-action").first().waitFor({ timeout: 3000 });
  await page.locator(".toast-action").first().focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector(".toast"), null, { timeout: 3000 }).catch(() => undefined);
  const undone = await page.evaluate(() => {
    const el = document.activeElement;
    return { toasts: document.querySelectorAll(".toast").length, focus: !el || el === document.body ? "body" : el.textContent?.trim().slice(0, 40) || el.tagName };
  });
  check(undone.toasts === 0 && undone.focus === "Toast", `keyboard Undo: the toast goes and focus returns to the button that showed it (${JSON.stringify(undone)})`);
  if (!phone) await page.mouse.move(5, 5);
  const shownAt = Date.now();
  await page.locator("main button:has-text('Saved note')").first().click();
  if (!phone) await page.mouse.move(5, 5);
  const gone = await page.waitForFunction(() => !document.querySelector(".toast"), null, { timeout: 7000, polling: 100 }).then(
    () => true,
    () => false,
  );
  const after = Date.now() - shownAt;
  check(gone && after < 5500, `after a keyboard Undo the next toast ${gone ? `goes only after ${after} ms` : "is still there after 7 s"} (want about 4 s)`);

  // a toast that moves with the stack (out of a closing dialog) is the same toast, drawn in place: no entry
  // again (a failure would be announced again)
  await page.locator("main button:has-text('Open dialog')").first().click();
  await page.locator("dialog[open] button:has-text('Copy link')").first().click();
  await page.locator("dialog[open] .toast").first().waitFor({ timeout: 3000 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]") && document.querySelector("body > .toasts .toast"), null, { timeout: 3000 }).catch(() => undefined);
  const relaid = await page.evaluate(() => {
    const t = document.querySelector("body > .toasts .toast");
    return t ? { cls: t.className, entering: t.getAnimations().some((a) => a.animationName === "rise-in") } : null;
  });
  check(relaid && /\btoast-moved\b/.test(relaid.cls) && !relaid.entering, `a toast that moves out of a closing dialog enters again (${JSON.stringify(relaid)})`);

  // one height with or without an action; on phones one full-width stack inside the 16px gutters
  await page.locator("main button:has-text('Toast')").first().click();
  await page.locator("main button:has-text('Saved note')").first().click();
  await page.waitForTimeout(300);
  const stack = await page.evaluate(() =>
    [...document.querySelectorAll("body > .toasts .toast")].map((t) => {
      const r = t.getBoundingClientRect();
      return { left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height), action: !!t.querySelector(".toast-action") };
    }),
  );
  check(stack.length >= 2 && new Set(stack.map((t) => t.h)).size === 1, `toasts with and without an action differ in height: ${JSON.stringify(stack)}`);
  if (touch) check(stack.every((t) => t.h >= 40), `on a touch screen a toast is under 40px tall: ${JSON.stringify(stack)}`);
  if (phone) check(stack.every((t) => t.left === 16 && t.w === cfg.viewport.width - 32), `on a phone the toasts are not one full-width stack inside the gutters: ${JSON.stringify(stack)}`);

  await page.reload();
  await page.locator(READY).first().waitFor({ timeout: 20000 });
  await motionSection(page, cfg, check);
  await comforts(page, cfg, check);
}

/** The value of a colour token, as computed. */
const tokenColour = (page, name) => page.evaluate((n) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${n})`;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}, name);

/**
 * The comforts' kit (RULINGS seventh round): the Column handle specimen (a separator with its value; focused from
 * the keyboard, its 2px line in --focus and no outline) over 1100px, and the Peek section: a card on hover and on
 * keyboard focus with role tooltip, closed by Escape, inside the 12px gutters with a mouse at 390 and at 1440 with
 * its paragraph pushed to the right edge, and a post's text cut at six lines.
 */
async function comforts(page, cfg, check) {
  const HANDLE = ".devkit-resize .column-handle";
  if (cfg.viewport.width > 1100) {
    const h = await page.locator(HANDLE).evaluate((el) => ({ role: el.getAttribute("role"), now: el.getAttribute("aria-valuenow") }));
    check(h.role === "separator" && /^\d+$/.test(h.now ?? ""), `the Column handle specimen is ${h.role} with aria-valuenow ${h.now}`);
    await page.evaluate((sel) => document.querySelector(sel).closest("section").querySelector("a, button, [tabindex='0']:not(.column-handle)")?.focus(), HANDLE);
    let reached = false;
    for (let i = 0; i < 40 && !reached; i += 1) {
      reached = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), HANDLE);
      if (!reached) await page.keyboard.press("Tab");
    }
    if (!reached) {
      await page.locator(HANDLE).evaluate((el) => el.closest("section").scrollIntoView());
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      reached = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), HANDLE);
    }
    check(reached, "Tab does not reach the Column handle specimen");
    if (reached) {
      const focusColour = await tokenColour(page, "--focus");
      await page.waitForFunction(([sel, c]) => getComputedStyle(document.querySelector(sel), "::after").backgroundColor === c, [HANDLE, focusColour], { timeout: 5000 }).catch(() => undefined);
      const look = await page.locator(HANDLE).evaluate((el) => ({ after: getComputedStyle(el, "::after").backgroundColor, width: getComputedStyle(el, "::after").width, outline: getComputedStyle(el).outlineStyle }));
      check(look.after === focusColour && look.width === "2px" && look.outline === "none", `the focused Column handle shows ${JSON.stringify(look)}, not a 2px line in --focus (${focusColour}) and no outline`);
    }
  }

  // the Peek section, in a context of its own with a mouse (no peek on touch)
  const { name, viewport, isMobile, hasTouch, ...options } = cfg;
  const widths = viewport.width > 1100 ? [1440] : [390];
  for (const width of widths) {
    const context = await checkContext(page.context().browser(), { ...options, viewport: { width, height: 900 } });
    try {
      const p = await context.newPage();
      await p.goto(`${page.url().split("/dev/kit")[0]}/dev/kit`);
      await p.locator(READY).first().waitFor({ timeout: 20000 });
      const section = p.locator("section[aria-label='Peek']");
      const flush = section.locator("p.devkit-flush");
      if (width === 1440) await flush.evaluate((el) => el.style.setProperty("text-align", "right"));
      await section.scrollIntoViewIfNeeded();
      const card = () => p.evaluate(() => {
        const c = document.querySelector(".peek");
        if (!c) return null;
        const r = c.getBoundingClientRect();
        const text = c.querySelector(".unfurl-post-text");
        return { role: c.getAttribute("role"), left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: document.documentElement.clientWidth, vh: innerHeight, clamp: text ? getComputedStyle(text).webkitLineClamp : null, cut: text ? text.scrollHeight > text.clientHeight + 1 : null };
      });
      // hover: the post's chip
      const post = section.locator("a.cite-chip").first();
      await p.mouse.move(1, 1);
      const b = await post.boundingBox();
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await p.waitForSelector(".peek", { timeout: 15000 }).catch(() => undefined);
      const c = await card();
      check(c && c.role === "tooltip", `at ${width} with a mouse: hovering the Peek specimen's chip shows ${c ? `role ${c.role}` : "no card"}`);
      if (c) {
        check(c.left >= 12 - 0.5 && c.right <= c.vw - 12 + 0.5 && c.top >= 12 - 0.5 && c.bottom <= c.vh - 12 + 0.5, `at ${width}: the Peek card leaves the 12px gutters (${Math.round(c.left)}..${Math.round(c.right)} of ${c.vw})`);
        check(c.clamp === "6" && c.cut, `at ${width}: the post's card does not cut its text at six lines (clamp ${c.clamp}, cut ${c.cut})`);
      }
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
      check(!(await card()), `at ${width}: Escape leaves the Peek card open`);
      // keyboard focus
      await p.mouse.move(1, 1);
      await section.locator("a.num-link").first().focus();
      await p.waitForSelector(".peek", { timeout: 15000 }).catch(() => undefined);
      const f = await card();
      check(f && f.role === "tooltip", `at ${width}: a focused number in the Peek specimen shows ${f ? `role ${f.role}` : "no card"}`);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector(".peek"), null, { timeout: 15000 }).catch(() => undefined);
      check(!(await card()), `at ${width}: Escape leaves a focused number's card open`);
    } finally {
      await context.close();
    }
  }
}

/** One pixel of the viewport at (x, y), as [r, g, b]: a 1x1 PNG's only pixel is its filtered bytes as they are. */
async function pixel(page, x, y) {
  const png = await page.screenshot({ animations: "disabled", clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  const chunks = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const row = require("node:zlib").inflateSync(Buffer.concat(chunks));
  return [row[1], row[2], row[3]];
}

/**
 * The dev kit's Motion section (spec 19 §6.3), under reduced motion: the tab marker under the selected tab after
 * ArrowRight, the six drawings as hidden SVGs in the empty-state box, a sheet that Escape closes in the same
 * frame with focus back (phones), a CopyButton that keeps its box on success, and placeholders that read on
 * --bg, --surface and --surface-2.
 */
async function motionSection(page, cfg, check) {
  const section = "main section.devkit-section[aria-label='Motion']";
  if (!(await page.locator(section).count())) return check(false, "the dev kit has no Motion section");
  await page.locator(`${section} [role=tablist]`).scrollIntoViewIfNeeded();
  await page.focus(`${section} [role=tab][aria-selected=true]`);
  await page.keyboard.press("ArrowRight");
  const marker = await page.evaluate((sel) => {
    const tab = document.querySelector(`${sel} [role=tab][aria-selected=true]`)?.getBoundingClientRect();
    const mark = document.querySelector(`${sel} .tabs-marker`)?.getBoundingClientRect();
    return tab && mark ? { tab: { left: tab.left, width: tab.width }, marker: { left: mark.left, width: mark.width } } : null;
  }, section);
  check(!!marker && Math.abs(marker.tab.left - marker.marker.left) <= 1 && Math.abs(marker.tab.width - marker.marker.width) <= 1, `Motion: the tab marker is not under the selected tab after ArrowRight (${JSON.stringify(marker)})`);

  const drawings = await page.$$eval(`${section} .devkit-drawings li`, (items) => items.map((li) => !!li.querySelector(".empty-state-icon > svg[aria-hidden=true]")));
  check(drawings.length === 6 && drawings.every(Boolean), `Motion: want six drawings, each an svg[aria-hidden=true] in .empty-state-icon (${JSON.stringify(drawings)})`);

  if (cfg.viewport.width <= 720) {
    const trigger = page.locator(`${section} button:has-text('Open sheet')`).first();
    await trigger.click();
    await page.locator("dialog[open]").first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    // no wait: a modal surface closes in the frame of the key, focus back on its trigger
    const shut = await page.evaluate(() => ({ open: !!document.querySelector("dialog[open]"), focus: document.activeElement?.textContent?.trim() }));
    check(!shut.open && shut.focus === "Open sheet", `Motion: Escape on the sheet does not close it at once with focus on its trigger (${JSON.stringify(shut)})`);
  }

  const copy = page.locator(`${section} button:has(.copy-stack)`).first();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin }).catch(() => undefined);
  const before = await copy.boundingBox();
  await copy.click();
  const copied = await page.locator(`${section} .copy-stack > span:not([aria-hidden])`, { hasText: "Copied" }).first().waitFor({ timeout: 3000 }).then(
    () => true,
    () => false,
  );
  const after = await copy.boundingBox();
  check(copied, "Motion: the CopyButton does not show Copied");
  check(!!before && !!after && before.width === after.width && before.height === after.height, `Motion: the CopyButton's box changes on success (${JSON.stringify({ before, after })})`);

  await page.waitForFunction((sel) => !document.querySelector(`${sel} .devkit-grounds .skeleton-wait`), section, { timeout: 3000 }).catch(() => undefined);
  for (const ground of ["bg", "surface", "surface-2"]) {
    const box = page.locator(`${section} .devkit-ground-${ground}`).first();
    await box.scrollIntoViewIfNeeded();
    const at = await box.evaluate((el) => {
      const bar = el.querySelector(".skeleton")?.getBoundingClientRect();
      const group = el.querySelector(".skeleton-group")?.getBoundingClientRect();
      return bar && group ? { bar: [bar.left + bar.width / 2, bar.top + bar.height / 2], ground: [group.left + 2, group.bottom + 6] } : null;
    });
    if (!at) {
      check(false, `Motion: no placeholder on --${ground}`);
      continue;
    }
    const [bar, around] = [await pixel(page, ...at.bar), await pixel(page, ...at.ground)];
    check(bar.some((v, i) => v !== around[i]), `Motion: a placeholder on --${ground} is the colour of its ground (${bar} on ${around})`);
  }
}

const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "kit-mock"));
  require("node:fs").mkdirSync(out, { recursive: true });
  const names = (arg("configs") || CONFIGS.map((c) => c.name).join(",")).split(",");
  const { chromium } = require("playwright");
  const server = await serve(dist);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const problems = [...selfTest()];
  try {
    for (const cfg of CONFIGS.filter((c) => names.includes(c.name))) {
      const { name, ...options } = cfg;
      const context = await checkContext(browser, options);
      try {
        await gallery(context, origin, cfg, { out, problems }, (msg) => problems.push(`kit.cjs@${name}: ${msg}`));
      } catch (err) {
        problems.push(`kit.cjs@${name}: ${err.message.split("\n")[0]}`);
      } finally {
        await context.close();
      }
      console.log(`kit@${name}: done`);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  for (const p of problems) console.log(`  PROBLEM ${p}`);
  console.log(`${problems.length} problem(s); screenshots in ${out}`);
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
