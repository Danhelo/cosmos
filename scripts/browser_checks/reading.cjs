// UI refresh checks for the reading pages (package C): the sample page, transcript, branches, diff, timeline,
// exposure, highlights and shared pages; the transcript above the fold on phones, the dialogs.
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
  // the rollback sample is not clean: its flags link to their first op, and below 1100px the banner says so
  if (!phone && !(await page.locator(".outcome-strip a.outcome-flag[href*='rev=']").count())) problems.push(`reading@${name}: the outcome strip links no flag to its op`);
  if (!desk && !(await page.locator(".rail-bar .health-banner").count())) problems.push(`reading@${name}: the not-clean sample has no health banner`);
  if ((await sideways(page)) > 0) problems.push(`reading@${name}: the sample page scrolls sideways`);

  // the message actions show, dimmed, without a hover
  const dim = await page.evaluate(() => {
    const action = document.querySelector(".vrow[id^=msg-] .msg-actions > *");
    return action ? Number(getComputedStyle(action).opacity) : null;
  });
  if (dim === null || dim < 0.3) problems.push(`reading@${name}: a message's actions are hidden (opacity ${dim})`);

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
