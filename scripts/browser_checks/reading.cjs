// UI refresh checks for the reading pages (package C): the sample page, transcript, branches, diff, timeline,
// exposure, highlights and shared pages; the transcript above the fold on phones, the dialogs, on touch
// screens 32px controls in the sample header, the transcript toolbar, the timeline and the branch tree; the
// keys (j, Shift+J, s, y, Esc, 1-5, e), the triage bar, Compare transcripts' pickers and the board's Filters.
// browser_check.cjs calls run() once per configuration.
"use strict";

const path = require("node:path");
const { checkContext } = require("./theme.cjs");

/** On phones the transcript's first message starts within this many pixels of the top of the page (plan 7.2:
 * the auditor's scaffolding before it folds onto the messages it wrote, so the message itself is measured). */
const PHONE_FIRST_ROW = 520;

async function settle(page, selector) {
  await page.waitForLoadState("networkidle");
  await page.waitForSelector(selector, { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(300);
}

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** The top of the transcript's first message, with the page scrolled to its top. */
async function firstRowTop(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  return page.evaluate(() => {
    const tops = [...document.querySelectorAll(".vlist .vrow[id^=msg-]")].map((row) => row.getBoundingClientRect().top);
    return tops.length ? Math.round(Math.min(...tops)) : -1;
  });
}

/** A sample's health level from the API (null when the server sends none), read from a page of the app. */
const levelOf = (page, id) => page.evaluate(async (id) => (await (await fetch(`/api/samples/${id}`)).json())?.health?.level ?? null, id);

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
          // a checkbox's target is the label around it
          const b = (el.matches("input[type=checkbox], input[type=radio]") && el.closest("label")) ? el.closest("label").getBoundingClientRect() : el.getBoundingClientRect();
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
  if (shot) await page.screenshot({ animations: "disabled", path: shot });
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

  // --- on phones the transcript starts on the first screen, also under a health queue's triage bar (the run's
  // health panel links its flagged samples so: the usual way in from a run or CI)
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
    const queued = await levelOf(page, ids.rollSample);
    if (queued) {
      await page.goto(`${base}/samples/${ids.rollSample}?queue=health:${queued}`);
      await settle(page, ".vrow[id^=msg-]");
      await page.locator(".triage-bar").waitFor({ timeout: 10000 }).catch(() => null);
      const top = await firstRowTop(page);
      if (top < 0 || top > PHONE_FIRST_ROW) problems.push(`reading@${name}: in the ${queued} queue the transcript starts at ${top}px (at most ${PHONE_FIRST_ROW})`);
      // the bar keeps to one row: every item's vertical extent overlaps every other's
      const bar = await page.evaluate(() => {
        const el = document.querySelector(".triage-bar");
        const boxes = el ? [...el.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 1 && b.height > 1) : [];
        return { found: Boolean(el), oneRow: boxes.length > 0 && Math.max(...boxes.map((b) => b.top)) < Math.min(...boxes.map((b) => b.bottom)), height: el ? Math.round(el.getBoundingClientRect().height) : 0 };
      });
      if (!bar.found || !bar.oneRow) problems.push(`reading@${name}: the triage bar wraps on a phone (${JSON.stringify(bar)})`);
    }
    // the shared page, as someone without an account sees it
    if (ids.share?.sample?.token) {
      const { name: _name, ...options } = cfg;
      const context = await checkContext(page.context().browser(), options);
      try {
        const shared = await context.newPage();
        await shared.goto(`${base}/s/${ids.share.sample.token}`);
        await settle(shared, ".vrow[id^=msg-]");
        const top = await firstRowTop(shared);
        if (top < 0 || top > PHONE_FIRST_ROW) problems.push(`reading@${name}: shared-sample's transcript starts at ${top}px (at most ${PHONE_FIRST_ROW})`);
        // the banner is an info Callout that names what the link shows as the Share dialog does, never by id
        const banner = await shared.locator(".shared-banner").evaluate((el) => ({ callout: el.classList.contains("callout"), text: el.textContent })).catch(() => null);
        if (!banner?.callout || /sample \d/.test(banner.text)) problems.push(`reading@${name}: the shared page's banner is ${JSON.stringify(banner)}`);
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
    const small = await smallControls(page, [".sample-head .head-actions", ".transcript-toolbar", ".vrow .msg-head"], [".msg-note"]);
    await page.goto(`${base}/samples/${ids.rollSample}?tab=timeline`);
    await settle(page, ".timeline-toggle");
    small.push(...(await smallControls(page, [".timeline-toggle"])));
    await page.goto(`${base}/samples/${ids.rollSample}?tab=branches`);
    await settle(page, ".react-flow__controls");
    small.push(...(await smallControls(page, [".react-flow__controls", ".table .branch-check", ".table .branch-name-link"])));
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
    await page.screenshot({ animations: "disabled", path: path.join(out, `sample-sheet-details-${name}.png`) });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 10000 });
    // the toolbar stays under the top while the transcript scrolls: at 0 beside the sidebar (spec 14), under the
    // phone's bar on phones
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await page.waitForTimeout(300);
    const stuck = await page.evaluate(() => {
      const bar = document.querySelector(".transcript-toolbar")?.getBoundingClientRect();
      const top = innerWidth > 720 ? null : document.querySelector("header.topbar-phone");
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

  // --- keys (C2): j focuses a message, Shift+J grows it into a range, s opens the range's Share… with the range
  // read-only, Esc closes that and then clears the range, 2 opens the second tab
  await page.goto(sample);
  await settle(page, ".vrow[id^=msg-]");
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const hashAfter = async (key, pattern) => {
    await page.keyboard.press(key);
    await page.waitForFunction((re) => new RegExp(re).test(location.hash), pattern, { timeout: 5000 }).catch(() => null);
    return page.evaluate(() => location.hash);
  };
  const one = await hashAfter("j", "^#msg-\\d+$");
  // y copies the focused message's link and says so in a toast (the member pages' ToastProvider is in Layout)
  if (/^#msg-\d+$/.test(one)) {
    await page.keyboard.press("y");
    const said = await page
      .locator(".toasts .toast")
      .first()
      .textContent({ timeout: 5000 })
      .catch(() => null);
    if (!said || !/copied/i.test(said)) problems.push(`reading@${name}: y on a focused message shows ${JSON.stringify(said)} for its "Link copied" toast`);
  }
  const grown = await hashAfter("Shift+J", "^#msg-\\d+-\\d+$");
  if (!/^#msg-\d+$/.test(one) || !/^#msg-\d+-\d+$/.test(grown)) problems.push(`reading@${name}: j then Shift+J leave the hash at ${one} then ${grown}`);
  else {
    await page.locator(".range-bar").waitFor({ timeout: 5000 }).catch(() => problems.push(`reading@${name}: Shift+J selects no range bar`));
    if (!(await page.locator(".range-bar .range-highlight").count())) problems.push(`reading@${name}: the range bar has no Highlight`);
    // the range's Share… shows once the project's sharing settings have loaded
    await page.locator(".range-bar .share-button").waitFor({ timeout: 10000 }).catch(() => problems.push(`reading@${name}: the range bar has no Share…`));
    await page.keyboard.press("s");
    const dialog = page.locator("dialog.share-dialog[open]");
    await dialog.waitFor({ timeout: 10000 }).catch(() => null);
    if (!(await dialog.locator(".share-range-fixed").count())) problems.push(`reading@${name}: s opens no Share dialog with the range read-only`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    if ((await page.evaluate(() => location.hash)) !== grown) problems.push(`reading@${name}: Esc on the Share dialog also cleared the range`);
    const cleared = await hashAfter("Escape", "^$");
    if (cleared || (await page.locator(".range-bar").count())) problems.push(`reading@${name}: Esc leaves the range ${cleared || "bar"} selected`);
  }
  await page.keyboard.press("2");
  await page.waitForURL(/[?&]tab=branches/, { timeout: 5000 }).catch(() => problems.push(`reading@${name}: 2 does not open the Branches tab`));

  // --- a health queue (?queue=health:<level>, the run's health panel links it): the triage bar is the page's
  // one prev/next (the header's run-wide position is left out), its steps keep the queue, and e opens the
  // sample its Next (or First) step names
  const level = await levelOf(page, ids.rollSample);
  if (level) {
    await page.goto(`${base}/samples/${ids.rollSample}?queue=health:${level}`);
    await settle(page, ".vrow[id^=msg-]");
    // the bar shows once the run's grid order has loaded; its text as shown (the phone and desktop wordings
    // are both in the DOM)
    const bar = await page.locator(".triage-bar").innerText({ timeout: 10000 }).catch(() => null);
    if (!bar || !(phone ? /\d+\/\d+/ : /\d+ of \d+/).test(bar)) problems.push(`reading@${name}: the ${level} queue shows ${JSON.stringify(bar)} for a triage bar`);
    if (await page.locator(".sample-head .sample-position").count()) problems.push(`reading@${name}: in a queue the header still shows the run-wide position beside the triage bar`);
    const steps = await page.locator(".triage-bar .triage-steps a").evaluateAll((els) => els.map((a) => ({ href: a.getAttribute("href"), title: a.getAttribute("title") })));
    const lost = steps.filter((st) => !/[?&]queue=health(%3A|:)/.test(st.href ?? ""));
    if (lost.length) problems.push(`reading@${name}: the triage bar's steps leave the queue: ${lost.map((st) => st.href).join(", ")}`);
    const next = steps.find((st) => /^(Next|First) \(e\)/.test(st.title ?? ""));
    const before = page.url();
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("e");
    if (next) {
      const want = new URL(next.href, before);
      await page.waitForURL((u) => u.pathname === want.pathname && u.search === want.search, { timeout: 10000 }).catch(() => problems.push(`reading@${name}: e goes to ${page.url()}, not the triage bar's ${next.href}`));
    } else {
      await page.waitForTimeout(500);
      if (page.url() !== before) problems.push(`reading@${name}: e at the end of the queue goes to ${page.url()}`);
    }
    await page.goto(`${base}/samples/${ids.rollSample}?queue=nonsense`);
    await settle(page, ".vrow[id^=msg-]");
    if (await page.locator(".triage-bar").count()) problems.push(`reading@${name}: an unknown queue shows a triage bar`);
  }

  // --- Compare transcripts with nothing to compare: the run › cell › epoch pickers and the samples viewed here
  await page.goto(`${base}/compare`);
  await settle(page, "main form.compare-pick");
  const pick = await page.evaluate(() => ({ selects: document.querySelectorAll("main form.compare-pick select").length, recent: document.querySelectorAll(".compare-recent-list li").length, h1: document.querySelector("main h1")?.textContent }));
  if (pick.selects < 8 || !pick.recent || pick.h1 !== "Compare transcripts") problems.push(`reading@${name}: the empty compare page has ${JSON.stringify(pick)}`);
  if ((await sideways(page)) > 0) problems.push(`reading@${name}: the compare pickers push the page sideways`);

  // --- the highlights board: the facets in a rail; on phones the FilterBar's "Filters" under the title
  await page.goto(`${base}/p/${ids.project}/highlights`);
  await settle(page, "main h1");
  const board = await page.evaluate(() => {
    const h1 = document.querySelector("main h1")?.getBoundingClientRect();
    const open = document.querySelector(".filter-bar-open")?.getBoundingClientRect();
    return { rail: Boolean(document.querySelector(".sidebar .facet-list")), open: open ? Math.round(open.top - (h1?.bottom ?? 0)) : null, old: Boolean(document.querySelector(".facets-toggle")) };
  });
  if (board.old || (phone ? board.rail || board.open === null || board.open < 0 : !board.rail || board.open !== null)) problems.push(`reading@${name}: the board's filters are ${JSON.stringify(board)}`);

  // --- the toolbar's Options menu on phones; the View control's agent chips (a swarm sample)
  if (phone) {
    await page.goto(sample);
    await settle(page, ".vrow[id^=msg-]");
    await page.locator(".toolbar-options > summary").click();
    await page.locator(".toolbar-options-body .check").first().waitFor({ timeout: 10000 });
    if ((await sideways(page)) > 0) problems.push(`reading@${name}: the Options menu pushes the page sideways`);
    await page.screenshot({ animations: "disabled", path: path.join(out, `transcript-options-${name}.png`) });
    await page.keyboard.press("Escape");
  }
  await page.goto(`${base}/samples/${ids.swarmSample}?kind=agent&agent=react-2`);
  await settle(page, ".agent-chips .agent-pill");
  // a chip's text without its hue dot's initial
  const chips = await page.locator(".agent-chips .agent-pill").evaluateAll((els) =>
    els.map((el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll(".chip-agent-dot").forEach((dot) => dot.remove());
      return { text: copy.textContent.trim(), pressed: el.getAttribute("aria-pressed") };
    }),
  );
  const pressed = chips.filter((c) => c.pressed === "true").map((c) => c.text);
  if (chips.length !== 3 || pressed.length !== 1 || !pressed[0].startsWith("react-2")) problems.push(`reading@${name}: the agent chips are ${JSON.stringify(chips)}`);
  if ((await sideways(page)) > 0) problems.push(`reading@${name}: the agent chips push the page sideways`);
  await page.screenshot({ animations: "disabled", path: path.join(out, `transcript-agent-chips-${name}.png`) });
  await agentLanes(page, cfg, { url: `${base}/samples/${ids.rollPlain}?tab=timeline`, out, problems });
}

/**
 * Orbit's agents timeline on a plain Orbit sample (`url`, its Timeline tab): the default timeline there; on wide
 * screens a lane per agent with its hue, bars for the activations that open, from the mouse and the keyboard,
 * what they hold below the chart as text, a post's dot that opens its text, ticks for the turns and a List view;
 * on phones a list per agent instead of the chart, whose rows open the same, at a finger's size on touch.
 * The chart is one tab stop whose arrow keys walk the bars and dots, each at least 24px to point at, and the
 * picked one's details are the next tab stop. The sample-level marks wrap as text, never mid-word or
 * mid-offset. Never wider than the page. Exported so it can run against the mock build too (`/samples/201?tab=timeline`).
 */
async function agentLanes(page, cfg, { url, out, problems }) {
  const { name } = cfg;
  const phone = cfg.viewport.width < 720;
  const fail = (what) => problems.push(`reading@${name}: agent lanes: ${what}`);
  await page.goto(url);
  await settle(page, ".agent-lanes");
  const picked = await page.locator(".timeline-head select").inputValue().catch(() => null);
  if (picked !== null && picked !== "agents") fail(`the plain sample opens the ${picked} timeline, not agents`);
  if ((await sideways(page)) > 0) fail("the timeline pushes the page sideways");
  // the marks (experiment complete, a step that failed) wrap as one line of text
  const marks = await page.evaluate(() =>
    [...document.querySelectorAll(".lanes-marks li")].map((li) => {
      const offset = li.querySelector(":scope > .num");
      const code = li.querySelector(":scope > .mono");
      let broken = false;
      const word = code && [...code.childNodes].reverse().find((n) => n.nodeType === 3 && n.textContent.trim());
      if (word) {
        // the code's own text node (the span starts with a space of its own)
        const text = word.textContent;
        const range = document.createRange();
        range.setStart(word, text.length - text.trimStart().length);
        range.setEnd(word, text.length);
        const width = range.getBoundingClientRect().width;
        broken = width < li.getBoundingClientRect().width && range.getClientRects().length > 1;
      }
      return { text: li.textContent ?? "", offset: offset ? offset.getClientRects().length : 1, broken };
    }),
  );
  if (!marks.some((m) => m.text.includes("experiment complete"))) fail("no experiment complete mark");
  for (const m of marks) {
    if (m.offset > 1 || m.broken) fail(`the mark ${JSON.stringify(m.text.trim())} breaks mid-word`);
  }
  if (phone) {
    if (await page.locator(".lanes-chart").isVisible().catch(() => false)) fail("the chart shows on a phone");
    const lanes = await page.locator(".lanes-list section.timeline-lane").count();
    if (lanes < 2) fail(`the phone list has ${lanes} agent lanes`);
    const dots = await page.locator(".lanes-list .timeline-lane-head .chip-agent-dot").count();
    if (dots !== lanes) fail(`${dots} of ${lanes} lanes carry their agent's hue`);
    const row = page.locator(".lanes-list-toggle").first();
    await row.click();
    if ((await row.getAttribute("aria-expanded")) !== "true") fail("a row does not open");
    await page.locator(".lanes-list .lanes-detail").first().waitFor({ timeout: 5000 }).catch(() => fail("an open row shows no activation"));
    const text = await page.locator(".lanes-list .lanes-post-text").allTextContents();
    if (!text.some((t) => t.trim())) fail("no post text in the open rows");
    if (cfg.hasTouch) {
      const small = await smallControls(page, [".lanes-list-toggle"]);
      if (small.length) fail(`controls under ${TOUCH_MIN}px on a touch screen: ${small.join("; ")}`);
    }
    if ((await sideways(page)) > 0) fail("an open row pushes the page sideways");
  } else {
    const rows = page.locator(".lanes-chart .lanes-row");
    const lanes = await rows.count();
    if (lanes < 2) fail(`the chart has ${lanes} agent lanes`);
    for (let i = 0; i < lanes; i++) {
      const row = rows.nth(i);
      if (!(await row.getAttribute("aria-label"))) fail(`lane ${i} has no name`);
      if (!(await row.locator(".chip-agent-dot").count())) fail(`lane ${i} has no hue dot`);
    }
    const bars = page.locator(".lanes-bar");
    if (!(await bars.count())) fail("no activation bars");
    const hued = await bars.evaluateAll((els) => els.filter((el) => /agent-hue-\d/.test(el.className)).length);
    if (!hued) fail("no bar in its agent's hue");
    if (!(await page.locator(".lanes-axis .lanes-tick").count())) fail("no turn ticks on the axis");
    // the keyboard opens a bar
    const bar = bars.first();
    const label = (await bar.getAttribute("aria-label")) ?? "";
    if (!/completed|failed|cancelled|skipped|did not finish/.test(label)) fail(`a bar's name says nothing of how it ended: ${label}`);
    const stops = await page.locator(".lanes-chart button[tabindex='0']").count();
    if (stops !== 1) fail(`the chart has ${stops} tab stops, not one`);
    // every bar and dot is at least 24px to point at (its ::after), on a 1px hairline of tolerance
    const tiny = await page.evaluate(() =>
      [...document.querySelectorAll(".lanes-bar, .lanes-post")]
        .map((el) => {
          const hit = getComputedStyle(el, "::after");
          const box = el.getBoundingClientRect();
          const w = Math.max(box.width, parseFloat(hit.width) || 0);
          const h = Math.max(box.height, parseFloat(hit.height) || 0);
          return { name: el.getAttribute("aria-label") ?? el.className, w, h };
        })
        .filter((t) => t.w < 23.5 || t.h < 23.5)
        .map((t) => `${t.name.slice(0, 40)} ${t.w.toFixed(0)}x${t.h.toFixed(0)}`),
    );
    if (tiny.length) fail(`targets under 24px: ${tiny.slice(0, 4).join("; ")}`);
    await bar.focus();
    // the arrow keys move along the lane and back
    await page.keyboard.press("ArrowRight");
    const moved = await page.evaluate(() => document.activeElement?.closest(".lanes-track") !== null && document.activeElement !== document.querySelector(".lanes-bar"));
    if (!moved) fail("ArrowRight does not move along the lane");
    await page.keyboard.press("ArrowLeft");
    if (!(await bar.evaluate((el) => el === document.activeElement))) fail("ArrowLeft does not come back to the first bar");
    await page.keyboard.press("Enter");
    if ((await bar.getAttribute("aria-pressed")) !== "true") fail("Enter on a bar does not pick it");
    await page.locator(".lanes-picked .lanes-detail").waitFor({ timeout: 5000 }).catch(() => fail("a picked bar shows no activation"));
    // Tab leaves the chart for what was picked
    await page.keyboard.press("Tab");
    if (!(await page.evaluate(() => !!document.activeElement?.closest(".lanes-picked")))) fail("Tab from the chart does not reach the picked activation's link");
    // a post's dot opens its text
    const post = page.locator(".lanes-post").first();
    if (await post.count()) {
      const said = ((await post.getAttribute("aria-label")) ?? "").replace(/^.*?: /, "").replace(/…$/, "").slice(0, 30);
      await post.click();
      const shown = await page.locator(".lanes-picked .lanes-post-text").first().textContent().catch(() => "");
      if (!said || !shown || !shown.replace(/\s+/g, " ").startsWith(said.trim())) fail(`a post's dot opens ${JSON.stringify(shown)}, not its text`);
    } else fail("no post dots");
    await page.screenshot({ animations: "disabled", path: path.join(out, `timeline-agents-${name}.png`), fullPage: true });
    // the List view: the same rows as on phones
    await page.locator(".agent-lanes .segmented button", { hasText: "List" }).click();
    await page.locator(".lanes-list .lanes-list-toggle").first().waitFor({ timeout: 5000 }).catch(() => fail("the List view shows no rows"));
    if (await page.locator(".lanes-chart").count()) fail("the List view keeps the chart");
    if ((await sideways(page)) > 0) fail("the List view pushes the page sideways");
    return;
  }
  await page.screenshot({ animations: "disabled", path: path.join(out, `timeline-agents-${name}.png`), fullPage: true });
}

module.exports = { run, agentLanes };
