// The app starts dark when no theme has been picked (web/src/lib/theme.ts, web/public/theme-init.js). The
// checks run each configuration in its own colour scheme (colorScheme: "light" or "dark"), so every context
// they make picks Auto, the system's theme, before any page loads: the page then shows the configuration's
// theme, with no data-theme on <html>, as a visitor who chose Auto sees it. A theme a check picks itself
// (the toggle, the avatar menu, data-theme) is kept: Auto is stored only when nothing is.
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

module.exports = { THEME_KEY, followSystemTheme };
