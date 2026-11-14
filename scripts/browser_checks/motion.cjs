// Spec 19's motion check (§6.3): the app is still under reduced motion, still at rest with motion on, and the
// movements it does make are the ones docs/specs/19-motion-detail.md lists, with their tokens.
//
// browser_check.cjs calls run() once per configuration (it is in REFRESH_CHECKS) with the tour's pages; alone,
// against a mock build (`npm run build:mock`):
//   node scripts/browser_checks/motion.cjs [--dist web/dist-mock] [--configs light-1280,...] [--only REGEX]
//                                          [--parts 1,2,3]
// It visits contrast.cjs's page list (PAGES with a server, MOCK_PAGES alone); a page of the list that does not
// load is a problem, so coverage cannot shrink unseen. An init script on every page records animationstart and
// transitionrun events (target, name or property, computed duration), calls to document.startViewTransition,
// and layout-shift entries with their time.
//
// 1. Still (reducedMotion "reduce", every configuration, every page): after the load, and after each of these
//    steps where the page has what it needs (the palette open and closed, the first [aria-haspopup=menu] open
//    and closed, the side panel open and closed, ArrowRight on the selected tab, hover and focus on the first
//    .sample-star, blind review answered with 1 on the mock build, the other theme chosen in the account
//    menu), at once and again 50 ms later: no running animation, no recorded animation or transition longer
//    than 0, no view transition, and the step's state changed.
// 2. At rest (motion on, every configuration, every page): the page loaded twice in one context, settled, and
//    1000 ms later the only running animations are up to four twinkle on .sky-star (none in light, at 390 or
//    with [data-reading] on the page) and at most one live loop (orbit on a live satellite or twinkle on a live
//    selected star). Layout shift without recent input from settle to rest stays under 0.02, and the shift from
//    the second navigation to settle (placeholder to content) is at most 0.02 (SHIFT_ALLOWED lists the pages
//    left over that line, each with its configuration, its number and why); it is printed per page too.
// 3. Movements (motion on, every configuration): content arrival, menus, dialogs, the palette, the side
//    panel, the drawn figure, the tab marker, the theme's view transition, the sample stars' stagger and a
//    still sky beside reading, each with its keyframes and duration token.
//
// A step whose surface is missing (no palette, no side panel, no figure drawn from the logs) is a problem.
"use strict";

const { PAGES, MOCK_PAGES, MOCK_ONLY } = require("./contrast.cjs");
const { mockDist, serve } = require("./mock.cjs");
const { checkContext } = require("./theme.cjs");

// a step's state is reached within this; then nothing may move, at once and 50 ms later
const STATE_MS = 3000;
// how long a surface (the palette, the side panel) gets to show up before its step is a problem
const PRESENT_MS = 600;
const SHIFT_GATE = 0.02;
// Pages whose placeholder cannot take the space of what replaces it without changing the loaded page, by label:
// the configurations they are allowed in, the most they may shift there, and why. Anything else over
// SHIFT_GATE from navigation to settle is a problem, and so is one of these over its own number.
const SHIFT_ALLOWED = {
  // 0.082 at 1280 in both themes: the placeholder is shaped for MCP on (the MCP URL's panel above the app picker);
  // whether MCP is off is known only when /api/me answers, so with it off that panel's space closes up
  "connect-agent-mcp-off": { configs: ["dark-1280", "light-1280"], max: 0.09, reason: "MCP on or off is unknown until /api/me" },
  // 0.072 at 390 in both themes: until the run lands the crumbs hold two lines (a run's name and the sample's place
  // take two on a phone); this run's short name fits on one, so the header closes up by a line
  "sample-l2": { configs: ["dark-390", "light-390"], max: 0.08, reason: "the run's name, which decides one or two crumb lines, comes with the run" },
  // 0.038 at 390 in both themes: as sample-l2, an Inspect run's short name
  "transcript-inspect": { configs: ["dark-390", "light-390"], max: 0.045, reason: "the run's name, which decides one or two crumb lines, comes with the run" },
  // 0.049 at 390 in both themes: the judge's audit line comes on its own request after the results, and whether
  // "Audit this judge…" wraps under the scorer depends on it
  "run-results": { configs: ["dark-390", "light-390"], max: 0.055, reason: "the judge's audit line arrives on its own request" },
  // 0.029 at 1280 in both themes: with the side panel stored at 600 the sample's column is about 574 wide, and
  // when previous and next land in the header's actions (89 to 147 px) the crumbs wrap to a second line
  "transcript-rollback with stored column widths": { configs: ["dark-1280", "light-1280"], max: 0.035, reason: "the header's actions, which decide one or two crumb lines in a narrow column, come with the run" },
};
const REST_MS = 1000;

const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];

// ------------------------------------------------------------------ in the page

/** The init script: records animations, transitions, view transitions and layout shifts in window.__motion. */
function recorder() {
  const ms = (t) => (t.trim().endsWith("ms") ? parseFloat(t) : parseFloat(t) * 1000);
  const pick = (list, names, name) => {
    const all = names.split(",").map((n) => n.trim());
    const at = all.indexOf(name) >= 0 ? all.indexOf(name) : all.indexOf("all");
    const values = list.split(",");
    return ms(values[Math.max(0, at) % values.length]);
  };
  const describe = (el, pseudo) => {
    if (!el || !el.tagName) return String(el);
    const cls = typeof el.className === "string" ? el.className : (el.getAttribute && el.getAttribute("class")) || "";
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls.trim() ? `.${cls.trim().split(/\s+/).slice(0, 4).join(".")}` : ""}${pseudo || ""}`;
  };
  // every class of the target, for matching (describe keeps the first four, for reading)
  const classes = (el) => (el && el.classList ? [...el.classList].map((c) => `.${c}`).join("") : "");
  const log = { events: [], views: 0, shifts: [] };
  window.__motion = log;
  window.__describe = describe;
  const switching = () => document.documentElement.hasAttribute("data-theme-switching");
  addEventListener(
    "animationstart",
    (e) => {
      const s = getComputedStyle(e.target, e.pseudoElement || null);
      log.events.push({ kind: "animation", name: e.animationName, duration: pick(s.animationDuration, s.animationName, e.animationName), delay: pick(s.animationDelay, s.animationName, e.animationName), target: describe(e.target, e.pseudoElement), classes: classes(e.target), at: performance.now(), switching: switching() });
    },
    true,
  );
  addEventListener(
    "transitionrun",
    (e) => {
      const s = getComputedStyle(e.target, e.pseudoElement || null);
      log.events.push({ kind: "transition", name: e.propertyName, duration: pick(s.transitionDuration, s.transitionProperty, e.propertyName), target: describe(e.target, e.pseudoElement), classes: classes(e.target), at: performance.now(), switching: switching() });
    },
    true,
  );
  const start = Document.prototype.startViewTransition;
  if (typeof start === "function") {
    Document.prototype.startViewTransition = function (...args) {
      log.views += 1;
      return start.apply(this, args);
    };
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) log.shifts.push({ value: e.value, recent: e.hadRecentInput, at: e.startTime });
    }).observe({ type: "layout-shift", buffered: true });
  } catch (e) {
    // no layout-shift entries in this browser
  }
}

/** The running animations of the page, each with what it is and whether part 2 allows it. */
function running() {
  return document
    .getAnimations()
    .filter((a) => a.playState === "running")
    .map((a) => {
      const el = a.effect && a.effect.target;
      const pseudo = (a.effect && a.effect.pseudoElement) || "";
      const name = a.animationName || a.transitionProperty || a.id || "script";
      const is = (sel) => !!el && el.matches(sel);
      return {
        name,
        target: window.__describe(el, pseudo),
        sky: name === "twinkle" && is(".sky-star"),
        live: (name === "orbit" && is(".satellite[data-live=on] .satellite-orbit")) || (name === "twinkle" && pseudo === "::after" && is(".star-selected[data-live=on]")),
      };
    });
}

// ------------------------------------------------------------------ helpers

async function settle(page, url, selector) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await page.locator(selector).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 }).catch(() => undefined);
}

const resetLog = (page) => page.evaluate(() => Object.assign(window.__motion, { events: [], views: 0 }));
const logOf = (page) => page.evaluate(() => window.__motion);
const runningOn = (page) => page.evaluate(running);
const blur = (page) => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const visible = (page, sel) => page.locator(`${sel} >> visible=true`).first();
const has = async (page, sel) => (await page.locator(`${sel} >> visible=true`).count()) > 0;

/** Waits for `state` (a function evaluated in the page) to be true; false when it is not within STATE_MS. */
const reached = (page, state, arg, timeout = STATE_MS) =>
  page.waitForFunction(state, arg, { timeout, polling: 10 }).then(
    () => true,
    () => false,
  );

const OTHER_THEME = (cfg) => (cfg.colorScheme === "dark" ? "Light" : "Dark");
const restoreTheme = (page) =>
  page.evaluate(() => {
    try {
      localStorage.setItem("cosmos-theme", "system");
    } catch (e) {
      // no storage: the next load follows the system anyway
    }
  });

/** Collects problems, the steps checked and the layout shifts reported. */
class Findings {
  constructor(cfg) {
    this.cfg = cfg;
    this.problems = [];
    this.shifts = [];
    this.steps = new Map();
  }
  /** Counts a step or movement that was checked, for the summary line. */
  ran(step) {
    this.steps.set(step, (this.steps.get(step) ?? 0) + 1);
  }
  problem(where, msg) {
    this.problems.push(`motion.cjs@${this.cfg.name}: ${where}: ${msg}`);
  }
  /** A surface the step needs (`key`: the palette, the side panel, ...) is missing. */
  missing(key, where, msg) {
    this.problem(where, msg);
  }
}

// ------------------------------------------------------------------ part 1: still under reduced motion

/** Runs `act`, waits for `state`, and checks that nothing moved, at once and 50 ms later. */
async function stillStep(page, f, where, step, act, state, arg) {
  f.ran(step);
  await resetLog(page);
  await act();
  if (state && !(await reached(page, state, arg))) return f.problem(where, `${step}: its state did not change`);
  for (const when of ["at once", "50 ms later"]) {
    if (when !== "at once") await page.waitForTimeout(50);
    const moving = await runningOn(page);
    if (moving.length) f.problem(where, `${step}: running ${when}: ${moving.map((a) => `${a.name} on ${a.target}`).join(", ")}`);
  }
  const log = await logOf(page);
  const long = log.events.filter((e) => e.duration > 0);
  if (long.length) f.problem(where, `${step}: ${long.map((e) => `${e.kind} ${e.name} ${e.duration}ms on ${e.target}`).slice(0, 4).join(", ")}`);
  if (log.views) f.problem(where, `${step}: startViewTransition was called under reduced motion`);
}

/** Where the shell's surfaces belong (spec 14 §2.6, §2.7, §2.12): the palette in the app shell and the review
 * layout; the side panel on a page of the app shell that shows its toggle (or has it open already); theme and
 * sign-out in the palette's Do group in the review layout, so no account menu or theme button there. */
async function shellOf(page) {
  return page.evaluate(() => {
    const app = !!document.querySelector("div.app[data-nav]");
    const panelOpen = !!document.querySelector("aside.side-panel:not([data-closing]), dialog.panel-sheet[open]");
    return { app, review: !!document.querySelector("div.app-review"), panelOpen, panel: app && (panelOpen || !!document.querySelector("button.panel-toggle")) };
  });
}

async function still(page, f, label, url, selector, mock) {
  const where = `still ${label}`;
  await page.goto("about:blank");
  await settle(page, url, selector);
  const loaded = (await logOf(page)).events.filter((e) => e.duration > 0);
  if (loaded.length) f.problem(where, `load: ${loaded.map((e) => `${e.kind} ${e.name} ${e.duration}ms on ${e.target}`).slice(0, 4).join(", ")}`);
  await stillStep(page, f, where, "settled", async () => undefined);
  const shell = await shellOf(page);
  // the side panel: ⌘J opens and closes it (a sheet on phones); one open by default (Home and a sample page above
  // 1100px) or by the address is closed first, so it covers nothing and the panel step opens it itself
  const panel = (want) => !!document.querySelector("aside.side-panel:not([data-closing]), dialog.panel-sheet[open]") === want;
  const closePanel = () => page.keyboard.press(page.viewportSize().width <= 720 ? "Escape" : "ControlOrMeta+j");
  if (shell.panelOpen) {
    await blur(page);
    await closePanel();
    await reached(page, panel, false);
  }

  // the palette: ⌘K opens it, Escape closes it (a first ⌘K finds out whether it is there; it is closed again so
  // that the step itself opens it and its opening is what is measured)
  const palette = (want) => !!document.querySelector("dialog.palette[open]") === want;
  await page.keyboard.press("ControlOrMeta+k");
  if (await reached(page, palette, true, PRESENT_MS)) {
    await page.keyboard.press("Escape");
    await reached(page, palette, false);
    await stillStep(page, f, where, "palette open", () => page.keyboard.press("ControlOrMeta+k"), palette, true);
    await stillStep(page, f, where, "palette closed", () => page.keyboard.press("Escape"), palette, false);
  } else if (shell.app || shell.review) {
    f.missing("palette", where, "⌘K opens no dialog.palette");
  }

  // the first menu
  if (await has(page, "[aria-haspopup=menu]")) {
    const button = visible(page, "[aria-haspopup=menu]");
    await button.evaluate((el) => el.setAttribute("data-motion-menu", ""));
    const menu = (want) => {
      const el = document.querySelector("[data-motion-menu]");
      const open = !!el && (el.getAttribute("aria-expanded") === "true" || !!(el.closest("details") && el.closest("details").open));
      return open === want;
    };
    await stillStep(page, f, where, "menu open", () => button.click(), menu, true);
    await stillStep(page, f, where, "menu closed", () => page.keyboard.press("Escape"), menu, false);
  }

  // the side panel: found and closed again as the palette is
  await blur(page);
  await page.keyboard.press("ControlOrMeta+j");
  if (await reached(page, panel, true, PRESENT_MS)) {
    await closePanel();
    await reached(page, panel, false);
    await blur(page);
    await stillStep(page, f, where, "panel open", () => page.keyboard.press("ControlOrMeta+j"), panel, true);
    await stillStep(page, f, where, "panel closed", closePanel, panel, false);
  } else if (shell.panel) {
    f.missing("panel", where, "⌘J opens no side panel");
  }

  // a sample star: hover, then keyboard focus
  if (await has(page, ".sample-star")) {
    const star = visible(page, ".sample-star");
    await star.evaluate((el) => el.setAttribute("data-motion-star", ""));
    if (!f.cfg.hasTouch) await stillStep(page, f, where, "star hover", () => star.hover(), () => document.querySelector("[data-motion-star]").matches(":hover"));
    await stillStep(page, f, where, "star focus", () => star.focus(), () => document.activeElement === document.querySelector("[data-motion-star]"));
  }

  // blind review: 1 answers the current claim (the mock build's answers go nowhere)
  if (mock && label === "study-review") {
    const before = await page.evaluate(() => document.querySelector("main").innerText);
    await blur(page);
    await stillStep(page, f, where, "answer 1", () => page.keyboard.press("1"), (text) => document.querySelector("main").innerText !== text, before);
  }

  // ArrowRight on the selected tab selects the next one
  if (await has(page, "[role=tab][aria-selected=true]")) {
    const tab = visible(page, "[role=tab][aria-selected=true]");
    await tab.evaluate((el) => el.setAttribute("data-motion-tab", ""));
    await tab.focus();
    await stillStep(page, f, where, "tab ArrowRight", () => page.keyboard.press("ArrowRight"), () => document.querySelector("[data-motion-tab]")?.getAttribute("aria-selected") !== "true");
  }

  // the other theme, from the account menu (the focused and shared shells: their theme button, which cycles)
  await page.keyboard.press("Escape");
  const other = OTHER_THEME(f.cfg);
  const flipped = (want) => document.documentElement.dataset.theme === want;
  if (await has(page, ".user-menu > summary")) {
    await visible(page, ".user-menu > summary").click();
    const radio = page.locator(".user-menu [role=menuitemradio]", { hasText: other }).first();
    if (await radio.waitFor({ timeout: STATE_MS }).then(() => true, () => false)) {
      await stillStep(page, f, where, "theme", () => radio.click(), flipped, other.toLowerCase());
    }
    await page.keyboard.press("Escape");
  }
  // phones: the Menu sheet's Theme buttons
  if (await has(page, "header.topbar-phone button[aria-label='Menu']")) {
    await visible(page, "header.topbar-phone button[aria-label='Menu']").click();
    const button = page.locator("dialog.menu-sheet[open] .menu-sheet-theme button", { hasText: other }).first();
    if (await button.waitFor({ timeout: STATE_MS }).then(() => true, () => false)) {
      await stillStep(page, f, where, "theme", () => button.click(), flipped, other.toLowerCase());
    }
    await page.keyboard.press("Escape");
  }
  if (await page.evaluate((want) => document.documentElement.dataset.theme !== want, other.toLowerCase())) {
    if (await has(page, ".theme-toggle")) {
      const cycle = async () => {
        for (let i = 0; i < 3 && (await page.evaluate((want) => document.documentElement.dataset.theme !== want, other.toLowerCase())); i++) await visible(page, ".theme-toggle").click();
      };
      await stillStep(page, f, where, "theme", cycle, flipped, other.toLowerCase());
    } else if (!shell.review) {
      f.missing("accountMenu", where, "no account menu or theme button to choose the theme in");
    }
  }
  await restoreTheme(page);
}

// ------------------------------------------------------------------ part 2: at rest with motion on

async function atRest(page, f, label, url, selector) {
  const where = `at rest ${label}`;
  f.ran("at rest");
  await page.goto("about:blank");
  await settle(page, url, selector);
  await page.goto("about:blank");
  const t0 = Date.now();
  await settle(page, url, selector);
  const settledAt = await page.evaluate(() => performance.now());
  await page.waitForTimeout(REST_MS);
  const moving = await runningOn(page);
  const { wide, dark, reading } = await page.evaluate(() => ({
    wide: innerWidth > 720,
    dark: getComputedStyle(document.documentElement).colorScheme.includes("dark"),
    reading: !!document.querySelector("[data-reading]"),
  }));
  const sky = moving.filter((a) => a.sky);
  const skyAllowed = wide && dark && !reading ? 4 : 0;
  if (sky.length > skyAllowed) f.problem(where, `${sky.length} sky twinkles (at most ${skyAllowed}${reading ? ", the page carries data-reading" : ""})`);
  const live = moving.filter((a) => a.live);
  if (live.length > 1) f.problem(where, `${live.length} live loops (one at most): ${live.map((a) => `${a.name} on ${a.target}`).join(", ")}`);
  const other = moving.filter((a) => !a.sky && !a.live);
  if (other.length) f.problem(where, `still running after ${REST_MS} ms: ${other.map((a) => `${a.name} on ${a.target}`).slice(0, 4).join(", ")}`);
  const { shifts } = await logOf(page);
  const sum = (list) => Math.round(list.filter((s) => !s.recent).reduce((n, s) => n + s.value, 0) * 1000) / 1000;
  const resting = sum(shifts.filter((s) => s.at >= settledAt));
  if (resting >= SHIFT_GATE) f.problem(where, `layout shift ${resting} from settle to rest (under ${SHIFT_GATE})`);
  const arrival = sum(shifts.filter((s) => s.at < settledAt));
  const allowed = SHIFT_ALLOWED[label]?.configs.includes(f.cfg.name) ? SHIFT_ALLOWED[label].max : SHIFT_GATE;
  if (arrival > allowed) f.problem(where, `layout shift ${arrival} from placeholder to content (at most ${allowed})`);
  f.shifts.push(`${label} ${arrival} (${Date.now() - t0} ms to settle)`);
}

// ------------------------------------------------------------------ part 3: the movements

/** The events of `log` named `name` on targets matching `re`. */
const named = (log, name, re) => log.events.filter((e) => e.name === name && (!re || re.test(e.target) || re.test(e.classes)));

async function movements(page, f, pages, mock) {
  const where = "movements";
  const wide = page.viewportSize().width > 720;
  const byLabel = Object.fromEntries(pages.map(([label, url, selector]) => [label, { url, selector }]));
  const open = async (label) => {
    const p = byLabel[label];
    if (!p) return false;
    await page.goto("about:blank");
    await settle(page, p.url, p.selector);
    return true;
  };

  // M2: content arrives once, and a tab switch does not replay it
  for (const [label, key] of [
    ["run-rollback", "arrive"],
    ["home", "home"],
  ]) {
    if (!(await open(label))) {
      f.missing(key, where, `no "${label}" page in the list`);
      continue;
    }
    await page.waitForTimeout(300);
    const arrived = named(await logOf(page), "rise-in", /\.arrive(?![\w-])/);
    if (!(await page.locator(".arrive").count())) {
      f.missing(key, where, `${label}: no .arrive on the page`);
      continue;
    }
    f.ran("arrival");
    if (arrived.length !== 1 || arrived[0].duration !== 200) f.problem(where, `${label}: want one 200 ms rise-in on .arrive, got ${JSON.stringify(arrived.map((e) => [e.target, e.duration]))}`);
    if (await has(page, "[role=tab][aria-selected=true]")) {
      await resetLog(page);
      await visible(page, "[role=tab][aria-selected=true]").focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(400);
      const again = named(await logOf(page), "rise-in", /\.arrive(?![\w-])/);
      if (again.length) f.problem(where, `${label}: a tab switch replays the arrival on ${again.map((e) => e.target).join(", ")}`);
    }
  }

  // M10: a menu rises in 140 ms; M11: on phones the shell's menus are the Menu sheet, which comes in in 180 ms
  const MENU = "header.topbar-phone button[aria-label='Menu']";
  if (!wide && (await open("runs"))) {
    if (await has(page, MENU)) {
      await resetLog(page);
      await visible(page, MENU).click();
      await page.waitForTimeout(300);
      const came = named(await logOf(page), "sheet-in", /menu-sheet/);
      f.ran("menu in");
      if (came.length !== 1 || came[0].duration !== 180) f.problem(where, `the Menu sheet: want one 180 ms sheet-in, got ${JSON.stringify(came.map((e) => [e.target, e.duration]))}`);
      await page.keyboard.press("Escape");
    } else {
      f.problem(where, "runs: no Menu button in the phone bar");
    }
  } else if (await open("runs")) {
    if (await has(page, "[aria-haspopup=menu]")) {
      await resetLog(page);
      await visible(page, "[aria-haspopup=menu]").click();
      await page.waitForTimeout(300);
      const rose = named(await logOf(page), "rise-in", /popover-panel/);
      f.ran("menu in");
      if (rose.length !== 1 || rose[0].duration !== 140) f.problem(where, `a menu: want one 140 ms rise-in on .popover-panel, got ${JSON.stringify(rose.map((e) => [e.target, e.duration]))}`);
      await page.keyboard.press("Escape");
    } else {
      f.problem(where, "runs: no [aria-haspopup=menu] to open");
    }
  }

  // M10 and M11: a dialog rises in 140 ms over 720 px and comes in as a sheet in 180 ms under it
  const [dialogIn, dialogMs] = wide ? ["rise-in", 140] : ["sheet-in", 180];
  let dialogFound = false;
  for (const label of ["run-rollback", "transcript-rollback"]) {
    if (dialogFound || !(await open(label)) || !(await has(page, "main [aria-haspopup=dialog]"))) continue;
    dialogFound = true;
    await resetLog(page);
    await visible(page, "main [aria-haspopup=dialog]").click();
    await page.locator("dialog[open]").first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(300);
    const came = named(await logOf(page), dialogIn, /^dialog/);
    f.ran("dialog in");
    if (came.length !== 1 || came[0].duration !== dialogMs) f.problem(where, `${label}: a dialog: want one ${dialogMs} ms ${dialogIn}, got ${JSON.stringify(came.map((e) => [e.target, e.duration]))}`);
    await page.keyboard.press("Escape");
  }
  if (!dialogFound) f.problem(where, "no [aria-haspopup=dialog] on the run or sample page to open");

  // M10 and M11: the palette, like a dialog
  if (await open("runs")) {
    await resetLog(page);
    await page.keyboard.press("ControlOrMeta+k");
    if (await reached(page, () => !!document.querySelector("dialog.palette[open]"), undefined, PRESENT_MS)) {
      await page.waitForTimeout(300);
      const came = named(await logOf(page), dialogIn, /palette/);
      f.ran("palette in");
      if (came.length !== 1 || came[0].duration !== dialogMs) f.problem(where, `the palette: want one ${dialogMs} ms ${dialogIn}, got ${JSON.stringify(came.map((e) => [e.target, e.duration]))}`);
      await page.keyboard.press("Escape");
    } else {
      f.missing("palette", where, "⌘K opens no dialog.palette");
    }

    // M11: the side panel slides in 180 ms (wide screens; a sheet on phones)
    if (wide) {
      await resetLog(page);
      await page.keyboard.press("ControlOrMeta+j");
      if (await reached(page, () => !!document.querySelector("aside.side-panel"), undefined, PRESENT_MS)) {
        await page.waitForTimeout(300);
        const slid = named(await logOf(page), "slide-in-end", /side-panel/);
        f.ran("panel in");
        if (slid.length !== 1 || slid[0].duration !== 180) f.problem(where, `the side panel: want one 180 ms slide-in-end, got ${JSON.stringify(slid.map((e) => [e.target, e.duration]))}`);
        await page.keyboard.press("ControlOrMeta+j");
      } else {
        f.missing("panel", where, "⌘J opens no side panel");
      }
    }

    // M18: the theme cross-fades through one view transition, with no transition while it switches (on phones
    // from the Menu sheet's Theme buttons)
    const themeFrom = wide
      ? [".user-menu > summary", page.locator(".user-menu [role=menuitemradio]", { hasText: OTHER_THEME(f.cfg) })]
      : [MENU, page.locator("dialog.menu-sheet[open] .menu-sheet-theme button", { hasText: OTHER_THEME(f.cfg) })];
    if (await has(page, themeFrom[0])) {
      await visible(page, themeFrom[0]).click();
      await themeFrom[1].first().waitFor({ timeout: STATE_MS });
      await resetLog(page);
      await themeFrom[1].first().click();
      await page.waitForTimeout(500);
      const log = await logOf(page);
      const hasViews = await page.evaluate(() => typeof document.startViewTransition === "function");
      f.ran("theme cross-fade");
      if (hasViews && log.views === 0) f.missing("switchTheme", where, "choosing the other theme started no view transition");
      else if (hasViews && log.views !== 1) f.problem(where, `choosing the other theme started ${log.views} view transitions`);
      const during = log.events.filter((e) => e.kind === "transition" && e.switching);
      if (during.length) f.problem(where, `transitions while the theme switches: ${during.map((e) => `${e.name} on ${e.target}`).slice(0, 4).join(", ")}`);
      await page.keyboard.press("Escape");
      await restoreTheme(page);
    } else {
      f.missing("accountMenu", where, "no account menu to choose the theme in");
    }
  }

  // M3: the run's stars come out in one stagger, 0 to 140 ms
  if (await open("run-rollback")) {
    await page.waitForTimeout(400);
    const stars = named(await logOf(page), "fade-in", /arrive-star/);
    if (!stars.length) f.missing("stars", where, "run-rollback: no sample star came out (.arrive-star)");
    else {
      const delays = stars.map((e) => e.delay);
      f.ran("star stagger");
      if (Math.min(...delays) !== 0 || Math.max(...delays) > 140 || stars.some((e) => e.duration !== 140)) f.problem(where, `run-rollback: the stars' stagger: delays ${Math.min(...delays)} to ${Math.max(...delays)} ms, durations ${[...new Set(stars.map((e) => e.duration))].join(", ")} (want 0 to 140, 140)`);
    }
  }

  // M9: ArrowRight on a tab slides its marker in 180 ms (the dev kit's tabs on the mock build)
  const marker = async (where2) => {
    const tabs = page.locator("[role=tablist]:has(.tabs-marker) [role=tab][aria-selected=true] >> visible=true").first();
    if (!(await tabs.count())) return false;
    await tabs.scrollIntoViewIfNeeded();
    await tabs.focus();
    await page.waitForTimeout(300);
    await resetLog(page);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(400);
    const slid = named(await logOf(page), "transform", /tabs-marker/).filter((e) => e.kind === "transition");
    f.ran("tab marker");
    if (slid.length !== 1 || slid[0].duration !== 180) f.problem(where, `${where2}: the tab marker: want one 180 ms transform transition, got ${JSON.stringify(slid.map((e) => [e.target, e.duration]))}`);
    return true;
  };
  let slid = false;
  for (const label of ["run-rollback", "transcript-rollback", "study"]) if (!slid && (await open(label))) slid = await marker(label);
  if (mock) {
    await page.goto("about:blank");
    await settle(page, `${new URL(byLabel.runs.url).origin}/dev/kit`, "main .devkit-icons li");
    const kit = "main section.devkit-section[aria-label='Motion']";
    await page.locator(`${kit} [role=tablist]`).scrollIntoViewIfNeeded();
    slid = (await marker("/dev/kit")) || slid;
    // M12 and the live slot: the working satellite holds it, so it orbits and the selected star does not twinkle
    await page.waitForTimeout(REST_MS);
    const loops = (await runningOn(page)).filter((a) => /satellite|star-selected/.test(a.target));
    f.ran("live slot");
    if (loops.length !== 1 || !loops[0].live || !/satellite-orbit/.test(loops[0].target)) f.problem(where, `/dev/kit: want one orbit on the working satellite and nothing else live, got ${JSON.stringify(loops.map((a) => [a.name, a.target]))}`);
  }
  if (!slid) f.problem(where, "no tab row with a .tabs-marker to press ArrowRight in");

  // M17: a figure drawn from the logs rises once when half in view, and switching drawings draws nothing
  if (await open("writeup")) {
    const group = page.locator(".rise-from-baseline").first();
    if (!(await group.count())) f.missing("writeup", where, "writeup: no .rise-from-baseline");
    else {
      await resetLog(page);
      await group.scrollIntoViewIfNeeded();
      await page.waitForTimeout(600);
      const drawn = named(await logOf(page), "rise-from-baseline");
      f.ran("figure drawn");
      if (drawn.length !== 1 || drawn[0].duration !== 300) f.problem(where, `writeup: want one 300 ms rise-from-baseline, got ${JSON.stringify(drawn.map((e) => [e.target, e.duration]))}`);
      await resetLog(page);
      for (const name of [/The auditor.s image/, /Drawn from the logs/]) await page.getByRole("radio", { name }).or(page.getByRole("button", { name })).first().click().catch(() => f.problem(where, `writeup: no ${name} to switch to`));
      await page.waitForTimeout(400);
      const again = (await logOf(page)).events.filter((e) => e.kind === "animation");
      if (again.length) f.problem(where, `writeup: switching drawings ran ${again.map((e) => `${e.name} on ${e.target}`).join(", ")}`);
    }
  } else {
    f.missing("writeup", where, 'no "writeup" page in the list');
  }

  // M1: the sky is still beside reading (the sample's Transcript tab, the write-up)
  for (const label of ["transcript-rollback", "writeup"]) {
    if (!(await open(label))) continue;
    await page.waitForTimeout(REST_MS);
    const twinkles = (await runningOn(page)).filter((a) => a.sky);
    f.ran("still sky beside reading");
    if (!twinkles.length) continue;
    if (await page.locator("[data-reading]").count()) f.problem(where, `${label}: ${twinkles.length} sky twinkles beside reading`);
    else f.missing(label === "writeup" ? "writeup" : "reading", where, `${label}: no [data-reading], and the sky twinkles`);
  }
}

// ------------------------------------------------------------------ the comforts (RULINGS seventh round)

/** The page of `pages` by label: [url, selector], or null. */
const pageOf = (pages, label) => {
  const found = pages.find(([l]) => l === label);
  return found ? [found[1], found[2]] : null;
};

/** Moves the pointer to the middle of the first visible match of `sel`. */
async function pointAt(page, sel) {
  const target = visible(page, sel);
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 200));
}

/** Part 1 over 720px on the mock: the panel's handle hovered and focused, a number's card and a message's card
 * shown, each a step with nothing that moves; the cards with no animation duration at all. */
async function stillComforts(page, f, pages, mock) {
  if (!mock || page.viewportSize().width <= 1100) return;
  const sample = pageOf(pages, "transcript-rollback");
  if (sample) {
    const where = "still transcript-rollback";
    await page.goto("about:blank");
    await settle(page, sample[0], sample[1]);
    const HANDLE = "aside.side-panel > .column-handle";
    if (!(await has(page, HANDLE))) {
      await page.keyboard.press("ControlOrMeta+j");
      await reached(page, (sel) => !!document.querySelector(sel), HANDLE);
    }
    if (!(await has(page, HANDLE))) f.missing("panel", where, "the side panel has no column handle");
    else {
      await page.mouse.move(1, 1);
      await stillStep(page, f, where, "column handle hovered", () => pointAt(page, HANDLE), (sel) => document.querySelector(sel).matches(":hover"), HANDLE);
      await stillStep(page, f, where, "column handle focused", () => page.locator(HANDLE).focus(), (sel) => document.activeElement === document.querySelector(sel), HANDLE);
    }
  }
  for (const [label, trigger, shown] of [
    ["writeup", ".writeup a.num-link", ".peek"],
    ["thread-message", 'a.cite-chip[href="/samples/101?branch=branch-1#msg-9"]', ".peek .peek-message-text"],
  ]) {
    const at = pageOf(pages, label);
    if (!at) continue;
    const where = `still ${label}`;
    await page.goto("about:blank");
    await settle(page, at[0], at[1]);
    await page.mouse.move(1, 1);
    await stillStep(page, f, where, "peek shown", () => pointAt(page, trigger), (sel) => !!document.querySelector(sel), shown);
    const duration = await page.evaluate(() => (document.querySelector(".peek") ? getComputedStyle(document.querySelector(".peek")).animationDuration : null));
    if (duration !== "0s") f.problem(where, `peek shown: the card's animation duration is ${duration}, not 0s`);
  }
}

/** Waits for a restore to end and the page to be drawn. */
const settledBack = (page) => page.waitForFunction(() => !document.documentElement.hasAttribute("data-restoring") && !document.querySelector(".skeleton"), null, { timeout: 15000 });

/**
 * Part 2 on the mock: the stored column widths and reading mode drawn before the first paint (no shift from them),
 * and Back to a scrolled page: the layout shift without recent input from popstate to settle, with nothing held at
 * rest; at 390 again with slow answers (`?mock_slow=1`).
 */
async function restComforts(browser, cfg, f, pages, options) {
  const base = pages.length ? new URL(pages[0][1]).origin : null;
  const wide = cfg.viewport.width > 1100;
  const visit = async (init, arg, fn) => {
    const context = await checkContext(browser, { ...options, reducedMotion: "no-preference" });
    await context.addInitScript(recorder);
    if (init) await context.addInitScript(init, arg);
    const page = await context.newPage();
    page.on("pageerror", (err) => f.problem("page", `page error: ${err.message.split("\n")[0]}`));
    try {
      await fn(page);
    } finally {
      await context.close();
    }
  };
  const store = (pairs) => {
    try {
      for (const [k, v] of Object.entries(pairs.local ?? {})) localStorage.setItem(k, v);
      for (const [k, v] of Object.entries(pairs.session ?? {})) sessionStorage.setItem(k, v);
    } catch (e) {
      // no storage here
    }
  };
  if (wide) {
    await visit(store, { local: { "cosmos.column.panel": "600", "cosmos.column.reports": "480" } }, async (page) => {
      for (const label of ["writeup", "transcript-rollback"]) {
        const at = pageOf(pages, label);
        if (at) await atRest(page, f, `${label} with stored column widths`, at[0], at[1]);
      }
    });
    const writeup = pageOf(pages, "writeup");
    if (writeup) {
      await visit(store, { local: { "cosmos.panel.study": "closed" }, session: { "cosmos.reading-mode": "on" } }, async (page) => {
        await atRest(page, f, "writeup in reading mode", writeup[0], writeup[1]);
        if (!(await page.locator("div.app[data-reading-mode]").count())) f.problem("at rest writeup in reading mode", "the write-up opened with the mode stored is not in reading mode");
      });
    }
  }
  if (!base) return;
  for (const slow of cfg.viewport.width <= 720 ? [false, true] : [false]) {
    await visit(null, null, async (page) => {
      for (const [label, path, selector] of [
        ["run", "/runs/k7q2m4xa", "a[data-star]"],
        ["claims", "/studies/st4dy7ab?tab=claims", ".claims-group-title"],
        ["writeup", "/studies/st4dy7ab?tab=writeup", ".writeup-row"],
        ["sample", "/samples/101", "[id^=msg-]"],
      ]) {
        const where = `Back to ${label}${slow ? " (slow)" : ""}`;
        f.ran("Back");
        try {
          const url = `${base}${path}${slow ? `${path.includes("?") ? "&" : "?"}mock_slow=1` : ""}`;
          await page.goto("about:blank");
          await settle(page, url, selector);
          await settledBack(page);
          await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * 0.6));
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          // away within the app, then Back
          await page.evaluate(() => {
            history.pushState(null, "", "/p/ma-auto-evals");
            dispatchEvent(new PopStateEvent("popstate"));
          });
          await page.locator("main .home-runs, main h1").first().waitFor({ timeout: 15000 });
          await settledBack(page);
          const t0 = await page.evaluate(() => performance.now());
          await page.goBack();
          await page.locator(selector).first().waitFor({ timeout: 15000 });
          await settledBack(page);
          await page.waitForTimeout(REST_MS); // at rest: a late jump or a hold would show by now
          const { shifts } = await logOf(page);
          const shift = Math.round(shifts.filter((s) => !s.recent && s.at >= t0).reduce((n, s) => n + s.value, 0) * 1000) / 1000;
          if (shift > SHIFT_GATE) f.problem(where, `layout shift ${shift} from popstate to rest (at most ${SHIFT_GATE})`);
          if (await page.evaluate(() => document.documentElement.hasAttribute("data-restoring"))) f.problem(where, "data-restoring is still set at rest");
          f.shifts.push(`${where} ${shift}`);
        } catch (err) {
          f.problem(where, err.message.split("\n")[0]);
        }
      }
    });
  }
}

/** Part 3 over 720px on the mock: a number's card rises in like the other M10 overlays, 140 ms. */
async function peekRises(page, f, pages, mock) {
  if (!mock || page.viewportSize().width <= 720) return;
  const at = pageOf(pages, "writeup");
  if (!at) return f.missing("writeup", "movements", 'no "writeup" page in the list');
  await page.goto("about:blank");
  await settle(page, at[0], at[1]);
  await page.mouse.move(1, 1);
  await resetLog(page);
  await pointAt(page, ".writeup a.num-link");
  if (!(await reached(page, () => !!document.querySelector(".peek")))) return f.problem("movements", "writeup: hovering a number shows no card");
  await page.waitForTimeout(300);
  const rose = named(await logOf(page), "rise-in", /(^|\.)peek(?![\w-])/);
  f.ran("peek");
  if (rose.length !== 1 || rose[0].duration !== 140) f.problem("movements", `writeup: want one 140 ms rise-in on .peek, got ${JSON.stringify(rose.map((e) => [e.target, e.duration]))}`);
}

// ------------------------------------------------------------------ the three parts in one configuration

/**
 * Runs the parts of `parts` for `cfg` over `pages` ([label, absolute url, selector]) and returns the findings.
 * `contextOptions` go to every context (a stack's signed-in storageState).
 */
async function check(browser, cfg, pages, { parts = [1, 2, 3], mock = false, contextOptions = {} } = {}) {
  const f = new Findings(cfg);
  const { name, ...options } = cfg;
  const make = async (reducedMotion) => {
    const context = await checkContext(browser, { ...options, ...contextOptions, reducedMotion });
    await context.addInitScript(recorder);
    const page = await context.newPage();
    page.on("pageerror", (err) => f.problem("page", `page error: ${err.message.split("\n")[0]}`));
    return { context, page };
  };
  const each = async (fn, page) => {
    for (const [label, url, selector] of pages) {
      try {
        await fn(page, f, label, url, selector, mock);
      } catch (err) {
        f.problem(label, `${fn.name}: ${err.message.split("\n")[0]}`);
        await page.goto("about:blank").catch(() => undefined);
      }
    }
  };
  if (parts.includes(1)) {
    const { context, page } = await make("reduce");
    await each(still, page)
      .then(() => stillComforts(page, f, pages, mock))
      .catch((err) => f.problem("still comforts", err.message.split("\n")[0]))
      .finally(() => context.close());
  }
  if (parts.includes(2)) {
    const { context, page } = await make("no-preference");
    await each(atRest, page).finally(() => context.close());
    if (mock) await restComforts(browser, cfg, f, pages, { ...options, ...contextOptions }).catch((err) => f.problem("at rest comforts", err.message.split("\n")[0]));
  }
  if (parts.includes(3)) {
    const { context, page } = await make("no-preference");
    try {
      await movements(page, f, pages, mock);
      await peekRises(page, f, pages, mock);
    } catch (err) {
      f.problem("movements", err.message.split("\n")[0]);
    } finally {
      await context.close();
    }
  }
  return f;
}

function report(f) {
  console.log(`motion@${f.cfg.name}: ${f.problems.length} problem(s)`);
  console.log(`  checked: ${[...f.steps].map(([step, n]) => `${step} ×${n}`).join(", ")}`);
  if (f.shifts.length) console.log(`  placeholder to content (layout shift, at most ${SHIFT_GATE}): ${f.shifts.join("; ")}`);
}

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[], pages?: [string, string, string][] }} ctx
 */
async function run(page, cfg, ctx) {
  if (!ctx.pages) return;
  const labels = ctx.pages.map(([label]) => label);
  for (const label of PAGES) if (!MOCK_ONLY.has(label) && !labels.includes(label)) ctx.problems.push(`motion.cjs@${cfg.name}: ${label}: the page tour has no page by this label`);
  const pages = ctx.pages.filter(([label]) => PAGES.includes(label)).map(([label, url, selector]) => [label, `${ctx.base}${url}`, selector]);
  const storageState = await page.context().storageState();
  const f = await check(page.context().browser(), cfg, pages, { contextOptions: { storageState } });
  report(f);
  ctx.problems.push(...f.problems);
}

// ------------------------------------------------------------------ command line: a mock build, no server

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const only = arg("only") ? new RegExp(arg("only")) : null;
  const names = (arg("configs") || CONFIGS.map((c) => c.name).join(",")).split(",");
  const parts = (arg("parts") || "1,2,3").split(",").map(Number);
  const { chromium } = require("playwright");
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const problems = [];
  try {
    for (const cfg of CONFIGS.filter((c) => names.includes(c.name))) {
      // the movements read pages by label, so they get the whole list whatever --only picks
      const all = MOCK_PAGES.map(([label, url, selector]) => [label, `${base}${url}`, selector]);
      const pages = all.filter(([label]) => !only || only.test(label));
      const f = await check(browser, cfg, pages, { parts: parts.filter((p) => p !== 3), mock: true });
      if (parts.includes(3)) {
        const g = await check(browser, cfg, all, { parts: [3], mock: true });
        f.problems.push(...g.problems);
        for (const [step, n] of g.steps) f.steps.set(step, (f.steps.get(step) ?? 0) + n);
      }
      report(f);
      for (const p of f.problems) console.log(`  PROBLEM ${p}`);
      problems.push(...f.problems);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(`${problems.length} problem(s)`);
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

module.exports = { run, check };
