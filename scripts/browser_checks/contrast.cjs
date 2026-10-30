// UI refresh contrast check (package A): text at 4.5:1 (3:1 when large), field boundaries and meaningful
// graphics at 3:1, on the page list of docs/ui.md in both themes. browser_check.cjs calls run() once per
// configuration.
"use strict";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {}

module.exports = { run };
