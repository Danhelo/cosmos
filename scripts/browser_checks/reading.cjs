// UI refresh checks for the reading pages (package C): the sample page, transcript, branches, diff, timeline,
// exposure, highlights and shared pages; the transcript above the fold on phones, the dialogs, and on touch
// screens 32px controls in the sample header, the transcript toolbar, the timeline and the branch tree.
// browser_check.cjs calls run() once per configuration.
"use strict";

const path = require("node:path");

/** On phones the transcript's first row (a message, or an auditor event before the first message) starts
 * within this many pixels of the top of the page (docs/ui.md). */
const PHONE_FIRST_ROW = 520;

async function settle(page, selector) {
  await page.waitForLoadState("networkidle");
  await page.waitForSelector(selector, { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(300);
}

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** The top of the transcript's first row, with the page scrolled to its top. */
async function firstRowTop(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  return page.evaluate(() => {
    const tops = [...document.querySelectorAll(".vlist .vrow")].map((row) => row.getBoundingClientRect().top);
    return tops.length ? Math.round(Math.min(...tops)) : -1;
  });
}

/** What has keyboard focus, for a message. */
const focused = (page) => page.evaluate(() => document.activeElement?.outerHTML.slice(0, 90) ?? "nothing");

/** On touch screens (hover: none) a control is at least --h-touch-sm high (docs/ui.md). */
const TOUCH_MIN = 32;

/**
 * The controls under TOUCH_MIN in the regions `required` (each must hold at least one control) and `optional`
 * (checked where the page has them). A region's own element counts when it is a control.
 */
async function smallControls(page, required, optional = []) {
  return page.evaluate(
    ({ required, optional, min }) => {
      const C = "a[href], button, summary, select, input:not([type=hidden])";
      const problems = [];
      for (const [selector, needed] of [...required.map((r) => [r, true]), ...optional.map((r) => [r, false])]) {
        const controls = [...document.querySelectorAll(selector)]
          .flatMap((root) => [root, ...root.querySelectorAll(C)])
          .filter((el) => el.matches(C) && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0);
        if (needed && !controls.length) problems.push(`no control in ${selector}`);
        for (const el of controls) {
          const b = el.getBoundingClientRect();
          // an inline link in a sentence is exempt (WCAG 2.5.8); the sentence's own buttons are not
          if (el.tagName === "A" && getComputedStyle(el).display === "inline" && el.closest(".msg-note")) continue;
          if (b.height < min) problems.push(`${(el.getAttribute("aria-label") || el.textContent.trim()).slice(0, 28) || el.className} ${Math.round(b.height)}px`);
        }
      }
      return problems;
    },
    { required, optional, min: TOUCH_MIN },
  );
}

/**
 * Opens the dialog `selector` with `open()`, checks it stays on screen without sideways scroll, then closes it
 * with Escape and checks focus is back on `trigger` (when there is one). Returns the dialog's shape (radius and
 * shadow), which every dialog shares.
 */
async function roundTrip(page, { what, selector, open, trigger, problems, name, shot }) {
  await open();
  const dialog = page.locator(`${selector}[open]`);
  await dialog.waitFor({ timeout: 10000 });
  await page.waitForTimeout(250);
  const box = await dialog.boundingBox();
  const { width, height } = page.viewportSize();
  if (!box || box.x < -0.5 || box.y < -0.5 || box.x + box.width > width + 0.5 || box.y + box.height > height + 0.5) {
    problems.push(`reading@${name}: the ${what} leaves the screen: ${JSON.stringify(box)}`);
  }
  const wide = await sideways(page);
  if (wide > 0) problems.push(`reading@${name}: the page scrolls sideways by ${wide}px with the ${what} open`);
  const shape = await dialog.evaluate((d) => {
    const s = getComputedStyle(d);
    return `${s.borderTopLeftRadius} | ${s.boxShadow}`;
  });
  if (shot) await page.screenshot({ path: shot });
  await page.keyboard.press("Escape");
  await page.locator(`${selector}[open]`).waitFor({ state: "detached", timeout: 10000 });
  if (trigger && !(await trigger.evaluate((el) => el === document.activeElement))) {
    problems.push(`reading@${name}: closing the ${what} with Escape leaves focus on ${await focused(page)}`);
  }
  return [what, shape];
}

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {
  const { base, out, ids, problems } = ctx;
  const { name } = cfg;
  const phone = cfg.viewport.width < 720;
  const desk = cfg.viewport.width > 1100;
  const sample = `${base}/samples/${ids.rollSample}?branch=branch-1`;

  // --- on phones the transcript starts on the first screen
  if (phone) {
    const pages = [
      ["transcript-rollback", sample],
      ["transcript-mockrun", `${base}/samples/${ids.mockSample}`],
      ["transcript-inspect", `${base}/samples/${ids.inspectSample}`],
    ];
    for (const [label, url] of pages) {
      await page.goto(url);
      await settle(page, ".vrow[id^=msg-]");
      const top = await firstRowTop(page);
      if (top < 0 || top > PHONE_FIRST_ROW) problems.push(`reading@${name}: ${label}'s transcript starts at ${top}px (at most ${PHONE_FIRST_ROW})`);
    }
    // the shared page, as someone without an account sees it
    if (ids.share?.sample?.token) {
      const { name: _name, ...options } = cfg;
      const context = await page.context().browser().newContext(options);
      try {
        const shared = await context.newPage();
        await shared.goto(`${base}/s/${ids.share.sample.token}`);
        await settle(shared, ".vrow[id^=msg-]");
        const top = await firstRowTop(shared);
        if (top < 0 || top > PHONE_FIRST_ROW) problems.push(`reading@${name}: shared-sample's transcript starts at ${top}px (at most ${PHONE_FIRST_ROW})`);
      } finally {
        await context.close();
      }
    }
  }

  // --- the sample page's structure: crumbs, title, the outcome strip, at most 3 buttons and the overflow
  await page.goto(sample);
  await settle(page, ".vrow[id^=msg-]");
  const head = await page.evaluate(() => {
    const header = document.querySelector(".sample-head");
    const actions = header?.querySelector(".head-actions");
    const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const buttons = actions ? [...actions.querySelectorAll("button, summary")].filter((b) => visible(b) && !b.closest(".overflow-menu")) : [];
    return {
      crumbs: header?.querySelector(".crumbs")?.textContent ?? "",
      title: header?.querySelector("h1")?.textContent ?? "",
      buttons: buttons.map((b) => b.textContent.trim() || b.getAttribute("aria-label")),
      overflow: Boolean(header?.querySelector(".overflow-menu > summary")),
      strip: Boolean(document.querySelector(".outcome-strip .outcome-item")),
    };
  });
  if (!/Runs/.test(head.crumbs) || !/ \/ .* \/ e\d+$/.test(head.crumbs)) problems.push(`reading@${name}: the sample's crumbs read "${head.crumbs}"`);
  if (!/epoch \d+$/.test(head.title)) problems.push(`reading@${name}: the sample's title reads "${head.title}"`);
  if (head.buttons.length > 3 || !head.overflow) problems.push(`reading@${name}: the sample header shows ${head.buttons.join(", ")}${head.overflow ? " and ⋯" : " and no ⋯"}`);
  if (!head.strip) problems.push(`reading@${name}: the sample has no outcome strip`);
  // on a phone, with touch-sized buttons, the position and the actions share one row: no ⋯ alone on a row
  if (phone) {
    const row = await page.evaluate(() => {
      const actions = document.querySelector(".sample-head .head-actions");
      const boxes = actions ? [...actions.children].map((el) => el.getBoundingClientRect()).filter((b) => b.width > 1 && b.height > 1) : [];
      return {
        touch: matchMedia("(hover: none)").matches,
        count: boxes.length,
        // one row: every item's vertical extent overlaps every other's
        oneRow: boxes.length > 0 && Math.max(...boxes.map((b) => b.top)) < Math.min(...boxes.map((b) => b.bottom)),
        tops: boxes.map((b) => Math.round(b.top)),
      };
    });
    if (cfg.hasTouch && !row.touch) problems.push(`reading@${name}: (hover: none) does not match on a touch configuration`);
    if (!row.oneRow) problems.push(`reading@${name}: the sample header's position and actions wrap (tops ${row.tops.join(", ")})`);
  }
  // touch screens: the header's and the toolbar's controls, the note's "Show the replayed ops", the timeline's
  // rows and the branch tree's zoom buttons reach a finger's size
  if (cfg.hasTouch) {
    const small = await smallControls(page, [".sample-head .head-actions", ".transcript-toolbar"], [".msg-note"]);
    await page.goto(`${base}/samples/${ids.rollSample}?tab=timeline`);
    await settle(page, ".timeline-toggle");
    small.push(...(await smallControls(page, [".timeline-toggle"])));
    await page.goto(`${base}/samples/${ids.rollSample}?tab=branches`);
    await settle(page, ".react-flow__controls");
    small.push(...(await smallControls(page, [".react-flow__controls"])));
    if (small.length) problems.push(`reading@${name}: controls under ${TOUCH_MIN}px on a touch screen: ${small.join("; ")}`);
    await page.goto(sample);
    await settle(page, ".vrow[id^=msg-]");
  }
  // the rollback sample is not clean: its flags link to their first op, and on phones (where the strip leaves
  // the health out) a banner over the transcript says so; wider screens have the strip alone
  if (!phone && !(await page.locator(".outcome-strip a.outcome-flag[href*='rev=']").count())) problems.push(`reading@${name}: the outcome strip links no flag to its op`);
  const banners = await page.locator(".rail-banner .health-banner").count();
  if (phone && !banners) problems.push(`reading@${name}: the not-clean sample has no health banner`);
  if (!phone && banners) problems.push(`reading@${name}: the health banner repeats the outcome strip's health`);
  if ((await sideways(page)) > 0) problems.push(`reading@${name}: the sample page scrolls sideways`);

  // the message actions show at full strength without a hover (quiet by their colour, never faded)
  const dim = await page.evaluate(() => {
    const actions = [...document.querySelectorAll(".vrow[id^=msg-] .msg-actions > *")].slice(0, 6);
    return actions.length ? Math.min(...actions.map((a) => Number(getComputedStyle(a).opacity))) : null;
  });
  if (dim === null || dim < 1) problems.push(`reading@${name}: a message's actions are faded (opacity ${dim})`);

  // --- the rail: beside the transcript on wide screens; below 1100px one sheet with Notes | Details
  const shapes = [];
  if (desk) {
    const tabs = await page.locator(".sample-rail .rail-tabs [role=tab]").allInnerTexts();
    if (!tabs.some((t) => t.startsWith("Notes")) || !tabs.some((t) => t.startsWith("Details"))) problems.push(`reading@${name}: the rail's tabs are ${tabs.join(", ")}`);
    if (await page.locator(".rail-bar").count()) problems.push(`reading@${name}: the rail's sheet buttons show beside the rail`);
  } else {
    if (await page.locator(".sample-rail, .transcript-side").count()) problems.push(`reading@${name}: a phone shows the rail inline`);
    const notes = page.locator(".rail-bar .rail-open", { hasText: "Notes" });
    shapes.push(
      await roundTrip(page, {
        what: "Notes sheet",
        selector: "dialog.sample-sheet",
        open: () => notes.click(),
        trigger: notes,
        problems,
        name,
        shot: path.join(out, `sample-sheet-notes-${name}.png`),
      }),
    );
    const details = page.locator(".rail-bar .rail-open", { hasText: "Details" });
    await details.click();
    const sheet = page.locator("dialog.sample-sheet[open]");
    await sheet.locator(".rail-details .side-block").first().waitFor({ timeout: 10000 });
    const tabs = await sheet.locator(".rail-tabs [role=tab]").allInnerTexts();
    if (!tabs.some((t) => t.startsWith("Notes")) || !tabs.some((t) => t.startsWith("Details"))) problems.push(`reading@${name}: the sheet's tabs are ${tabs.join(", ")}`);
    await page.screenshot({ path: path.join(out, `sample-sheet-details-${name}.png`) });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 10000 });
    // the toolbar stays under the top while the transcript scrolls
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await page.waitForTimeout(300);
    const stuck = await page.evaluate(() => {
      const bar = document.querySelector(".transcript-toolbar")?.getBoundingClientRect();
      const top = document.querySelector("header.topbar");
      const under = top && ["sticky", "fixed"].includes(getComputedStyle(top).position) ? top.getBoundingClientRect().bottom : 0;
      return bar ? Math.abs(bar.top - under) <= 1 : false;
    });
    if (!stuck) problems.push(`reading@${name}: the transcript toolbar scrolls away`);
    // the banner opens Details at the health; an op's link there closes the sheet and lands on its moment
    await page.evaluate(() => window.scrollTo(0, 0));
    if (!phone) {
      await details.click();
    } else {
      await page.locator(".rail-banner .health-banner").click();
    }
    const op = sheet.locator(".flag-links a[href*='rev=']").first();
    await op.waitFor({ timeout: 10000 });
    await op.click();
    await sheet.waitFor({ state: "detached", timeout: 10000 }).catch(() => problems.push(`reading@${name}: an op's link leaves the sheet open over its moment`));
    await page.waitForFunction(() => /^#msg-\d+/.test(location.hash), null, { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(600);
    const landed = await page.evaluate(() => {
      const seq = location.hash.match(/^#msg-(\d+)/)?.[1];
      const row = seq ? document.getElementById(`msg-${seq}`) : null;
      if (!row) return `no message (${location.hash || "no hash"})`;
      const box = row.getBoundingClientRect();
      return box.bottom > 0 && box.top < window.innerHeight ? "" : `#msg-${seq} off screen at ${Math.round(box.top)}px`;
    });
    if (landed) problems.push(`reading@${name}: an op's link in the sheet lands on ${landed}`);
    await page.goto(sample);
    await settle(page, ".vrow[id^=msg-]");
  }

  // --- the dialogs: each opens, stays on screen, closes with Escape and gives focus back
  const share = page.locator(".sample-head .share-button");
  shapes.push(await roundTrip(page, { what: "Share dialog", selector: "dialog.share-dialog", open: () => share.click(), trigger: share, problems, name }));
  const more = page.locator(".sample-head .overflow-menu > summary");
  shapes.push(
    await roundTrip(page, {
      what: "Reproduce dialog",
      selector: "dialog.repro-dialog",
      open: async () => {
        await more.click();
        await page.getByRole("menuitem", { name: "Reproduce…" }).click();
      },
      trigger: more,
      problems,
      name,
    }),
  );
  const mark = page.locator(".vrow[id^=msg-] .msg-hl").first();
  shapes.push(await roundTrip(page, { what: "highlight dialog", selector: "dialog.hl-dialog", open: () => mark.click(), trigger: mark, problems, name }));
  const hint = page.locator(".keys-hint");
  shapes.push(
    await roundTrip(page, {
      what: "key overlay",
      selector: "dialog.keys-dialog",
      open: async () => {
        if (desk) return hint.click();
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await page.keyboard.press("?");
      },
      trigger: desk ? hint : null,
      problems,
      name,
    }),
  );
  // a phone's sheet is a bottom sheet: compare the centred dialogs among themselves, and the sheets
  const centred = shapes.filter(([what]) => !/sheet/i.test(what));
  if (new Set(centred.map(([, shape]) => shape)).size > 1) problems.push(`reading@${name}: the dialogs differ: ${centred.map(([w, s]) => `${w} ${s}`).join("; ")}`);

  // --- the toolbar's Options menu on phones; the View control's agent chips (a swarm sample)
  if (phone) {
    await page.locator(".toolbar-options > summary").click();
    await page.locator(".toolbar-options-body .check").first().waitFor({ timeout: 10000 });
    if ((await sideways(page)) > 0) problems.push(`reading@${name}: the Options menu pushes the page sideways`);
    await page.screenshot({ path: path.join(out, `transcript-options-${name}.png`) });
    await page.keyboard.press("Escape");
  }
  await page.goto(`${base}/samples/${ids.swarmSample}?kind=agent&agent=react-2`);
  await settle(page, ".agent-chips .agent-pill");
  const chips = await page.locator(".agent-chips .agent-pill").evaluateAll((els) => els.map((el) => ({ text: el.textContent.trim(), pressed: el.getAttribute("aria-pressed") })));
  const pressed = chips.filter((c) => c.pressed === "true").map((c) => c.text);
  if (chips.length !== 3 || pressed.length !== 1 || !pressed[0].startsWith("react-2")) problems.push(`reading@${name}: the agent chips are ${JSON.stringify(chips)}`);
  if ((await sideways(page)) > 0) problems.push(`reading@${name}: the agent chips push the page sideways`);
  await page.screenshot({ path: path.join(out, `transcript-agent-chips-${name}.png`) });
}

module.exports = { run };
