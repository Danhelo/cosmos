// The app starts dark when no theme has been picked (web/src/lib/theme.ts, web/public/theme-init.js). The
// checks run each configuration in its own colour scheme (colorScheme: "light" or "dark"), so every context
// they make picks Auto, the system's theme, before any page loads: the page then shows the configuration's
// theme, with no data-theme on <html>, as a visitor who chose Auto sees it. A theme a check picks itself
// (the toggle, the avatar menu, data-theme) is kept: Auto is stored only when nothing is.
//
// Every check context runs under reduced motion (spec 19 §6.3): nothing moves, every state changes at once, and
// a screenshot of the same page is the same picture. Only motion.cjs's parts 2 and 3 ask for motion.
"use strict";

const THEME_KEY = "cosmos-theme";

/** Makes every page of `context` follow its colorScheme (Auto), unless a page picked a theme itself. */
async function followSystemTheme(context) {
  await context.addInitScript((key) => {
    try {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, "system");
    } catch (e) {
      // no storage here (about:blank, another origin): nothing to pick
    }
  }, THEME_KEY);
  return context;
}

/**
 * A browser context for a check: reduced motion and the configuration's own theme (followSystemTheme).
 * `options` are Playwright's context options (viewport, colorScheme, storageState, ...); a check that needs
 * motion passes `reducedMotion: "no-preference"`.
 */
async function checkContext(browser, options = {}) {
  return followSystemTheme(await browser.newContext({ reducedMotion: "reduce", ...options }));
}

module.exports = { THEME_KEY, followSystemTheme, checkContext };
